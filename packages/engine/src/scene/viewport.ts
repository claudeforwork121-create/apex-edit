/** Interactive 3D viewport: orbit camera, gizmos, picking, shading modes, grid. */
import { fitShadowsToView } from "./shadow-fit";
import * as THREE from "three";
import { computeBoundsTree, acceleratedRaycast } from "three-mesh-bvh";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { beginDrag, dragJoint, isPinned, skeletonRoot, type DragState } from "./ik";
import { JointLimits } from "./joint-limits";
import { DragContact, capsuleHitsSolid, segmentDistance, snapshotSolid, type Solid } from "./collide";
import { boneRadii, boneSegment } from "./physics/blockers";
import { SoftPainter, type BrushSettings } from "./paint-brush";
import type { SoftPaintChannel } from "@apex/contract";
import { evaluate } from "@apex/contract";
import type { Flicks, GizmoMode, Id, ObjectWorldPose, Project, SceneViewport, ViewportShading } from "@apex/contract";
import { applyRenderSettings, fitCamera, focalFromFov, prepareCamera, SceneGraph, type ModelSource } from "./scene-graph";
import type { PhysicsApplier } from "./physics/bake";
import { applyHdri, needsPost, PostChain, type HdriCache } from "./post";

const DEG = Math.PI / 180;
type TransformCb = Parameters<SceneViewport["onTransform"]>[0];
type SelectCb = Parameters<SceneViewport["onSelect"]>[0];

export class SceneViewportImpl implements SceneViewport {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly graph: SceneGraph;
  private readonly editorCam = new THREE.PerspectiveCamera(40, 1, 0.01, 10000);
  private readonly orbit: OrbitControls;
  private readonly gizmo: TransformControls;
  private readonly grid: THREE.GridHelper;
  private readonly helpers = new THREE.Group();
  private readonly headlight = new THREE.DirectionalLight(0xffffff, 1.2);
  private readonly fill = new THREE.HemisphereLight(0xffffff, 0x353535, 0.8);
  private readonly solidMat = new THREE.MeshStandardMaterial({ color: 0xc4c4c4, roughness: 0.75, metalness: 0 });
  private readonly wireMat = new THREE.MeshBasicMaterial({ color: 0x9fd0ff, wireframe: true });
  private readonly selectBox = new THREE.BoxHelper(new THREE.Object3D(), 0xffaa33);
  private view: Id | "editor" = "editor";
  private shading: ViewportShading = "material";
  private time: Flicks = 0;
  private selection: Id[] = [];
  private raf = 0;
  private disposed = false;
  private transformCbs = new Set<TransformCb>();
  private selectCbs = new Set<SelectCb>();
  private dragging = false;
  private downAt: { x: number; y: number } | null = null;
  private framedOnce = false;
  onDispose: (() => void) | null = null;

