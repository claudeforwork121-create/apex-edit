/**
 * Three.js view for assemblies: each instance is a group placed by the solved pose, holding its
 * Part Studio's meshes and B-rep edges. Picks faces and edges per instance (in part space, for
 * mate connectors), draws connector triads, and gives view-plane points for dragging parts
 * (floating ones rigidly, mated ones through their mates).
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { composePose, connectorPose, type CadBuildResult, type CadMeshBody, type Id, type MateConnector, type RigidPose, type Vec3 } from "@apex/contract";
import { COLORS } from "./cad-view";

export interface AsmItem {
  id: Id;
  build: CadBuildResult | null;
  pose: RigidPose;
  color: string;
  hidden?: boolean;
  /** Fixed, or mated to something fixed: dims slightly so floating parts stand out. */
  grounded: boolean;
}

export type AsmPick = { instance: Id; kind: "face" | "edge"; body: CadMeshBody; index: number; /** Hit point in part space. */ local: Vec3 };

interface Live { group: THREE.Group; meshes: THREE.Mesh[]; edges: THREE.LineSegments[]; build: CadBuildResult | null; color: string; data: AsmItem }

const geoCache = new WeakMap<CadMeshBody, { mesh: THREE.BufferGeometry; edges: THREE.BufferGeometry }>();
function geometries(b: CadMeshBody) {
  let g = geoCache.get(b);
  if (!g) {
    const mesh = new THREE.BufferGeometry();
    mesh.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
    mesh.setAttribute("normal", new THREE.BufferAttribute(b.normals, 3));
    mesh.setIndex(new THREE.BufferAttribute(b.indices, 1));
    mesh.computeBoundingSphere(); mesh.computeBoundingBox();
    const edges = new THREE.BufferGeometry(); edges.setAttribute("position", new THREE.BufferAttribute(b.edgeLines, 3));
    g = { mesh, edges }; geoCache.set(b, g);
  }
  return g;
}

