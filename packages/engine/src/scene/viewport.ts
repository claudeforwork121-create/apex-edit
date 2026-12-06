/** Interactive 3D viewport: orbit camera, gizmos, picking, shading modes, grid. */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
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
    this.orbit.addEventListener("change", () => this.requestRender());
    this.gizmo = new TransformControls(this.editorCam, canvas);
    this.gizmo.addEventListener("dragging-changed", (e) => {
      const on = Boolean((e as unknown as { value: boolean }).value);
      this.orbit.enabled = !on;
      if (this.dragging && !on) this.emitTransform(true);
      this.dragging = on;
    });
    this.gizmo.addEventListener("objectChange", () => { this.emitTransform(false); this.requestRender(); });
    this.gizmo.addEventListener("change", () => this.requestRender());
    this.grid = new THREE.GridHelper(20, 20, 0x6a6a6a, 0x3a3a3a);
    this.grid.userData.apexHelper = true;
    const s = this.graph.scene;
    s.add(this.grid, this.helpers, this.gizmo.getHelper(), this.selectBox);
    this.editorCam.add(this.headlight);
    this.headlight.position.set(0.5, 1, 0.3);
    s.add(this.editorCam);
    this.selectBox.visible = false;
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

  frameObjects(ids: Id[]): void {
    const box = new THREE.Box3();
    for (const id of ids.length ? ids : this.selection) { const n = this.graph.objectNode(id); if (n) box.expandByObject(n); }
    if (box.isEmpty()) { this.frameAll(); return; }
    this.fitEditor(box);
  }

  setSelection(ids: Id[]): void {
    this.selection = [...ids];
    const node = ids.length === 1 ? this.graph.objectNode(ids[0]!) : null;
    if (node && this.gizmoMode !== "none") this.gizmo.attach(node); else this.gizmo.detach();
    this.updateSelectBox();
    this.requestRender();
  }

  private gizmoMode: GizmoMode = "translate";
  setGizmo(mode: GizmoMode, space: "local" | "world"): void {
    this.gizmoMode = mode;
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

  private emitTransform(final: boolean): void {
    const node = this.gizmo.object;
    if (!node) return;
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
    this.grid.scale.setScalar(Math.max(0.05, Math.pow(10, Math.round(Math.log10(Math.max(1e-3, size / 4))))));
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
    if (!rendered) s.background = new THREE.Color(0x161616);
    if (rendered && scene && needsPost(scene, cam)) {
      this.post ??= new PostChain(this.renderer);
      this.post.run(s, cam, scene, this.time, w, h);
    } else this.renderer.render(s, cam);
    s.background = bg;
  }
}
