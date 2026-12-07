/**
 * Three.js view for the Part Studio: Z-up orthographic camera, shaded bodies with B-rep edges,
 * the default planes, face/edge picking, selection highlights and the sketch overlay.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { CadBuildResult, CadMeshBody, CadPlane, SketchCurve, Vec3 } from "@apex/contract";
import type { ModelPick } from "./cad-state";
import { planeToWorld, resolvePlane, worldToPlane, yDir } from "./cad-model";
import type { SketchGeom } from "./cad-model";

export const COLORS = {
  body: 0x9aa4ae, edge: 0x15181c, sel: 0x4c8dff, hover: 0x9cc7ff,
  defined: 0xf2f2f2, free: 0x6fb6ff, construction: 0x8a8f98, conflict: 0xff5a5a, preview: 0xffc04d,
  planeTop: 0x4c8dff, planeFront: 0x48c774, planeRight: 0xff8c42,
};

export interface SketchStyle {
  free: Set<string>;
  conflicts: Set<string>;
  selected: Set<string>;
  hover: string | null;
}

export type ScreenPick =
  | { kind: "point"; id: string }
  | { kind: "curve"; id: string }
  | null;

export class CadView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  readonly controls: OrbitControls;
  private bodies = new THREE.Group();
  private planes = new THREE.Group();
  private overlay = new THREE.Group();
  private sketchGroup = new THREE.Group();
  private previewGroup = new THREE.Group();
  private bodyData: CadMeshBody[] = [];
  private meshes: THREE.Mesh[] = [];
  private raf = 0;
  private dirty = true;
  onChange: (() => void) | null = null;
  /** Sketch geometry as drawn (for screen picking). */
  private sk: { plane: CadPlane; geom: SketchGeom } | null = null;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x16181b);
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = "block";
    this.camera = new THREE.OrthographicCamera(-100, 100, 100, -100, -100000, 100000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(200, -260, 180);
    this.camera.zoom = 1.6;
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.mouseButtons = { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.zoomToCursor = true;
    this.controls.addEventListener("change", () => { this.dirty = true; this.onChange?.(); });
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404858, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(1, -1.5, 2); this.camera.add(key); this.scene.add(this.camera);
    this.scene.add(this.planes, this.bodies, this.overlay, this.sketchGroup, this.previewGroup);
    this.buildPlanes(60);
    this.scene.add(this.axes());
    const ro = new ResizeObserver(() => this.resize()); ro.observe(host); this.resize();
    const loop = () => { this.raf = requestAnimationFrame(loop); if (this.dirty) { this.dirty = false; this.renderer.render(this.scene, this.camera); } };
    loop();
  }

  dispose(): void { cancelAnimationFrame(this.raf); this.controls.dispose(); this.renderer.dispose(); this.renderer.domElement.remove(); }
  invalidate(): void { this.dirty = true; }

  resize(): void {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`; this.renderer.domElement.style.height = `${h}px`;
    const a = w / h, s = 100;
    this.camera.left = -s * a; this.camera.right = s * a; this.camera.top = s; this.camera.bottom = -s;
    this.camera.updateProjectionMatrix(); this.dirty = true; this.onChange?.();
  }

  /** Millimetres per screen pixel at the current zoom. */
  mmPerPx(): number { return (this.camera.top - this.camera.bottom) / this.camera.zoom / Math.max(1, this.host.clientHeight); }

  private axes(): THREE.Object3D {
    const g = new THREE.Group();
    const mk = (d: Vec3, c: number) => { const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(...d).multiplyScalar(12)]); return new THREE.Line(geo, new THREE.LineBasicMaterial({ color: c, depthTest: false })); };
    g.add(mk([1, 0, 0], 0xff5a5a), mk([0, 1, 0], 0x48c774), mk([0, 0, 1], 0x4c8dff)); g.renderOrder = 5; return g;
  }

  private buildPlanes(size: number): void {
    this.planes.clear();
    const defs: [ "Top" | "Front" | "Right", number][] = [["Top", COLORS.planeTop], ["Front", COLORS.planeFront], ["Right", COLORS.planeRight]];
    for (const [name, color] of defs) {
      const p = resolvePlane({ kind: "std", name }); const s = size / 2;
      const corners = [[-s, -s], [s, -s], [s, s], [-s, s]].map(([x, y]) => new THREE.Vector3(...planeToWorld(p, x!, y!)));
      const fill = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([corners[0]!, corners[1]!, corners[2]!, corners[0]!, corners[2]!, corners[3]!]),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false }));
      fill.userData.plane = name;
      const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(corners), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55 }));
      edge.userData.plane = name;
      this.planes.add(fill, edge);
    }
  }
  setPlanesVisible(v: boolean): void { this.planes.visible = v; this.dirty = true; }

  setBuild(build: CadBuildResult | null, color = "#9aa4ae", ghost = false): void {
    this.bodies.clear(); this.meshes = []; this.bodyData = build?.bodies ?? [];
    for (const b of this.bodyData) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(b.normals, 3));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), metalness: 0.15, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, transparent: ghost, opacity: ghost ? 0.35 : 1, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, mat); mesh.userData.body = b.id; this.meshes.push(mesh); this.bodies.add(mesh);
      const eg = new THREE.BufferGeometry(); eg.setAttribute("position", new THREE.BufferAttribute(b.edgeLines, 3));
      const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: COLORS.edge, transparent: ghost, opacity: ghost ? 0.5 : 1 }));
      this.bodies.add(lines);
    }
    this.dirty = true;
  }

  /** Frame everything (bodies, or the planes when empty). */
  fit(): void {
    const box = new THREE.Box3();
    if (this.meshes.length) for (const m of this.meshes) box.expandByObject(m);
    if (this.sk) for (const p of this.sk.geom.points) box.expandByPoint(new THREE.Vector3(...planeToWorld(this.sk.plane, p.x, p.y)));
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(60, 60, 60));
    const c = box.getCenter(new THREE.Vector3()); const size = box.getSize(new THREE.Vector3()).length() || 60;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(c); this.camera.position.copy(c).addScaledVector(dir, size * 4);
    this.camera.zoom = (this.camera.top - this.camera.bottom) / (size * 1.25); this.camera.updateProjectionMatrix();
    this.controls.update(); this.dirty = true; this.onChange?.();
  }

  setView(dir: "top" | "front" | "right" | "iso", plane?: CadPlane): void {
    const t = this.controls.target.clone(); const d = 1000;
    let v: THREE.Vector3; let up = new THREE.Vector3(0, 0, 1);
    if (plane) { v = new THREE.Vector3(...plane.normal); up = new THREE.Vector3(...yDir(plane)); }
    else if (dir === "top") { v = new THREE.Vector3(0, 0, 1); up = new THREE.Vector3(0, 1, 0); }
    else if (dir === "front") v = new THREE.Vector3(0, -1, 0);
    else if (dir === "right") v = new THREE.Vector3(1, 0, 0);
    else v = new THREE.Vector3(1, -1.2, 0.9).normalize();
    this.camera.position.copy(t).addScaledVector(v, d); this.camera.up.copy(up); this.camera.lookAt(t);
    this.controls.update(); this.camera.up.set(0, 0, 1); this.dirty = true; this.onChange?.();
  }

  /* ---------------- picking ---------------- */

  private ndc(cx: number, cy: number): THREE.Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
  }
  toScreen(w: Vec3): [number, number] {
    const v = new THREE.Vector3(...w).project(this.camera); const r = this.renderer.domElement.getBoundingClientRect();
    return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height];
  }
  /** Screen position relative to the canvas. */
  toLocal(w: Vec3): [number, number] {
    const v = new THREE.Vector3(...w).project(this.camera);
    return [(v.x + 1) / 2 * this.host.clientWidth, (1 - v.y) / 2 * this.host.clientHeight];
  }

  /** Point on a plane under the cursor, in that plane's 2D coordinates. */
  planeHit(cx: number, cy: number, plane: CadPlane): [number, number] | null {
    const ray = new THREE.Raycaster(); ray.setFromCamera(this.ndc(cx, cy), this.camera);
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...plane.normal), new THREE.Vector3(...plane.origin));
    const hit = ray.ray.intersectPlane(pl, new THREE.Vector3()); if (!hit) return null;
    return worldToPlane(plane, [hit.x, hit.y, hit.z]);
  }

  /** Edge within a few pixels wins over the face under the cursor; planes when nothing else. */
  pickModel(cx: number, cy: number, want: "any" | "edge" | "face" = "any"): ModelPick | { kind: "plane"; name: "Top" | "Front" | "Right" } | null {
    if (want !== "face") {
      let best: { d: number; pick: ModelPick; seg: THREE.Vector3 } | null = null;
      for (const b of this.bodyData) {
        for (const e of b.edges) {
          for (let i = e.start; i < e.start + e.count; i += 2) {
            const a = this.toScreen([b.edgeLines[i * 3]!, b.edgeLines[i * 3 + 1]!, b.edgeLines[i * 3 + 2]!]);
            const c = this.toScreen([b.edgeLines[i * 3 + 3]!, b.edgeLines[i * 3 + 4]!, b.edgeLines[i * 3 + 5]!]);
            const d = segDist(cx, cy, a, c);
            if (d < 6 && (!best || d < best.d)) {
              const seg = new THREE.Vector3((b.edgeLines[i * 3]! + b.edgeLines[i * 3 + 3]!) / 2, (b.edgeLines[i * 3 + 1]! + b.edgeLines[i * 3 + 4]!) / 2, (b.edgeLines[i * 3 + 2]! + b.edgeLines[i * 3 + 5]!) / 2);
              best = { d, pick: { kind: "edge", body: b.id, index: e.index, p: e.mid }, seg };
            }
          }
        }
      }
      // Occlusion: ignore edges behind a face nearer than them.
      if (best) {
        const faceHit = this.rayFace(cx, cy);
        const tol = Math.max(0.05, this.mmPerPx() * 4);
        if (!faceHit || this.camDist(best.seg) <= this.camDist(new THREE.Vector3(...faceHit.pick.p)) + tol || want === "edge") return best.pick;
      }
      if (want === "edge") return null;
    }
    const f = this.rayFace(cx, cy);
    if (f) return f.pick;
    if (want === "any" && this.planes.visible) {
      const ray = new THREE.Raycaster(); ray.setFromCamera(this.ndc(cx, cy), this.camera);
      const hit = ray.intersectObjects(this.planes.children.filter((o) => o instanceof THREE.Mesh))[0];
      if (hit) return { kind: "plane", name: hit.object.userData.plane };
    }
    return null;
  }
  private camDist(p: THREE.Vector3): number { return p.clone().sub(this.camera.position).dot(this.camera.getWorldDirection(new THREE.Vector3())); }

  private rayFace(cx: number, cy: number): { distance: number; pick: ModelPick } | null {
    const ray = new THREE.Raycaster(); ray.setFromCamera(this.ndc(cx, cy), this.camera);
    const hit = ray.intersectObjects(this.meshes)[0];
    if (!hit || hit.faceIndex == null) return null;
    const b = this.bodyData.find((x) => x.id === hit.object.userData.body); if (!b) return null;
    const tri = hit.faceIndex * 3;
    const f = b.faces.find((g) => tri >= g.start && tri < g.start + g.count); if (!f) return null;
    return { distance: hit.distance, pick: { kind: "face", body: b.id, index: f.index, p: [hit.point.x, hit.point.y, hit.point.z], n: f.normal, ...(f.plane ? { plane: f.plane } : {}) } };
  }

  setSelection(sel: ModelPick[], hover: ModelPick | null): void {
    this.overlay.clear();
    const draw = (m: ModelPick, color: number) => {
      const b = this.bodyData.find((x) => x.id === m.body); if (!b) return;
      if (m.kind === "edge") {
        const e = b.edges.find((x) => x.index === m.index); if (!e) return;
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(b.edgeLines.slice(e.start * 3, (e.start + e.count) * 3), 3));
        const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false, linewidth: 2 })); l.renderOrder = 10; this.overlay.add(l);
      } else {
        const f = b.faces.find((x) => x.index === m.index); if (!f) return;
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
        g.setIndex(new THREE.BufferAttribute(b.indices.slice(f.start, f.start + f.count), 1));
        const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, depthTest: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, side: THREE.DoubleSide }));
        this.overlay.add(mesh);
      }
    };
    if (hover) draw(hover, COLORS.hover);
    for (const m of sel) draw(m, COLORS.sel);
    this.dirty = true;
  }

  /* ---------------- sketch overlay ---------------- */

  setSketch(plane: CadPlane | null, geom: SketchGeom | null, style?: SketchStyle): void {
    this.sketchGroup.clear();
    this.sk = plane && geom ? { plane, geom } : null;
    if (!plane || !geom || !style) { this.dirty = true; return; }
    const P = new Map(geom.points.map((p) => [p.id, p]));
    const colorOf = (id: string, construction?: boolean) =>
      style.selected.has(id) ? COLORS.sel : style.hover === id ? COLORS.hover : style.conflicts.has(id) ? COLORS.conflict : construction ? COLORS.construction : style.free.has(id) ? COLORS.free : COLORS.defined;
    for (const c of geom.curves) {
      const pts = curvePolyline(c, P).map(([x, y]) => new THREE.Vector3(...planeToWorld(plane, x, y)));
      if (pts.length < 2) continue;
      const g = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = c.construction
        ? new THREE.LineDashedMaterial({ color: colorOf(c.id, true), dashSize: 2 * this.mmPerPx() * 3, gapSize: 2 * this.mmPerPx() * 2, depthTest: false })
        : new THREE.LineBasicMaterial({ color: colorOf(c.id), depthTest: false });
      const line = new THREE.Line(g, mat); if (c.construction) line.computeLineDistances();
      line.renderOrder = 20; this.sketchGroup.add(line);
    }
    const r = this.mmPerPx() * 3.5;
    for (const p of geom.points) {
      const isOrigin = p.id.endsWith(":origin");
      const m = new THREE.Mesh(new THREE.CircleGeometry(isOrigin ? r * 1.2 : r, 12), new THREE.MeshBasicMaterial({ color: isOrigin ? 0xffffff : colorOf(p.id, p.construction), depthTest: false }));
      m.position.set(...planeToWorld(plane, p.x, p.y));
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...plane.normal));
      m.renderOrder = 21; this.sketchGroup.add(m);
    }
    this.dirty = true;
  }

  /** Rubber-band preview while a tool is in progress (sketch coordinates). */
  setPreview(plane: CadPlane | null, polylines: [number, number][][]): void {
    this.previewGroup.clear();
    if (plane) for (const pl of polylines) {
      if (pl.length < 2) continue;
      const g = new THREE.BufferGeometry().setFromPoints(pl.map(([x, y]) => new THREE.Vector3(...planeToWorld(plane, x, y))));
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: COLORS.preview, depthTest: false })); l.renderOrder = 22; this.previewGroup.add(l);
    }
    this.dirty = true;
  }

  /** Sketch entity under the cursor: points within 8 px win over curves within 6 px. */
  pickSketch(cx: number, cy: number, exclude?: Set<string>): ScreenPick {
    if (!this.sk) return null;
    const { plane, geom } = this.sk;
    const P = new Map(geom.points.map((p) => [p.id, p]));
    let best: { d: number; pick: ScreenPick } | null = null;
    for (const p of geom.points) {
      if (exclude?.has(p.id)) continue;
      const s = this.toScreen(planeToWorld(plane, p.x, p.y)); const d = Math.hypot(s[0] - cx, s[1] - cy);
      if (d < 8 && (!best || d < best.d)) best = { d, pick: { kind: "point", id: p.id } };
    }
    if (best) return best.pick;
    for (const c of geom.curves) {
      if (exclude?.has(c.id)) continue;
      const pts = curvePolyline(c, P).map(([x, y]) => this.toScreen(planeToWorld(plane, x, y)));
      for (let i = 0; i + 1 < pts.length; i++) {
        const d = segDist(cx, cy, pts[i]!, pts[i + 1]!);
        if (d < 6 && (!best || d < best.d)) best = { d, pick: { kind: "curve", id: c.id } };
      }
    }
    return best?.pick ?? null;
  }
}

function segDist(px: number, py: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1]; const l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l)) : 0;
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

export function curvePolyline(c: SketchCurve, P: Map<string, { x: number; y: number }>): [number, number][] {
  if (c.type === "line") { const a = P.get(c.a), b = P.get(c.b); return a && b ? [[a.x, a.y], [b.x, b.y]] : []; }
  if (c.type === "circle") {
    const o = P.get(c.c); if (!o) return []; const out: [number, number][] = [];
    for (let i = 0; i <= 96; i++) { const t = (i / 96) * Math.PI * 2; out.push([o.x + c.r * Math.cos(t), o.y + c.r * Math.sin(t)]); }
    return out;
  }
  const o = P.get(c.c), a = P.get(c.a), b = P.get(c.b); if (!o || !a || !b) return [];
  const r = Math.hypot(a.x - o.x, a.y - o.y); const a0 = Math.atan2(a.y - o.y, a.x - o.x); let sw = Math.atan2(b.y - o.y, b.x - o.x) - a0;
  while (sw <= 1e-9) sw += Math.PI * 2;
  const n = Math.max(8, Math.ceil(sw / (Math.PI / 48))); const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) { const t = a0 + (sw * i) / n; out.push([o.x + r * Math.cos(t), o.y + r * Math.sin(t)]); }
  return out;
}