export class AsmView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  readonly controls: OrbitControls;
  private root = new THREE.Group();
  private overlay = new THREE.Group();
  private triads = new THREE.Group();
  private live = new Map<Id, Live>();
  private raf = 0;
  private dirty = true;
  onChange: (() => void) | null = null;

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
    this.scene.add(this.root, this.overlay, this.triads, this.axes());
    const ro = new ResizeObserver(() => this.resize()); ro.observe(host); this.resize();
    const loop = () => { this.raf = requestAnimationFrame(loop); if (this.dirty) { this.dirty = false; this.renderer.render(this.scene, this.camera); } };
    loop();
  }

  dispose(): void { cancelAnimationFrame(this.raf); this.controls.dispose(); this.renderer.dispose(); this.renderer.domElement.remove(); }

  resize(): void {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`; this.renderer.domElement.style.height = `${h}px`;
    const a = w / h, s = 100;
    this.camera.left = -s * a; this.camera.right = s * a; this.camera.top = s; this.camera.bottom = -s;
    this.camera.updateProjectionMatrix(); this.dirty = true; this.onChange?.();
  }
  mmPerPx(): number { return (this.camera.top - this.camera.bottom) / this.camera.zoom / Math.max(1, this.host.clientHeight); }

  private axes(): THREE.Object3D {
    const g = new THREE.Group();
    const mk = (d: Vec3, c: number) => new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(...d).multiplyScalar(12)]), new THREE.LineBasicMaterial({ color: c, depthTest: false }));
    g.add(mk([1, 0, 0], 0xff5a5a), mk([0, 1, 0], 0x48c774), mk([0, 0, 1], 0x4c8dff)); g.renderOrder = 5; return g;
  }

  /** Instances to show (added, rebuilt or moved as needed). */
  setItems(items: AsmItem[], selected: Set<Id>): void {
    const keep = new Set(items.map((i) => i.id));
    for (const [id, l] of this.live) if (!keep.has(id)) { this.drop(l); this.live.delete(id); }
    for (const it of items) {
      let l = this.live.get(it.id);
      if (!l || l.build !== it.build || l.color !== it.color) {
        if (l) this.drop(l);
        const group = new THREE.Group(); group.userData.instance = it.id;
        const meshes: THREE.Mesh[] = [], edges: THREE.LineSegments[] = [];
        for (const b of it.build?.bodies ?? []) {
          const g = geometries(b);
          const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(it.color), metalness: 0.15, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide });
          const m = new THREE.Mesh(g.mesh, mat); m.userData.body = b; meshes.push(m); group.add(m);
          const e = new THREE.LineSegments(g.edges, new THREE.LineBasicMaterial({ color: COLORS.edge })); edges.push(e); group.add(e);
        }
        l = { group, meshes, edges, build: it.build, color: it.color, data: it };
        this.live.set(it.id, l); this.root.add(group);
      }
      l.data = it;
      l.group.position.set(...it.pose.p); l.group.quaternion.set(...it.pose.q);
      l.group.visible = !it.hidden;
      const sel = selected.has(it.id);
      for (const m of l.meshes) { const mat = m.material as THREE.MeshStandardMaterial; mat.emissive.setHex(sel ? 0x1d3a6e : 0x000000); }
      for (const e of l.edges) (e.material as THREE.LineBasicMaterial).color.setHex(sel ? COLORS.sel : COLORS.edge);
    }
    this.root.updateMatrixWorld(true);
    this.dirty = true;
  }

  /** Remove an instance's group; materials are its own, geometries are shared per body. */
  private drop(l: Live): void {
    l.group.removeFromParent();
    for (const m of l.meshes) (m.material as THREE.Material).dispose();
    for (const e of l.edges) (e.material as THREE.Material).dispose();
  }

  fit(): void {
    const box = new THREE.Box3();
    for (const l of this.live.values()) if (l.group.visible) for (const m of l.meshes) box.expandByObject(m);
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(60, 60, 60));
    const c = box.getCenter(new THREE.Vector3()); const size = box.getSize(new THREE.Vector3()).length() || 60;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(c); this.camera.position.copy(c).addScaledVector(dir, size * 4);
    this.camera.zoom = (this.camera.top - this.camera.bottom) / (size * 1.25); this.camera.updateProjectionMatrix();
    this.controls.update(); this.dirty = true; this.onChange?.();
  }

  setView(dir: "top" | "front" | "right" | "iso"): void {
    const t = this.controls.target.clone(); let v: THREE.Vector3; let up = new THREE.Vector3(0, 0, 1);
    if (dir === "top") { v = new THREE.Vector3(0, 0, 1); up = new THREE.Vector3(0, 1, 0); }
    else if (dir === "front") v = new THREE.Vector3(0, -1, 0);
    else if (dir === "right") v = new THREE.Vector3(1, 0, 0);
    else v = new THREE.Vector3(1, -1.2, 0.9).normalize();
    this.camera.position.copy(t).addScaledVector(v, 1000); this.camera.up.copy(up); this.camera.lookAt(t);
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
  private camDist(p: THREE.Vector3): number { return p.clone().sub(this.camera.position).dot(this.camera.getWorldDirection(new THREE.Vector3())); }

  private rayFace(cx: number, cy: number): (AsmPick & { world: THREE.Vector3 }) | null {
    const ray = new THREE.Raycaster(); ray.setFromCamera(this.ndc(cx, cy), this.camera);
    const meshes = [...this.live.values()].filter((l) => l.group.visible).flatMap((l) => l.meshes);
    const hit = ray.intersectObjects(meshes)[0];
    if (!hit || hit.faceIndex == null) return null;
    const body = hit.object.userData.body as CadMeshBody; const inst = hit.object.parent!.userData.instance as Id;
    const tri = hit.faceIndex * 3; const f = body.faces.find((g) => tri >= g.start && tri < g.start + g.count); if (!f) return null;
    const local = hit.object.worldToLocal(hit.point.clone());
    return { instance: inst, kind: "face", body, index: f.index, local: [local.x, local.y, local.z], world: hit.point.clone() };
  }

  /** Instance under the cursor. */
  pickInstance(cx: number, cy: number): Id | null { return this.rayFace(cx, cy)?.instance ?? null; }

  /** Point under the cursor on an instance: part space (for dragging it through its mates) and world. */
  pickPoint(cx: number, cy: number): { instance: Id; local: Vec3; world: Vec3 } | null {
    const f = this.rayFace(cx, cy); return f ? { instance: f.instance, local: f.local, world: [f.world.x, f.world.y, f.world.z] } : null;
  }

  /** Edge within 6 px (unless hidden behind a nearer face) wins over the face under the cursor. */
  pick(cx: number, cy: number): AsmPick | null {
    let best: { d: number; pick: AsmPick; seg: THREE.Vector3 } | null = null;
    for (const l of this.live.values()) {
      if (!l.group.visible) continue;
      const mw = l.group.matrixWorld;
      for (const b of l.build?.bodies ?? []) for (const e of b.edges) {
        for (let i = e.start; i < e.start + e.count; i += 2) {
          const A = new THREE.Vector3(b.edgeLines[i * 3]!, b.edgeLines[i * 3 + 1]!, b.edgeLines[i * 3 + 2]!).applyMatrix4(mw);
          const B = new THREE.Vector3(b.edgeLines[i * 3 + 3]!, b.edgeLines[i * 3 + 4]!, b.edgeLines[i * 3 + 5]!).applyMatrix4(mw);
          const d = segDist(cx, cy, this.toScreen([A.x, A.y, A.z]), this.toScreen([B.x, B.y, B.z]));
          if (d < 6 && (!best || d < best.d)) best = { d, pick: { instance: l.data.id, kind: "edge", body: b, index: e.index, local: e.mid }, seg: A.clone().add(B).multiplyScalar(0.5) };
        }
      }
    }
    const face = this.rayFace(cx, cy);
    if (best && (!face || this.camDist(best.seg) <= this.camDist(face.world) + Math.max(0.05, this.mmPerPx() * 4))) return best.pick;
    return face ? { instance: face.instance, kind: face.kind, body: face.body, index: face.index, local: face.local } : null;
  }

  /** Highlight a face or edge of an instance (hover / picked). */
  setHighlights(list: { pick: AsmPick; color: number }[]): void {
    this.overlay.clear();
    for (const { pick: m, color } of list) {
      const l = this.live.get(m.instance); if (!l) continue;
      const b = m.body; let obj: THREE.Object3D | null = null;
      if (m.kind === "edge") {
        const e = b.edges.find((x) => x.index === m.index); if (!e) continue;
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(b.edgeLines.slice(e.start * 3, (e.start + e.count) * 3), 3));
        obj = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false })); obj.renderOrder = 10;
      } else {
        const f = b.faces.find((x) => x.index === m.index); if (!f) continue;
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
        g.setIndex(new THREE.BufferAttribute(b.indices.slice(f.start, f.start + f.count), 1));
        obj = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, side: THREE.DoubleSide }));
      }
      obj.matrixAutoUpdate = false; obj.matrix.copy(l.group.matrixWorld); this.overlay.add(obj);
    }
    this.dirty = true;
  }

  /** Connector triads (X red, Y green, Z blue), each on its instance at the current pose. */
  setTriads(list: { pose: RigidPose; connector: MateConnector; strong?: boolean }[]): void {
    this.triads.clear();
    const size = this.mmPerPx() * 28;
    for (const t of list) {
      const w = composePose(t.pose, connectorPose(t.connector));
      const g = new THREE.Group(); g.position.set(...w.p); g.quaternion.set(...w.q);
      const axis = (d: Vec3, c: number, s: number) => {
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(...d).multiplyScalar(s)]), new THREE.LineBasicMaterial({ color: c, depthTest: false }));
        line.renderOrder = 30; return line;
      };
      g.add(axis([1, 0, 0], 0xff5a5a, size * 0.7), axis([0, 1, 0], 0x48c774, size * 0.7), axis([0, 0, 1], 0x4c8dff, size));
      const dot = new THREE.Mesh(new THREE.SphereGeometry(size * (t.strong ? 0.12 : 0.08), 12, 8), new THREE.MeshBasicMaterial({ color: t.strong ? 0xffffff : 0xb8c0cc, depthTest: false }));
      dot.renderOrder = 31; g.add(dot);
      this.triads.add(g);
    }
    this.dirty = true;
  }

  /** Point under the cursor on the plane through `at` facing the camera (for dragging). */
  viewPlaneHit(cx: number, cy: number, at: Vec3): Vec3 | null {
    const ray = new THREE.Raycaster(); ray.setFromCamera(this.ndc(cx, cy), this.camera);
    const n = this.camera.getWorldDirection(new THREE.Vector3());
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...at));
    const hit = ray.ray.intersectPlane(pl, new THREE.Vector3()); return hit ? [hit.x, hit.y, hit.z] : null;
  }
}

function segDist(px: number, py: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1]; const l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l)) : 0;
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}