  private post: PostChain | null = null;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly sceneId: Id, models: ModelSource, private readonly project: () => Project | null, private readonly hdri: HdriCache, physics: PhysicsApplier | null = null) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.graph = new SceneGraph(models, () => { this.syncScene(); if (!this.framedOnce) this.frameAll(); this.requestRender(); }, physics);
    this.editorCam.position.set(4, 3, 6);
    this.editorCam.lookAt(0, 0, 0);
    this.orbit = new OrbitControls(this.editorCam, canvas);
    this.orbit.enableDamping = false;
    // Like the CAD views: right-drag orbits (Shift/Ctrl = pan), middle-drag pans; the left button
    // only selects and moves things. A right click without dragging opens the menu instead.
    // The wheel/trackpad is handled below (rotate the selection, orbit, zoom).
    this.orbit.mouseButtons = { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.orbit.enableZoom = false;
    this.orbit.addEventListener("change", () => this.requestRender());
    this.gizmo = new TransformControls(this.editorCam, canvas);
    this.gizmo.addEventListener("dragging-changed", (e) => {
      const on = Boolean((e as unknown as { value: boolean }).value);
      if (on && this.gizmo.object) { this.gizmo.object.userData.apexDragStart = this.gizmo.object.quaternion.clone(); if (this.bone) this.bone.base = null; }
      if (on && this.gizmo.object === this.ikHandle) this.startIk();
      else if (on && this.gizmo.object && this.graph.objectIdOf(this.gizmo.object) && !(this.gizmo.object as THREE.Bone).isBone) this.startContact(this.gizmo.object);
      else if (on && this.bone && (this.gizmo.object as THREE.Bone | null)?.isBone) {
        const b = this.gizmo.object as THREE.Bone; const hips = skeletonRoot(b);
        this.fkLimits = this.useLimits ? new JointLimits(hips, new Map([...this.restMap(hips)].map(([k, v]) => [k, v.q]))) : null;
      } else if (!on) { this.fkLimits = null; this.contact = null; }
      this.orbit.enabled = !on;
      if (this.dragging && !on) this.emitTransform(true);
      this.dragging = on;
    });
    this.gizmo.addEventListener("objectChange", () => {
      // Stop at contact with other models (hold Alt to pass through).
      if (this.contact && !this.altHeld) this.contact.resolve();
      this.emitTransform(false); this.requestRender();
    });
    window.addEventListener("keydown", this.onAltKey); window.addEventListener("keyup", this.onAltKey); window.addEventListener("blur", this.onBlurAlt);
    this.gizmo.addEventListener("change", () => this.requestRender());
    this.grid = new THREE.GridHelper(20, 20, 0x6a6a6a, 0x3a3a3a);
    this.grid.userData.apexHelper = true;
    const s = this.graph.scene;
    s.add(this.grid, this.helpers, this.joints, this.gizmo.getHelper(), this.selectBox, this.ikHandle);
    this.editorCam.add(this.headlight);
    this.headlight.position.set(0.5, 1, 0.3);
    s.add(this.editorCam);
    this.selectBox.visible = false;
    canvas.addEventListener("pointerdown", this.onPaintDown, { capture: true });
    canvas.addEventListener("pointerdown", this.onThrowDown, { capture: true });
    canvas.addEventListener("pointermove", this.onThrowMove);
    window.addEventListener("pointerup", this.onThrowUp);
    canvas.addEventListener("pointermove", this.onPaintMove);
    window.addEventListener("pointerup", this.onPaintUp);
    canvas.addEventListener("pointerdown", this.onDirectDown, { capture: true });
    canvas.addEventListener("pointermove", this.onDirectMove);
    window.addEventListener("pointerup", this.onDirectUp);
    canvas.addEventListener("wheel", this.onWheel, { passive: false, capture: true });
    canvas.addEventListener("contextmenu", this.onContext);
    canvas.addEventListener("pointerdown", this.onRightDown, { capture: true });
    window.addEventListener("pointermove", this.onRightMove);
    window.addEventListener("pointerup", this.onRightUp);
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointerup", this.onUp);
    this.syncScene();
    this.requestRender();
  }

  /* --------------------------- SceneViewport --------------------------- */

  setTime(t: Flicks): void { this.time = t; this.syncScene(); this.requestRender(); }
  setViewCamera(cameraId: Id | "editor"): void { this.view = cameraId; this.orbit.enabled = cameraId === "editor"; this.requestRender(); }
  setShading(mode: ViewportShading): void { this.shading = mode; this.requestRender(); }
  private gridOn = true;
  setGrid(visible: boolean): void { this.gridOn = visible; this.requestRender(); }
  /** Look of the editor view (not the render): background, grid size, joint and gizmo size, hover color, FPS counter. */
  private viewOpts = { background: 0x161616, gridScale: 1, jointScale: 1, gizmoSize: 1, hoverColor: 0xff3df0, fps: false };
  private fpsCb: ((fps: number) => void) | null = null; private lastFpsAt = 0; private gridBase = 1; private frames: number[] = [];
  setViewOptions(o: { background?: string; grid?: boolean; gridSize?: number; jointSize?: number; gizmoSize?: number; hoverColor?: string; fps?: boolean }): void {
    const col = (c: string | undefined, d: number) => (c && /^#?[0-9a-f]{6}$/i.test(c) ? parseInt(c.replace("#", ""), 16) : d);
    const v = this.viewOpts;
    v.background = col(o.background, v.background); v.hoverColor = col(o.hoverColor, v.hoverColor);
    if (o.gridSize) { v.gridScale = Math.max(0.1, Math.min(10, o.gridSize)); this.grid.scale.setScalar(this.gridBase * v.gridScale); }
    if (o.jointSize) v.jointScale = Math.max(0.3, Math.min(4, o.jointSize));
    if (o.gizmoSize) { v.gizmoSize = Math.max(0.3, Math.min(3, o.gizmoSize)); this.gizmo.size = v.gizmoSize; }
    if (o.fps !== undefined) v.fps = o.fps;
    if (o.grid !== undefined) this.gridOn = o.grid;
    this.rebuildJoints(); this.refreshHover(); this.requestRender();
  }
  /** Frames per second of the editor view, about twice a second while it redraws (FPS option on). */
  onFps(cb: ((fps: number) => void) | null): void { this.fpsCb = cb; }

  frameObjects(ids: Id[]): void {
    const box = new THREE.Box3();
    for (const id of ids.length ? ids : this.selection) { const n = this.graph.objectNode(id); if (n) box.expandByObject(n); }
    if (box.isEmpty()) { this.frameAll(); return; }
    this.fitEditor(box);
  }

  /* ------------------------------ bone posing ------------------------------ */

  private bone: { objectId: Id; name: string; base: THREE.Quaternion | null } | null = null;
  private boneMode: Id | null = null;
  private readonly joints = new THREE.Group();
  private boneSelectCbs = new Set<(objectId: Id, bone: string) => void>();

  setBoneSelection(objectId: Id | null, bone: string | null): void {
    this.boneMode = objectId;
    this.bone = objectId && bone ? { objectId, name: bone, base: null } : null;
    this.attachGizmo();
    this.rebuildJoints();
    this.requestRender();
  }

  onBoneSelect(cb: (objectId: Id, bone: string) => void): () => void { this.boneSelectCbs.add(cb); return () => { this.boneSelectCbs.delete(cb); }; }

  /* ---------------- property brush ---------------- */

  private painter: SoftPainter | null = null;
  private paintOpts: (BrushSettings & { objectId: Id; channel: SoftPaintChannel }) | null = null;
  private painting = false;
  private readonly paintCbs = new Set<(e: { objectId: Id; channel: SoftPaintChannel; maps: Record<string, string> }) => void>();
  onPaint(cb: (e: { objectId: Id; channel: SoftPaintChannel; maps: Record<string, string> }) => void): () => void { this.paintCbs.add(cb); return () => { this.paintCbs.delete(cb); }; }

  setPaintMode(o: { objectId: Id; channel: SoftPaintChannel; value: number; radius: number; strength: number; mode: "paint" | "smooth" | "fill" | "erase" } | null): void {
    const obj0 = o ? this.project()?.scenes.find((s) => s.id === this.sceneId)?.objects.find((x) => x.id === o.objectId) : undefined;
    const maps0 = obj0?.kind === "model" ? (obj0.flesh?.enabled ? obj0.flesh.paint : obj0.softBody?.paint)?.[o!.channel] : undefined;
    // Same model and channel, and the project still holds what the brush last painted (no undo since).
    const same = this.painter && o && this.painter.objectId === o.objectId && this.painter.channel === o.channel && (this.painting || this.painter.matches(maps0));
    if (!same) { this.endStroke(); this.painter?.dispose(); this.painter = null; }
    this.paintOpts = o ? { ...o } : null;
    if (o && !this.painter) {
      const root = this.graph.objectNode(o.objectId); const obj = this.project()?.scenes.find((s) => s.id === this.sceneId)?.objects.find((x) => x.id === o.objectId);
      if (root && obj?.kind === "model") {
        this.painter = new SoftPainter(o.objectId, root, o.channel, (obj.flesh?.enabled ? obj.flesh.paint : obj.softBody?.paint)?.[o.channel]);
        this.graph.scene.add(this.painter.ring);
      }
    }
    this.requestRender();
  }

  private paintHit(e: PointerEvent): THREE.Intersection | null {
    if (!this.painter) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1, -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.activeCamera());
    return ray.intersectObjects(this.painter.meshes, false)[0] ?? null;
  }
  private readonly onPaintDown = (e: PointerEvent): void => {
    if (!this.painter || !this.paintOpts || e.button !== 0) return;
    const hit = this.paintHit(e); if (!hit) return; // off the model: orbit as usual
    e.stopImmediatePropagation(); e.preventDefault();
    this.painting = true; this.orbit.enabled = false;
    this.painter.dab(hit.point, this.paintOpts); this.requestRender();
  };
  private readonly onPaintMove = (e: PointerEvent): void => {
    if (!this.painter || !this.paintOpts) return;
    const hit = this.paintHit(e); this.painter.hover(hit, this.paintOpts.radius);
    if (this.painting && hit && this.paintOpts.mode !== "fill") this.painter.dab(hit.point, this.paintOpts);
    this.requestRender();
  };
  private readonly onPaintUp = (): void => { if (this.painting) this.endStroke(); };
  private endStroke(): void {
    if (!this.painting || !this.painter || !this.paintOpts) { this.painting = false; return; }
    this.painting = false; this.orbit.enabled = this.view === "editor";
    const { maps, changed } = this.painter.take();
    if (!changed) return;
    const ev = { objectId: this.painter.objectId, channel: this.paintOpts.channel, maps };
    for (const cb of [...this.paintCbs]) { try { cb(ev); } catch (err) { console.warn("[engine] onPaint listener threw", err); } }
  }

  /* ---------------- throw tool ---------------- */

  private throwId: Id | null = null;
  private throwDrag: { from: THREE.Vector3; plane: THREE.Plane; spin: boolean; size: number } | null = null;
  private readonly throwArrow = (() => { const a = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, 0xffb020); a.visible = false; a.userData.apexHelper = true; a.renderOrder = 1001; return a; })();
  private readonly throwCbs = new Set<(e: { objectId: Id; velocity?: [number, number, number]; spin?: [number, number, number] }) => void>();
  onThrow(cb: (e: { objectId: Id; velocity?: [number, number, number]; spin?: [number, number, number] }) => void): () => void { this.throwCbs.add(cb); return () => { this.throwCbs.delete(cb); }; }
  setThrowMode(objectId: Id | null): void {
    this.throwId = objectId; this.throwDrag = null; this.throwArrow.visible = false;
    if (!this.throwArrow.parent) this.graph.scene.add(this.throwArrow);
    this.requestRender();
  }
  /** Dragging one object-length = 1.5 m/s (or one turn a second with Shift). */
  private static readonly THROW_GAIN = 1.5;
  private throwPoint(e: PointerEvent, plane: THREE.Plane): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1, -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.activeCamera());
    return ray.ray.intersectPlane(plane, new THREE.Vector3());
  }
  private readonly onThrowDown = (e: PointerEvent): void => {
    if (!this.throwId || e.button !== 0) return;
    const node = this.graph.objectNode(this.throwId); if (!node) return;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1, -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.activeCamera());
    if (!ray.intersectObject(node, true).length) return;
    e.stopImmediatePropagation(); e.preventDefault(); this.orbit.enabled = false;
    const box = new THREE.Box3().setFromObject(node); const from = box.getCenter(new THREE.Vector3()); const size = Math.max(0.05, box.getSize(new THREE.Vector3()).length());
    const n = this.activeCamera().getWorldDirection(new THREE.Vector3());
    this.throwDrag = { from, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n, from), spin: e.shiftKey, size };
  };
  private readonly onThrowMove = (e: PointerEvent): void => {
    const d = this.throwDrag; if (!d) return;
    const p = this.throwPoint(e, d.plane); if (!p) return;
    const v = p.clone().sub(d.from); const len = v.length();
    this.throwArrow.position.copy(d.from); this.throwArrow.setDirection(len > 1e-6 ? v.clone().normalize() : new THREE.Vector3(1, 0, 0));
    this.throwArrow.setLength(Math.max(len, 1e-3), Math.min(0.2, len * 0.25), Math.min(0.1, len * 0.12)); this.throwArrow.setColor(d.spin ? 0x58c8ff : 0xffb020); this.throwArrow.visible = true;
    this.requestRender();
  };
  private readonly onThrowUp = (e: PointerEvent): void => {
    const d = this.throwDrag; if (!d || !this.throwId) return;
    this.throwDrag = null; this.throwArrow.visible = false; this.orbit.enabled = this.view === "editor";
    const p = this.throwPoint(e, d.plane); if (!p) return;
    const v = p.sub(d.from).multiplyScalar(SceneViewportImpl.THROW_GAIN / d.size * (d.spin ? Math.PI * 2 / 1.5 : 1)); const r3 = (x: number) => Math.round(x * 100) / 100;
    // Spin: about the axis across the drag (as if flicking the object that way).
    const out: [number, number, number] = d.spin ? (() => { const ax = new THREE.Vector3().crossVectors(d.plane.normal, v).negate(); return [r3(ax.x), r3(ax.y), r3(ax.z)] as [number, number, number]; })() : [r3(v.x), r3(v.y), r3(v.z)];
    const ev = d.spin ? { objectId: this.throwId, spin: out } : { objectId: this.throwId, velocity: out };
    for (const cb of [...this.throwCbs]) { try { cb(ev); } catch (err) { console.warn("[engine] onThrow listener threw", err); } }
    this.requestRender();
  };

  /* ---------------- direct controls: click, then drag; wheel rotates; right-click menu ---------------- */

  /** What the wheel, the arrow keys and the menu rotate around. */
  private rotAxis: "view" | "x" | "y" | "z" | "twist" = "view";
  /** Dragging a selected joint: pull the limb (IK) or turn only its parent bone ("joint"). */
  private jointDrag: "limb" | "joint" = "limb";
  private direct: { kind: "joint" | "object" | "box"; plane: THREE.Plane; offset: THREE.Vector3; start: { x: number; y: number }; node?: THREE.Object3D; moved: boolean } | null = null;
  private boxEl: HTMLDivElement | null = null;
  private readonly contextCbs = new Set<(e: { x: number; y: number; objectId: Id | null; bone: string | null }) => void>();
  onContextMenu(cb: (e: { x: number; y: number; objectId: Id | null; bone: string | null }) => void): () => void { this.contextCbs.add(cb); return () => { this.contextCbs.delete(cb); }; }
  setRotateAxis(axis: "view" | "x" | "y" | "z" | "twist"): void { this.rotAxis = axis; }
  setJointDrag(mode: "limb" | "joint"): void { this.jointDrag = mode; }
  /** Joints of a model that move no part of its mesh (IK targets, attachment points, roots). */
  helperBones(objectId: Id): string[] {
    const root = this.graph.objectNode(objectId); if (!root) return [];
    const live = deformingBones(root); if (!live.size) return [];
    const out: string[] = []; root.traverse((o) => { if ((o as THREE.Bone).isBone && !live.has(o) && !o.userData.apexDeleted && !/_end$|end$/i.test(o.name)) out.push(o.name); });
    return out;
  }

  private ndcOf(e: { clientX: number; clientY: number }): THREE.Vector2 {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1, -((e.clientY - r.top) / Math.max(1, r.height)) * 2 + 1);
  }
  private rayPoint(e: { clientX: number; clientY: number }, plane: THREE.Plane): THREE.Vector3 | null {
    const ray = new THREE.Raycaster(); ray.setFromCamera(this.ndcOf(e), this.activeCamera());
    return ray.ray.intersectPlane(plane, new THREE.Vector3());
  }
  private selectedNode(): THREE.Object3D | null {
    if (this.bone) return this.graph.boneNode(this.bone.objectId, this.bone.name);
    return this.selection.length === 1 ? this.graph.objectNode(this.selection[0]!) : null;
  }
  private gizmoHot(): boolean { return (this.gizmo as unknown as { axis: string | null }).axis !== null && !!this.gizmo.object; }

  private readonly onDirectDown = (e: PointerEvent): void => {
    if (e.button !== 0 || this.view !== "editor" || this.painter || this.throwId || this.gizmoHot()) return;
    const r = this.canvas.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const cam = this.activeCamera(); const camDir = cam.getWorldDirection(new THREE.Vector3());
    const joint = this.pickJoint(x, y);
    // Click first, then drag: only what's already selected moves.
    if (joint && this.bone && joint.objectId === this.bone.objectId && joint.name === this.bone.name) {
      const n = this.graph.boneNode(joint.objectId, joint.name); if (!n) return;
      const p = n.getWorldPosition(new THREE.Vector3());
      this.direct = { kind: "joint", plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camDir, p), offset: new THREE.Vector3(), start: { x: e.clientX, y: e.clientY }, node: n, moved: false };
    } else if (!joint) {
      const id = this.pick(x, y); const node = id && this.selection.includes(id) && !this.bone ? this.graph.objectNode(id) : null;
      if (node) {
        const ray = new THREE.Raycaster(); ray.setFromCamera(this.ndcOf(e), cam);
        const hit = ray.intersectObject(node, true)[0]; const at = hit?.point ?? node.getWorldPosition(new THREE.Vector3());
        // Slide along the floor (a horizontal plane through the grabbed point); Shift lifts.
        const plane = e.shiftKey ? new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(camDir.x, 0, camDir.z).normalize(), at) : new THREE.Plane(new THREE.Vector3(0, 1, 0), -at.y);
        this.direct = { kind: "object", plane, offset: node.getWorldPosition(new THREE.Vector3()).sub(at), start: { x: e.clientX, y: e.clientY }, node, moved: false };
      } else if (!id) this.direct = { kind: "box", plane: new THREE.Plane(), offset: new THREE.Vector3(), start: { x: e.clientX, y: e.clientY }, moved: false };
      else return;
    } else return;
    if (this.direct.kind !== "box") { e.stopImmediatePropagation(); e.preventDefault(); }
    this.canvas.setPointerCapture?.(e.pointerId);
  };

  private readonly onDirectMove = (e: PointerEvent): void => {
    const d = this.direct; if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.start.x, e.clientY - d.start.y) < 4) return;
    if (!d.moved) {
      d.moved = true; this.dragging = true;
      if (d.kind === "joint") {
        d.node!.userData.apexDragStart = d.node!.quaternion.clone(); if (this.bone) this.bone.base = null;
        d.node!.getWorldPosition(this.ikHandle.position); this.ikHandle.updateMatrixWorld(true);
        if (this.jointDrag === "limb") this.startIk(); else this.startJointOnly(d.node as THREE.Bone);
      } else if (d.kind === "object") this.startContact(d.node!);
    }
    if (d.kind === "box") { this.drawBox(d.start, { x: e.clientX, y: e.clientY }); return; }
    const p = this.rayPoint(e, d.plane); if (!p) return;
    if (d.kind === "joint") {
      this.ikHandle.position.copy(p); this.ikHandle.updateMatrixWorld(true);
      if (this.jointDrag === "limb") this.emitIk(false); else this.dragJointOnly(p, false);
    } else {
      const n = d.node!; const want = p.add(d.offset);
      if (n.parent) { n.parent.updateWorldMatrix(true, false); n.position.copy(n.parent.worldToLocal(want)); } else n.position.copy(want);
      n.updateMatrixWorld(true);
      if (this.contact && !this.altHeld && !e.altKey) this.contact.resolve();
      this.emitTransform(false, n);
    }
    this.requestRender();
  };

  private readonly onDirectUp = (e: PointerEvent): void => {
    const d = this.direct; if (!d) return; this.direct = null;
    if (d.kind === "box") {
      this.boxEl && (this.boxEl.style.display = "none");
      if (d.moved) {
        const r = this.canvas.getBoundingClientRect(); const cam = this.activeCamera();
        const x0 = Math.min(d.start.x, e.clientX) - r.left, x1 = Math.max(d.start.x, e.clientX) - r.left, y0 = Math.min(d.start.y, e.clientY) - r.top, y1 = Math.max(d.start.y, e.clientY) - r.top;
        const ids: Id[] = [];
        for (const o of this.project()?.scenes.find((s) => s.id === this.sceneId)?.objects ?? []) {
          const n = this.graph.objectNode(o.id); if (!n || !n.visible) continue;
          const c = new THREE.Box3().setFromObject(n).getCenter(new THREE.Vector3()).project(cam); if (c.z > 1) continue;
          const sx = (c.x + 1) / 2 * r.width, sy = (1 - c.y) / 2 * r.height;
          if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) ids.push(o.id);
        }
        this.downAt = null; // not a click
        for (const cb of [...this.selectCbs]) { try { cb(ids, e.shiftKey || e.ctrlKey || e.metaKey); } catch (err) { console.warn("[engine] onSelect listener threw", err); } }
      }
      return;
    }
    if (!d.moved) return; // a plain click: selection is handled on pointerup elsewhere
    this.downAt = null;
    if (d.kind === "joint") { if (this.jointDrag === "limb") this.emitIk(true); else this.dragJointOnly(null, true); }
    else { this.emitTransform(true, d.node); this.contact = null; }
    this.dragging = false; this.attachGizmo(); this.requestRender();
  };

  private drawBox(a: { x: number; y: number }, b: { x: number; y: number }): void {
    if (this.boxEl && this.boxEl.ownerDocument !== this.canvas.ownerDocument) { this.boxEl.remove(); this.boxEl = null; }
    if (!this.boxEl) {
      this.boxEl = this.canvas.ownerDocument.createElement("div");
      this.boxEl.style.cssText = "position:fixed;border:1px solid #58c8ff;background:rgba(88,200,255,0.12);pointer-events:none;z-index:50;display:none";
      this.canvas.ownerDocument.body.appendChild(this.boxEl);
    }
    const s = this.boxEl.style; s.display = "block";
    s.left = `${Math.min(a.x, b.x)}px`; s.top = `${Math.min(a.y, b.y)}px`; s.width = `${Math.abs(a.x - b.x)}px`; s.height = `${Math.abs(a.y - b.y)}px`;
  }

  /** "Move this joint only": turn just the parent bone so this joint follows the pointer. */
  private jointOnly: { bone: THREE.Bone; parent: THREE.Bone } | null = null;
  private startJointOnly(b: THREE.Bone): void {
    const parent = b.parent as THREE.Bone | null;
    if (!parent?.isBone) { this.jointOnly = null; return; }
    parent.userData.apexDragStart = parent.quaternion.clone();
    this.jointOnly = { bone: b, parent };
    const hips = skeletonRoot(b);
    this.fkLimits = this.useLimits ? new JointLimits(hips, new Map([...this.restMap(hips)].map(([k, v]) => [k, v.q]))) : null;
  }
  private dragJointOnly(p: THREE.Vector3 | null, final: boolean): void {
    const j = this.jointOnly; if (!j || !this.bone) return;
    if (p) {
      const pw = j.parent.getWorldPosition(new THREE.Vector3()); const cur = j.bone.getWorldPosition(new THREE.Vector3()).sub(pw).normalize(); const want = p.clone().sub(pw).normalize();
      const turn = new THREE.Quaternion().setFromUnitVectors(cur, want);
      const wq = j.parent.getWorldQuaternion(new THREE.Quaternion()); const gp = j.parent.parent!.getWorldQuaternion(new THREE.Quaternion());
      j.parent.quaternion.copy(gp.invert().multiply(turn.multiply(wq))); j.parent.updateMatrixWorld(true);
      this.fkLimits?.clamp(j.parent);
    }
    // Report it as the parent bone's rotation (the pose that changed).
    const saved = this.bone; this.bone = { objectId: saved.objectId, name: j.parent.name, base: null };
    this.emitTransform(final, j.parent); this.bone = saved;
    if (final) { this.jointOnly = null; this.fkLimits = null; }
    this.rebuildJoints();
  }

  /** Rotate the selected joint or object around the current axis (wheel, arrow keys, menu). */
  private wheelGesture: { node: THREE.Object3D; timer: ReturnType<typeof setTimeout> | null } | null = null;
  rotateSelection(axis: "view" | "x" | "y" | "z" | "twist" | "tilt" | "current", deg: number, final = true): void {
    const node = this.selectedNode(); if (!node) return;
    const a = axis === "current" ? this.rotAxis : axis;
    const cam = this.activeCamera();
    let v: THREE.Vector3;
    if (a === "x") v = new THREE.Vector3(1, 0, 0); else if (a === "y") v = new THREE.Vector3(0, 1, 0); else if (a === "z") v = new THREE.Vector3(0, 0, 1);
    else if (a === "tilt") v = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    else if (a === "twist" && (node as THREE.Bone).isBone) { const kid = node.children.find((k) => (k as THREE.Bone).isBone); v = kid ? kid.getWorldPosition(new THREE.Vector3()).sub(node.getWorldPosition(new THREE.Vector3())).normalize() : new THREE.Vector3(0, 1, 0).applyQuaternion(node.getWorldQuaternion(new THREE.Quaternion())); }
    else v = cam.getWorldDirection(new THREE.Vector3()).negate();
    // Start a gesture (one undo step for a burst of wheel ticks or key presses).
    if (!this.wheelGesture || this.wheelGesture.node !== node) {
      this.endRotateGesture();
      node.userData.apexDragStart = node.quaternion.clone(); if (this.bone) this.bone.base = null;
      if ((node as THREE.Bone).isBone) { const hips = skeletonRoot(node as THREE.Bone); this.fkLimits = this.useLimits ? new JointLimits(hips, new Map([...this.restMap(hips)].map(([k, vv]) => [k, vv.q]))) : null; }
      this.wheelGesture = { node, timer: null };
    }
    const wq = node.getWorldQuaternion(new THREE.Quaternion()); const pq = node.parent ? node.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
    const turned = new THREE.Quaternion().setFromAxisAngle(v, deg * DEG).multiply(wq);
    node.quaternion.copy(pq.invert().multiply(turned)); node.updateMatrixWorld(true);
    this.emitTransform(false, node);
    const g = this.wheelGesture; if (g.timer) clearTimeout(g.timer);
    g.timer = setTimeout(() => this.endRotateGesture(), final ? 350 : 600);
    this.requestRender();
  }
  private endRotateGesture(): void {
    const g = this.wheelGesture; if (!g) return; this.wheelGesture = null; if (g.timer) clearTimeout(g.timer);
    this.emitTransform(true, g.node); this.fkLimits = null; this.attachGizmo(); this.requestRender();
  }

  private readonly onWheel = (e: WheelEvent): void => {
    if (this.view !== "editor") return;
    e.preventDefault(); e.stopImmediatePropagation();
    const trackpad = e.deltaMode === 0 && (e.deltaX !== 0 || !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 30);
    // Pinch (trackpad) or Ctrl/Cmd + wheel: zoom toward the orbit centre.
    if (e.ctrlKey || e.metaKey) { this.dolly(Math.exp(e.deltaY * (trackpad ? 0.01 : 0.002))); return; }
    const r = this.canvas.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const node = this.selectedNode();
    const over = node && (this.bone ? (this.pickJoint(x, y) !== null || this.pick(x, y) === this.bone.objectId) : this.pick(x, y) === this.selection[0]);
    if (node && over) {
      // Over the selection: rotate it. Shift = fine steps. (macOS turns Shift+wheel into deltaX.)
      const dy = e.deltaY !== 0 ? e.deltaY : e.deltaX; const fine = e.shiftKey ? 0.2 : 1;
      const step = trackpad ? -dy * 0.35 : -Math.sign(dy) * 5;
      if (trackpad && e.deltaX !== 0 && e.deltaY !== 0 && !e.shiftKey) this.rotateSelection("tilt", -e.deltaX * 0.35 * fine, false);
      this.rotateSelection("current", step * fine, false);
      return;
    }
    if (trackpad) {
      // Two-finger swipe: orbit; with Shift: pan.
      if (e.shiftKey) this.panBy(e.deltaX, e.deltaY); else this.orbitBy(e.deltaX * 0.005, e.deltaY * 0.005);
    } else this.dolly(Math.exp(e.deltaY * 0.0015));
  };

  private dolly(f: number): void {
    const t = this.orbit.target; const off = this.editorCam.position.clone().sub(t);
    off.multiplyScalar(THREE.MathUtils.clamp(f, 0.5, 2)); if (off.length() < 0.02) off.setLength(0.02);
    this.editorCam.position.copy(t).add(off); this.orbit.update(); this.requestRender();
  }
  private orbitBy(dAz: number, dPol: number): void {
    const t = this.orbit.target; const off = this.editorCam.position.clone().sub(t); const sph = new THREE.Spherical().setFromVector3(off);
    sph.theta -= dAz; sph.phi = THREE.MathUtils.clamp(sph.phi - dPol, 0.02, Math.PI - 0.02);
    this.editorCam.position.copy(t).add(new THREE.Vector3().setFromSpherical(sph)); this.editorCam.lookAt(t); this.orbit.update(); this.requestRender();
  }
  private panBy(dx: number, dy: number): void {
    const dist = this.editorCam.position.distanceTo(this.orbit.target); const k = dist * 0.0015;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.editorCam.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.editorCam.quaternion);
    const move = right.multiplyScalar(dx * k).add(up.multiplyScalar(-dy * k));
    this.editorCam.position.add(move); this.orbit.target.add(move); this.orbit.update(); this.requestRender();
  }

  /** Right button: a drag orbits the view; a click (moved under 5 px) opens the menu on release. */
  private right: { x: number; y: number; moved: boolean; up: boolean; pending: MouseEvent | null } | null = null;
  private readonly onRightDown = (e: PointerEvent): void => { if (e.button === 2) this.right = { x: e.clientX, y: e.clientY, moved: false, up: false, pending: null }; };
  private readonly onRightMove = (e: PointerEvent): void => { const r = this.right; if (r && !r.up && Math.hypot(e.clientX - r.x, e.clientY - r.y) > 5) r.moved = true; };
  private readonly onRightUp = (e: PointerEvent): void => {
    const r = this.right; if (!r || e.button !== 2) return;
    r.up = true;
    if (r.moved) { this.right = null; return; }
    // macOS sends the menu event on press (held until release here); Windows/Linux send it after release.
    if (r.pending) { const ev = r.pending; this.right = null; this.openContext(ev); }
    else setTimeout(() => { if (this.right === r) this.right = null; }, 300);
  };
  private readonly onContext = (e: MouseEvent): void => {
    e.preventDefault();
    const r = this.right;
    if (r && !r.up) { r.pending = e; return; } // still held: wait to see if it becomes a drag
    if (r?.moved) return;
    this.right = null; this.openContext(e);
  };
  private openContext(e: MouseEvent): void {
    const r = this.canvas.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const joint = this.pickJoint(x, y); const id = joint ? joint.objectId : this.pick(x, y);
    const ev = { x: e.clientX, y: e.clientY, objectId: id, bone: joint?.name ?? null };
    for (const cb of [...this.contextCbs]) { try { cb(ev); } catch (err) { console.warn("[engine] onContextMenu listener threw", err); } }
  }

  /* ---------------- ghost poses (onion skin) ---------------- */

  private ghostsOn = true;
  private readonly ghosts = (() => { const g = new THREE.Group(); g.userData.apexHelper = true; g.renderOrder = 998; return g; })();
  /** Stick-figure ghosts of the posed model at its previous and next keyframes (orange / green). */
  setGhosts(on: boolean): void { this.ghostsOn = on; this.rebuildGhosts(); this.requestRender(); }
  private rebuildGhosts(): void {
    for (const c of [...this.ghosts.children]) { c.removeFromParent(); const l = c as THREE.LineSegments; l.geometry?.dispose(); (l.material as THREE.Material)?.dispose(); }
    if (!this.ghosts.parent) this.graph.scene.add(this.ghosts);
    if (!this.ghostsOn || !this.boneMode) return;
    const o = this.project()?.scenes.find((s) => s.id === this.sceneId)?.objects.find((x) => x.id === this.boneMode);
    if (!o || o.kind !== "model") return;
    const times = new Set<number>();
    const add = (a: { keyframes?: { t: number }[] } | undefined) => a?.keyframes?.forEach((k) => times.add(k.t));
    for (const tr of Object.values(o.poses)) { add(tr.rotation); add(tr.position); }
    add(o.transform.position); add(o.transform.rotation);
    const sorted = [...times].sort((a, b) => a - b); const eps = 1;
    const prev = [...sorted].reverse().find((t) => t < this.time - eps); const next = sorted.find((t) => t > this.time + eps);
    const root = this.graph.objectNode(o.id); if (!root || (prev === undefined && next === undefined)) return;
    const bones: THREE.Bone[] = []; root.traverse((b) => { if ((b as THREE.Bone).isBone && !b.userData.apexDeleted && (b.parent as THREE.Bone | null)?.isBone && !/_end$|end$/i.test(b.name)) bones.push(b as THREE.Bone); });
    if (!bones.length) return;
    const capture = (t: number) => { this.graph.update(t); root.updateMatrixWorld(true); const pts: number[] = []; for (const b of bones) { const a = b.parent!.getWorldPosition(new THREE.Vector3()), c = b.getWorldPosition(new THREE.Vector3()); pts.push(a.x, a.y, a.z, c.x, c.y, c.z); } return pts; };
    const lines = (pts: number[], color: number) => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3)); const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75, depthTest: false })); l.renderOrder = 998; l.userData.apexHelper = true; return l; };
    if (prev !== undefined) this.ghosts.add(lines(capture(prev), 0xff9a3c));
    if (next !== undefined) this.ghosts.add(lines(capture(next), 0x5ad17a));
    this.graph.update(this.time); root.updateMatrixWorld(true);
  }

  /* ---------------- contact while dragging ---------------- */

  private contact: DragContact | null = null;
  private altHeld = false;
  private readonly onAltKey = (e: KeyboardEvent): void => { this.altHeld = e.altKey; };
  private readonly onBlurAlt = (): void => { this.altHeld = false; };

  private startContact(node: THREE.Object3D): void {
    this.contact = null;
    const scene = this.project()?.scenes.find((s) => s.id === this.sceneId);
    if (!scene || scene.physics?.modelsCollide === false) return;
    const id = this.graph.objectIdOf(node); const me = scene.objects.find((o) => o.id === id);
    if (!me || me.kind !== "model" || me.collision?.enabled === false) return;
    const vis = (m: THREE.Mesh) => this.visibleInScene(m, true);
    const self = snapshotSolid(me.id, node, vis); if (!self) return;
    const related = (o: THREE.Object3D) => { for (let x: THREE.Object3D | null = o; x; x = x.parent) if (x === node) return true; for (let x: THREE.Object3D | null = node; x; x = x.parent) if (x === o) return true; return false; };
    const others: Solid[] = [];
    for (const o of scene.objects) {
      if (o.kind !== "model" || o.id === me.id || o.collision?.enabled === false) continue;
      const n = this.graph.objectNode(o.id); if (!n || !this.visibleInScene(n) || related(n)) continue;
      const sd = snapshotSolid(o.id, n, vis); if (sd) others.push(sd);
    }
    const gp = scene.environment.groundPlane;
    this.contact = new DragContact(self, others, gp.enabled ? gp.height : null);
  }

  /* ---------------- pull/push posing (IK) ---------------- */


  private readonly ikHandle = new THREE.Object3D();
  private pinFeet = true;
  private useLimits = true;
  private fkLimits: JointLimits | null = null;
  /** Posing options: keep the feet planted while pulling; keep joints within natural ranges. */
  private pins: Record<string, boolean> = {};
  private showHelperBones = false;
  setIkOptions(o: { pinFeet?: boolean; limits?: boolean; pins?: Record<string, boolean>; helpers?: boolean }): void {
    if (o.pinFeet !== undefined) this.pinFeet = o.pinFeet; if (o.limits !== undefined) this.useLimits = o.limits;
    if (o.pins) this.pins = { ...o.pins };
    if (o.helpers !== undefined) this.showHelperBones = o.helpers;
    if (o.pinFeet !== undefined || o.pins || o.helpers !== undefined) { this.rebuildJoints(); this.requestRender(); }
  }

  /** Every bone of the skeleton as it is without its pose override (its rest or animated pose). */
  private restMap(hips: THREE.Bone): Map<THREE.Bone, { q: THREE.Quaternion; p: THREE.Vector3 }> {
    const o = this.project()?.scenes.find((sc) => sc.id === this.sceneId)?.objects.find((x) => x.id === this.bone?.objectId);
    const poses = o?.kind === "model" ? o.poses : {};
    const base = new Map<THREE.Bone, { q: THREE.Quaternion; p: THREE.Vector3 }>();
    hips.traverse((c) => {
      if (!(c as THREE.Bone).isBone) return; const b = c as THREE.Bone; const pr = poses[b.name];
      const r = pr ? evaluate(pr.rotation, this.time) : [0, 0, 0]; const p = pr ? evaluate(pr.position, this.time) : [0, 0, 0];
      const delta = new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0]! * DEG, r[1]! * DEG, r[2]! * DEG, "XYZ"));
      const startQ = (b.userData.apexDragStart as THREE.Quaternion | undefined) ?? b.quaternion;
      base.set(b, { q: startQ.clone().multiply(delta.invert()), p: b.position.clone().sub(new THREE.Vector3(p[0], p[1], p[2])) });
    });
    return base;
  }
  private ik: { st: DragState; bone: THREE.Bone; base: Map<THREE.Bone, { q: THREE.Quaternion; p: THREE.Vector3 }>; touched: Set<THREE.Bone> } | null = null;

  /** At the start of a move drag: remember every bone's pose without its override, and pin the feet. */
  private startIk(): void {
    const n = this.bone ? this.graph.boneNode(this.bone.objectId, this.bone.name) : null;
    if (!n || !(n as THREE.Bone).isBone) { this.ik = null; return; }
    const base = this.restMap(skeletonRoot(n as THREE.Bone));
    const st = beginDrag(n as THREE.Bone, { pinFeet: this.pinFeet, limits: this.useLimits, rest: new Map([...base].map(([k, v]) => [k, v.q])), pins: this.pins });
    this.ik = { st, bone: n as THREE.Bone, base, touched: new Set() };
    this.ikContact = this.altHeld ? null : this.poseContact(n as THREE.Bone);
  }

  /** Other models (and the floor) a pose drag must not push this character's limbs into. */
  private ikContact: { radii: Map<THREE.Bone, number>; others: Solid[]; ground: number | null; skip: Set<THREE.Bone>; last: THREE.Vector3; limb: Set<THREE.Bone>; body: THREE.Bone[]; selfSkip: Set<string> } | null = null;
  private poseContact(bone: THREE.Bone): typeof this.ikContact {
    const scene = this.project()?.scenes.find((s) => s.id === this.sceneId);
    if (!scene || scene.physics?.modelsCollide === false || !this.bone) return null;
    const me = scene.objects.find((o) => o.id === this.bone!.objectId); const root = this.graph.objectNode(this.bone.objectId);
    if (!me || me.kind !== "model" || me.collision?.enabled === false || !root) return null;
    const radii = boneRadii(root); if (!radii.size) return null;
    const vis = (m: THREE.Mesh) => this.visibleInScene(m, true); const others: Solid[] = [];
    for (const o of scene.objects) {
      if (o.kind !== "model" || o.id === me.id || o.collision?.enabled === false) continue;
      const n = this.graph.objectNode(o.id); if (!n || !this.visibleInScene(n)) continue;
      let inside = false; for (let x: THREE.Object3D | null = n; x; x = x.parent) if (x === root) inside = true; if (inside) continue;
      const sd = snapshotSolid(o.id, n, vis); if (sd) others.push(sd);
    }
    const gp = scene.environment.groundPlane;
    // The limb being pulled: the dragged bone, everything below it, and its parents up to the
    // first branch (the chest for an arm, the hips for a leg). It mustn't pass through the rest
    // of the body either.
    const limb = new Set<THREE.Bone>(); bone.traverse((o) => { if ((o as THREE.Bone).isBone) limb.add(o as THREE.Bone); });
    for (let x: THREE.Object3D | null = bone.parent; x && (x as THREE.Bone).isBone; x = x.parent) { if (x.children.filter((k) => (k as THREE.Bone).isBone).length > 1) break; limb.add(x as THREE.Bone); }
    const body = [...radii.keys()].filter((b) => !limb.has(b));
    // The first two bones of the limb (shoulder and upper arm, or thigh) are joined to the body and
    // always close to it; only the bones further out (forearm, hand, fingers; shin, foot) are tested.
    let top: THREE.Bone = bone; while (top.parent && limb.has(top.parent as THREE.Bone)) top = top.parent as THREE.Bone;
    const nearBody = new Set<THREE.Bone>([top]); for (const k of top.children) if ((k as THREE.Bone).isBone && limb.has(k as THREE.Bone)) nearBody.add(k as THREE.Bone);
    for (const b of nearBody) limb.delete(b);
    const c = { radii, others, ground: gp.enabled ? gp.height : null, skip: new Set<THREE.Bone>(), last: bone.getWorldPosition(new THREE.Vector3()), limb, body, selfSkip: new Set<string>() };
    if (skeletonRoot(bone) === bone) { c.limb.clear(); c.body = []; } // pulling the hips: the whole body moves together
    // Limbs already touching something when the drag starts (feet on the floor, an arm at the side) are left alone.
    for (const b of radii.keys()) if (this.boneTouches(b, c)) c.skip.add(b);
    for (const a of limb) if (radii.has(a)) for (const b of body) if (this.selfPair(a, b, c)) c.selfSkip.add(a.uuid + b.uuid);
    return c;
  }
  private boneTouches(b: THREE.Bone, c: NonNullable<typeof this.ikContact>): boolean {
    const r = c.radii.get(b)!; const [a, e] = boneSegment(b);
    if (c.ground !== null && Math.min(a.y, e.y) - r < c.ground) return true;
    return c.others.some((s) => capsuleHitsSolid(a, e, r, s));
  }
  private poseTouches(c: NonNullable<typeof this.ikContact>): boolean {
    for (const b of c.radii.keys()) if (!c.skip.has(b) && this.boneTouches(b, c)) return true;
    for (const a of c.limb) if (c.radii.has(a)) for (const b of c.body) if (!c.selfSkip.has(a.uuid + b.uuid) && this.selfPair(a, b, c)) return true;
    return false;
  }
  /** Limb bone `a` touches body bone `b` (capsule vs capsule; parent and child never count). */
  private selfPair(a: THREE.Bone, b: THREE.Bone, c: NonNullable<typeof this.ikContact>): boolean {
    if (a.parent === b || b.parent === a) return false;
    const [a0, a1] = boneSegment(a), [b0, b1] = boneSegment(b);
    return segmentDistance(a0, a1, b0, b1) < c.radii.get(a)! + c.radii.get(b)!;
  }

  private emitIk(final: boolean): void {
    if (!this.ik || !this.bone) { if (final) this.ik = null; return; }
    const target = this.ikHandle.getWorldPosition(new THREE.Vector3());
    const skel: THREE.Bone[] = []; this.ik.st.hips.traverse((o) => { if ((o as THREE.Bone).isBone) skel.push(o as THREE.Bone); });
    const save = () => ({ q: skel.map((b) => b.quaternion.clone()), p: this.ik!.st.hips.position.clone() });
    const load = (s: { q: THREE.Quaternion[]; p: THREE.Vector3 }) => { skel.forEach((b, i) => b.quaternion.copy(s.q[i]!)); this.ik!.st.hips.position.copy(s.p); this.ik!.st.hips.updateMatrixWorld(true); };
    const before = save();
    let { changed, hipsMoved } = dragJoint(this.ik.bone, target, this.ik.st);
    const c = this.altHeld ? null : this.ikContact;
    if (c && this.poseTouches(c)) {
      // Stop the limb where it meets another model or the floor (furthest contact-free point).
      let lo = 0, hi = 1, good = before;
      for (let i = 0; i < 8; i++) {
        const m = (lo + hi) / 2; load(before); const r = dragJoint(this.ik.bone, c.last.clone().lerp(target, m), this.ik.st);
        r.changed.forEach((b) => changed.add(b)); hipsMoved ||= r.hipsMoved;
        if (this.poseTouches(c)) hi = m; else { lo = m; good = save(); }
      }
      load(good); c.last.lerp(target, lo);
    } else if (c) c.last.copy(target);
    changed.forEach((b) => this.ik!.touched.add(b)); if (hipsMoved) this.ik.touched.add(this.ik.st.hips);
    const bones: { bone: string; rotation: [number, number, number]; position?: [number, number, number] }[] = [];
    const all = this.ik.touched; hipsMoved = this.ik.st.hips.position.distanceToSquared(this.ik.base.get(this.ik.st.hips)?.p ?? this.ik.st.hips.position) > 1e-12;
    for (const b of all) {
      const base = this.ik.base.get(b); if (!base) continue;
      const e = new THREE.Euler().setFromQuaternion(base.q.clone().invert().multiply(b.quaternion), "XYZ");
      const entry: { bone: string; rotation: [number, number, number]; position?: [number, number, number] } = { bone: b.name, rotation: [e.x / DEG, e.y / DEG, e.z / DEG] };
      if (b === this.ik.st.hips && hipsMoved) { const d = b.position.clone().sub(base.p); entry.position = [d.x, d.y, d.z]; }
      bones.push(entry);
    }
    const ev = { objectId: this.bone.objectId, bone: this.bone.name, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number], final, bones };
    for (const cb of [...this.transformCbs]) { try { cb(ev); } catch (err) { console.warn("[engine] onTransform listener threw", err); } }
    this.rebuildJoints();
    if (final) { this.ik = null; this.attachGizmo(); }
  }

  /** Gizmo on the selected bone (rotate, local) or the selected object. */
  private attachGizmo(): void {
    if (this.dragging) return;
    if (this.bone) {
      const n = this.graph.boneNode(this.bone.objectId, this.bone.name);
      if (n && this.gizmoMode === "translate") {
        // Move = pull/push the joint (IK); the handle sits on the joint in world space.
        n.updateMatrixWorld(true); n.getWorldPosition(this.ikHandle.position); this.ikHandle.updateMatrixWorld(true);
        this.gizmo.setMode("translate"); this.gizmo.setSpace("world"); this.gizmo.attach(this.ikHandle); return;
      }
      if (n) { this.gizmo.setMode("rotate"); this.gizmo.setSpace("local"); this.gizmo.attach(n); return; }
    }
    const node = this.selection.length === 1 ? this.graph.objectNode(this.selection[0]!) : null;
    if (node && this.gizmoMode !== "none") { this.gizmo.setMode(this.gizmoMode); this.gizmo.attach(node); } else this.gizmo.detach();
  }

  /** Small pickable spheres on every bone of the model being posed. */
  /* ---------------- hover highlight (bone list → viewport) ---------------- */

  private hoverBone: { objectId: string; name: string } | null = null;
  private readonly hoverGroup = (() => { const g = new THREE.Group(); g.userData.apexHelper = true; return g; })();
  /** Highlight one bone (a bright joint plus its bone out to the child joints) while the bone list is hovered; null clears. */
  highlightBone(objectId: string | null, name: string | null): void {
    this.hoverBone = objectId && name ? { objectId, name } : null; this.refreshHover(); this.requestRender();
  }
  private refreshHover(): void {
    for (const c of [...this.hoverGroup.children]) { c.removeFromParent(); const m = c as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material)?.dispose(); }
    if (!this.hoverGroup.parent) this.graph.scene.add(this.hoverGroup);
    const h = this.hoverBone; if (!h) return;
    const b = this.graph.boneNode(h.objectId, h.name); const root = this.graph.objectNode(h.objectId); if (!b || !root) return;
    const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).y || 1;
    const mat = () => new THREE.MeshBasicMaterial({ color: this.viewOpts.hoverColor, depthTest: false, transparent: true, opacity: 0.95 });
    const p = b.getWorldPosition(new THREE.Vector3());
    const ball = new THREE.Mesh(new THREE.SphereGeometry(size * 0.018, 14, 10), mat()); ball.position.copy(p); ball.renderOrder = 1000; this.hoverGroup.add(ball);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(size * 0.032, size * 0.004, 6, 28), mat()); ring.position.copy(p); ring.quaternion.copy(this.activeCamera().quaternion); ring.renderOrder = 1000; this.hoverGroup.add(ring);
    // The bone itself: a tapered rod from this joint to each child joint (or along its length if it's an end bone).
    const kids = b.children.filter((c) => (c as THREE.Bone).isBone);
    const ends = kids.length ? kids.map((c) => c.getWorldPosition(new THREE.Vector3())) : [];
    for (const q of ends) {
      const d = q.clone().sub(p); const len = d.length(); if (len < 1e-6) continue;
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(size * 0.003, size * 0.009, len, 8), mat());
      rod.position.copy(p).addScaledVector(d, 0.5); rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); rod.renderOrder = 1000; this.hoverGroup.add(rod);
    }
  }

  private rebuildJoints(): void {
    if (this.hoverBone) this.refreshHover();
    for (const j of [...this.joints.children]) { j.removeFromParent(); ((j as THREE.Mesh).geometry as THREE.BufferGeometry | undefined)?.dispose(); }
    if (!this.boneMode) return;
    const root = this.graph.objectNode(this.boneMode);
    if (!root) return;
    const bones: THREE.Object3D[] = [];
    root.traverse((o) => { if ((o as THREE.Bone).isBone && o.name && !o.userData.apexDeleted && !/_end$|end$/i.test(o.name)) bones.push(o); });
    if (!bones.length) return;
    // Only joints that actually move the mesh (helper, IK-target, attachment and root bones that
    // bend nothing are hidden unless asked for).
    if (!this.showHelperBones) { const live = deformingBones(root); if (live.size) bones.splice(0, bones.length, ...bones.filter((b) => live.has(b))); }
    const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).y || 1;
    const geo = new THREE.SphereGeometry(size * 0.008 * this.viewOpts.jointScale, 8, 6);
    const pinGeo = new THREE.OctahedronGeometry(size * 0.014 * this.viewOpts.jointScale);
    for (const b of bones) {
      const sel = this.bone?.name === b.name; const pinned = isPinned(b.name, this.pinFeet, this.pins);
      // Pinned joints: a larger red diamond, so it's clear what stays put while pulling.
      const m = new THREE.Mesh(pinned ? pinGeo : geo, new THREE.MeshBasicMaterial({ color: sel ? 0xffb020 : pinned ? 0xff4d5e : 0x58c8ff, depthTest: false, transparent: true, opacity: sel ? 1 : 0.85 }));
      m.renderOrder = 999;
      b.getWorldPosition(m.position);
      m.userData.apexHelper = true;
      m.userData.apexBone = { objectId: this.boneMode, name: b.name };
      this.joints.add(m);
    }
  }

  private pickJoint(x: number, y: number): { objectId: Id; name: string } | null {
    if (!this.joints.children.length) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2((x / Math.max(1, rect.width)) * 2 - 1, -(y / Math.max(1, rect.height)) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.activeCamera());
    // Generous screen-space tolerance: joints are tiny.
    const cam = this.activeCamera();
    let best: { objectId: Id; name: string } | null = null, bd = 14;
    for (const j of this.joints.children) {
      const p = j.position.clone().project(cam);
      if (p.z > 1) continue;
      const d = Math.hypot((p.x - ndc.x) * rect.width / 2, (p.y - ndc.y) * rect.height / 2);
      if (d < bd) { bd = d; best = j.userData.apexBone as { objectId: Id; name: string }; }
    }
    return best;
  }

  setSelection(ids: Id[]): void {
    this.selection = [...ids];
    if (this.bone) { this.updateSelectBox(); this.requestRender(); return; }
    const node = ids.length === 1 ? this.graph.objectNode(ids[0]!) : null;
    if (node && this.gizmoMode !== "none") this.gizmo.attach(node); else this.gizmo.detach();
    this.updateSelectBox();
    this.requestRender();
  }

  private gizmoMode: GizmoMode = "translate";
  setGizmo(mode: GizmoMode, space: "local" | "world"): void {
    this.gizmoMode = mode;
    if (this.bone) { this.attachGizmo(); this.requestRender(); return; }
    this.gizmo.setSpace(space);
    if (mode === "none") this.gizmo.detach();
    else {
      this.gizmo.setMode(mode);
      const node = this.selection.length === 1 ? this.graph.objectNode(this.selection[0]!) : null;
      if (node) this.gizmo.attach(node);
    }
    this.requestRender();
  }

  setSnap(snap: { translate?: number; rotateDeg?: number; scale?: number } | null): void {
    this.gizmo.setTranslationSnap(snap?.translate ?? null);
    this.gizmo.setRotationSnap(snap?.rotateDeg ? snap.rotateDeg * DEG : null);
    this.gizmo.setScaleSnap(snap?.scale ?? null);
  }

  pick(x: number, y: number): Id | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x) / Math.max(1, rect.width)) * 2 - 1, -((y) / Math.max(1, rect.height)) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.activeCamera());
    const targets: THREE.Object3D[] = [];
    this.graph.scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !o.userData.apexHelper && this.graph.objectIdOf(o) && o.visible) targets.push(o);
    });
    for (const h of this.helpers.children) targets.push(h);
    const hit = ray.intersectObjects(targets, false)[0];
    if (!hit) return null;
    const viaHelper = hit.object.userData.apexFor as Id | undefined;
    return viaHelper ?? this.graph.objectIdOf(hit.object);
  }

  surfaceBelow(point: [number, number, number], opts?: { ignore?: Id[] }): { y: number; normal: [number, number, number]; objectId: Id } | null {
    this.syncScene();
    this.graph.scene.updateMatrixWorld(true);
    const ignore = new Set(opts?.ignore ?? []);
    const targets: THREE.Mesh[] = [];
    this.graph.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.apexHelper || mesh.userData.lodLevel > 0) return;
      if (!this.visibleInScene(mesh, true)) return;
      const id = this.graph.objectIdOf(mesh);
      if (!id || ignore.has(id)) return;
      // Skinned meshes are posed on the GPU; their bind-pose triangles would mislead snapping.
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
      targets.push(mesh);
    });
    if (!targets.length) return null;
    // Big maps: build a BVH once per geometry so each query stays well under a millisecond.
    for (const m of targets) {
      const g = m.geometry as THREE.BufferGeometry & { boundsTree?: unknown; computeBoundsTree?: typeof computeBoundsTree };
      if (!g.boundsTree && (g.index?.count ?? g.attributes.position?.count ?? 0) > 3000) {
        g.computeBoundsTree = computeBoundsTree;
        g.computeBoundsTree();
        m.raycast = acceleratedRaycast;
      }
    }
    const ray = new THREE.Raycaster(new THREE.Vector3(...point), new THREE.Vector3(0, -1, 0));
    (ray as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly = false;
    const hit = ray.intersectObjects(targets, false)[0];
    if (!hit) return null;
    const n = hit.face?.normal.clone().transformDirection(hit.object.matrixWorld) ?? new THREE.Vector3(0, 1, 0);
    if (n.y < 0) n.negate();
    return { y: hit.point.y, normal: [n.x, n.y, n.z], objectId: this.graph.objectIdOf(hit.object)! };
  }

  /** Visible up to the scene root. `ignoreLod`: a full-detail LOD level counts even when a simpler level is showing. */
  private visibleInScene(o: THREE.Object3D, ignoreLod = false): boolean {
    for (let n: THREE.Object3D | null = o; n; n = n.parent) if (!n.visible && !(ignoreLod && n === o && n.userData.lodLevel === 0)) return false;
    return true;
  }

  getEditorCameraTransform(): { position: [number, number, number]; rotation: [number, number, number]; focalLengthMm: number } {
    const p = this.editorCam.position, r = new THREE.Euler().setFromQuaternion(this.editorCam.quaternion, "XYZ");
    return { position: [p.x, p.y, p.z], rotation: [r.x / DEG, r.y / DEG, r.z / DEG], focalLengthMm: focalFromFov(this.editorCam.fov) };
  }

  getWorldPose(objectId: Id, bone?: string): ObjectWorldPose | null {
    this.syncScene();
    return this.graph.worldPose(objectId, bone);
  }

  onTransform(cb: TransformCb): () => void { this.transformCbs.add(cb); return () => { this.transformCbs.delete(cb); }; }
  onSelect(cb: SelectCb): () => void { this.selectCbs.add(cb); return () => { this.selectCbs.delete(cb); }; }

  resize(width: number, height: number, dpr: number): void {
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    this.requestRender();
  }

  dispose(): void {
    this.painter?.dispose(); this.painter = null;
    this.canvas.removeEventListener("pointerdown", this.onDirectDown, { capture: true }); this.canvas.removeEventListener("pointermove", this.onDirectMove); window.removeEventListener("pointerup", this.onDirectUp);
    this.canvas.removeEventListener("wheel", this.onWheel, { capture: true }); this.canvas.removeEventListener("contextmenu", this.onContext); this.canvas.removeEventListener("pointerdown", this.onRightDown, { capture: true }); window.removeEventListener("pointermove", this.onRightMove); window.removeEventListener("pointerup", this.onRightUp); this.boxEl?.remove();
    this.canvas.removeEventListener("pointerdown", this.onThrowDown, { capture: true }); this.canvas.removeEventListener("pointermove", this.onThrowMove); window.removeEventListener("pointerup", this.onThrowUp);
    this.canvas.removeEventListener("pointerdown", this.onPaintDown, { capture: true }); this.canvas.removeEventListener("pointermove", this.onPaintMove); window.removeEventListener("pointerup", this.onPaintUp);
    window.removeEventListener("keydown", this.onAltKey); window.removeEventListener("keyup", this.onAltKey); window.removeEventListener("blur", this.onBlurAlt);
    if (this.disposed) return;
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener("pointerdown", this.onDown);
    this.canvas.removeEventListener("pointerup", this.onUp);
    this.gizmo.detach();
    this.gizmo.dispose();
    this.orbit.dispose();
    this.graph.dispose();
    this.post?.dispose();
    this.renderer.dispose();
    this.transformCbs.clear(); this.selectCbs.clear();
    this.onDispose?.();
  }

  /* ------------------------------ internals ------------------------------ */

  projectChanged(_p: Project): void {
    if (this.dragging) return; // don't fight the gizmo mid-drag
    this.syncScene();
    this.requestRender();
  }

  private syncScene(): void {
    const scene = this.project()?.scenes.find((s) => s.id === this.sceneId);
    if (!scene) return;
    this.graph.sync(scene);
    if (!this.dragging) this.graph.update(this.time);
    this.rebuildHelpers();
    if (this.boneMode) { this.rebuildJoints(); if (this.bone && !this.dragging) this.attachGizmo(); }
    if (!this.dragging) this.rebuildGhosts();
    this.updateSelectBox();
  }

  private rebuildHelpers(): void {
    for (const h of [...this.helpers.children]) { h.removeFromParent(); (h as unknown as { dispose?: () => void }).dispose?.(); }
    for (const { id, camera } of this.graph.cameras()) {
      if (this.view === id) continue;
      const h = new THREE.CameraHelper(camera);
      h.userData.apexHelper = true;
      this.helpers.add(h);
      // Pickable proxy at the camera position.
      const proxy = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.0, depthWrite: false }));
      camera.getWorldPosition(proxy.position);
      proxy.userData.apexFor = id;
      proxy.userData.apexHelper = true;
      this.helpers.add(proxy);
    }
    for (const l of this.graph.lights()) {
      let h: THREE.Object3D | null = null;
      if ((l as THREE.DirectionalLight).isDirectionalLight) h = new THREE.DirectionalLightHelper(l as THREE.DirectionalLight, 0.5);
      else if ((l as THREE.SpotLight).isSpotLight) h = new THREE.SpotLightHelper(l as THREE.SpotLight);
      else if ((l as THREE.PointLight).isPointLight) h = new THREE.PointLightHelper(l as THREE.PointLight, 0.2);
      if (h) {
        h.userData.apexHelper = true;
        const id = this.graph.objectIdOf(l);
        if (id) h.traverse((c) => { c.userData.apexFor = id; });
        this.helpers.add(h);
      }
    }
  }

  private updateSelectBox(): void {
    const node = this.selection.length ? this.graph.objectNode(this.selection[0]!) : null;
    if (node) { this.selectBox.setFromObject(node); this.selectBox.visible = true; } else this.selectBox.visible = false;
  }

  private emitTransform(final: boolean, nodeArg?: THREE.Object3D | null): void {
    const node = nodeArg ?? this.gizmo.object;
    if (!node) return;
    if (node === this.ikHandle) { this.emitIk(final); return; }
    if (this.bone && node.name === this.bone.name && !(node.userData.apexId)) {
      // Pose override = base⁻¹ · current, where base is the bone without its override.
      if (!this.bone.base) {
        const o = this.project()?.scenes.find((s) => s.id === this.sceneId)?.objects.find((x) => x.id === this.bone!.objectId);
        const pr = o?.kind === "model" ? o.poses[this.bone.name] : undefined;
        const r = pr ? evaluate(pr.rotation, this.time) : [0, 0, 0];
        const startQ = node.userData.apexDragStart as THREE.Quaternion | undefined ?? node.quaternion;
        const delta = new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0]! * DEG, r[1]! * DEG, r[2]! * DEG, "XYZ"));
        this.bone.base = startQ.clone().multiply(delta.invert());
      }
      // Keep the joint inside its natural range while rotating.
      if ((node as THREE.Bone).isBone) this.fkLimits?.clamp(node as THREE.Bone);
      const d = this.bone.base.clone().invert().multiply(node.quaternion);
      const e = new THREE.Euler().setFromQuaternion(d, "XYZ");
      const ev = { objectId: this.bone.objectId, bone: this.bone.name, position: [0, 0, 0] as [number, number, number], rotation: [e.x / DEG, e.y / DEG, e.z / DEG] as [number, number, number], scale: [1, 1, 1] as [number, number, number], final };
      for (const cb of [...this.transformCbs]) { try { cb(ev); } catch (err) { console.warn("[engine] onTransform listener threw", err); } }
      if (final) this.bone.base = null;
      this.rebuildJoints();
      return;
    }
    const id = this.graph.objectIdOf(node);
    if (!id) return;
    const e = {
      objectId: id,
      position: [node.position.x, node.position.y, node.position.z] as [number, number, number],
      rotation: [node.rotation.x / DEG, node.rotation.y / DEG, node.rotation.z / DEG] as [number, number, number],
      scale: [node.scale.x, node.scale.y, node.scale.z] as [number, number, number],
      final,
    };
    for (const cb of [...this.transformCbs]) { try { cb(e); } catch (err) { console.warn("[engine] onTransform listener threw", err); } }
    this.updateSelectBox();
  }

  private readonly onDown = (e: PointerEvent): void => { this.downAt = { x: e.clientX, y: e.clientY }; };
  private readonly onUp = (e: PointerEvent): void => {
    const d = this.downAt;
    this.downAt = null;
    if (!d || this.dragging || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4 || e.button !== 0) return;
    const rect = this.canvas.getBoundingClientRect();
    const joint = this.pickJoint(e.clientX - rect.left, e.clientY - rect.top);
    if (joint) { for (const cb of [...this.boneSelectCbs]) { try { cb(joint.objectId, joint.name); } catch (err) { console.warn("[engine] onBoneSelect listener threw", err); } } return; }
    const id = this.pick(e.clientX - rect.left, e.clientY - rect.top);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    for (const cb of [...this.selectCbs]) { try { cb(id ? [id] : [], additive); } catch (err) { console.warn("[engine] onSelect listener threw", err); } }
  };

  private activeCamera(): THREE.Camera {
    if (this.view !== "editor") { const c = this.graph.cameraOf(this.view); if (c) return c; }
    return this.editorCam;
  }

  private frameAll(): void {
    const box = new THREE.Box3();
    this.graph.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh && this.graph.objectIdOf(o)) box.expandByObject(o); });
    if (box.isEmpty()) return;
    this.framedOnce = true;
    this.fitEditor(box);
    const size = box.getSize(new THREE.Vector3()).length();
    this.gridBase = Math.max(0.05, Math.pow(10, Math.round(Math.log10(Math.max(1e-3, size / 4))))); this.grid.scale.setScalar(this.gridBase * this.viewOpts.gridScale);
  }

  private fitEditor(box: THREE.Box3): void {
    const dir = this.editorCam.position.clone().sub(this.orbit.target);
    fitCamera(this.editorCam, box, dir.lengthSq() > 0 ? dir : undefined);
    this.orbit.target.copy(box.getCenter(new THREE.Vector3()));
    this.orbit.update();
    this.requestRender();
  }

  private requestRender(): void {
    if (this.raf || this.disposed) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  private draw(): void {
    if (this.disposed) return;
    if (this.viewOpts.fps && this.fpsCb) { const now = performance.now(); this.frames.push(now); while (this.frames.length && now - this.frames[0]! > 1000) this.frames.shift(); if (now - (this.lastFpsAt ?? 0) > 500) { this.lastFpsAt = now; this.fpsCb(this.frames.length); } }
    const scene = this.project()?.scenes.find((s) => s.id === this.sceneId);
    const cam = this.activeCamera();
    const w = this.canvas.width, h = this.canvas.height;
    prepareCamera(cam, w, h);
    const s = this.graph.scene;
    const rendered = this.shading === "rendered";
    this.helpers.visible = !rendered && this.view === "editor";
    this.grid.visible = this.gridOn && !rendered;
    this.headlight.visible = !rendered;
    if (!rendered && !this.fill.parent) s.add(this.fill);
    if (rendered && this.fill.parent) this.fill.removeFromParent();
    s.overrideMaterial = this.shading === "solid" ? this.solidMat : this.shading === "wireframe" ? this.wireMat : null;
    if (scene && rendered) applyRenderSettings(this.renderer, scene, this.time);
    else { this.renderer.toneMapping = THREE.NeutralToneMapping; this.renderer.toneMappingExposure = 1; this.renderer.shadowMap.enabled = false; }
    if (scene) applyHdri(s, scene, this.hdri);
    const bg = s.background;
    if (!rendered) s.background = new THREE.Color(this.viewOpts.background);
    if (rendered && this.renderer.shadowMap.enabled) fitShadowsToView(s, cam);
    if (rendered && scene && needsPost(scene, cam)) {
      this.post ??= new PostChain(this.renderer);
      this.post.run(s, cam, scene, this.time, w, h);
    } else this.renderer.render(s, cam);
    s.background = bg;
  }
}

/** Bones that move some vertex of a skinned mesh under `root` (skin weight above 1%). Empty when nothing is skinned. */
function deformingBones(root: THREE.Object3D): Set<THREE.Object3D> {
  const out = new Set<THREE.Object3D>();
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh || !m.skeleton) return;
    const si = m.geometry.getAttribute("skinIndex"), sw = m.geometry.getAttribute("skinWeight"); if (!si || !sw) return;
    const used = new Uint8Array(m.skeleton.bones.length);
    for (let v = 0; v < si.count; v++) for (let k = 0; k < si.itemSize; k++) if (sw.getComponent(v, k) > 0.01) used[si.getComponent(v, k)] = 1;
    m.skeleton.bones.forEach((b, i) => { if (used[i]) out.add(b); });
  });
  // Rigid rigs (meshes parented to bones, no skinning): bones carrying a mesh, and their parents.
  if (!out.size) root.traverse((o) => { if ((o as THREE.Mesh).isMesh && (o.parent as THREE.Bone | null)?.isBone) out.add(o.parent!); });
  return out;
}
