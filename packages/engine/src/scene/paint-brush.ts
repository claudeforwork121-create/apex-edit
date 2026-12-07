/**
 * Property brush: paint per-vertex values (soft-body stiffness, jiggle, memory) onto a model in
 * the viewport, shown as a heat map (blue = 0, red = 1, grey = not painted). Works on posed and
 * skinned meshes (vertices are taken as currently posed).
 */
import * as THREE from "three";
import { decodePaint, encodePaint, PAINT_UNSET } from "@apex/contract";
import { softMeshes } from "./physics/softbody";

export type BrushMode = "paint" | "smooth" | "fill" | "erase";
export interface BrushSettings { value: number; radius: number; strength: number; mode: BrushMode }

interface Layer { mesh: THREE.Mesh; values: Uint8Array; world: Float32Array; color: THREE.BufferAttribute; material: THREE.Material | THREE.Material[] }

const heat = (v: number, out: THREE.Color) => {
  if (v === PAINT_UNSET) return out.setRGB(0.42, 0.42, 0.45);
  const t = v / 254; // blue → cyan → green → yellow → red
  return out.setHSL((1 - t) * 0.66, 0.9, 0.5);
};

export class SoftPainter {
  private layers: Layer[] = [];
  private readonly heatMat: THREE.MeshBasicMaterial;
  readonly ring: THREE.Mesh;
  private dirty = false;
  private last = "";

  constructor(readonly objectId: string, readonly root: THREE.Object3D, readonly channel: string, maps: Record<string, string> | undefined) {
    this.heatMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
    this.ring.renderOrder = 1000; this.ring.visible = false; this.ring.userData.apexHelper = true;
    this.last = JSON.stringify(maps ?? {});
    root.updateWorldMatrix(true, true);
    softMeshes(root).forEach((mesh, i) => {
      const pos = mesh.geometry.getAttribute("position"); const n = pos.count;
      const values = maps?.[String(i)] ? decodePaint(maps[String(i)]!, n) : new Uint8Array(n).fill(PAINT_UNSET);
      const world = new Float32Array(n * 3); const tmp = new THREE.Vector3();
      for (let v = 0; v < n; v++) { mesh.getVertexPosition(v, tmp); tmp.applyMatrix4(mesh.matrixWorld); world.set([tmp.x, tmp.y, tmp.z], v * 3); }
      const prevColor = mesh.geometry.getAttribute("color");
      if (prevColor) mesh.userData.apexPrevColor = prevColor;
      const color = new THREE.BufferAttribute(new Float32Array(n * 3), 3); mesh.geometry.setAttribute("color", color);
      const layer: Layer = { mesh, values, world, color, material: mesh.material };
      mesh.material = this.heatMat; mesh.userData.apexPaintOverlay = true;
      this.layers.push(layer); this.recolor(layer);
    });
  }

  private recolor(l: Layer): void {
    const c = new THREE.Color();
    for (let v = 0; v < l.values.length; v++) { heat(l.values[v]!, c); l.color.setXYZ(v, c.r, c.g, c.b); }
    l.color.needsUpdate = true;
  }

  /** Whether the project's maps are what this brush holds (false after an undo, say). */
  matches(maps: Record<string, string> | undefined): boolean { return JSON.stringify(maps ?? {}) === this.last; }

  get meshes(): THREE.Mesh[] { return this.layers.map((l) => l.mesh); }

  /** Show the brush ring at a surface point. */
  hover(hit: THREE.Intersection | null, radius: number): void {
    if (!hit || !hit.face) { this.ring.visible = false; return; }
    const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    this.ring.position.copy(hit.point).addScaledVector(n, radius * 0.02); this.ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    this.ring.scale.setScalar(radius); this.ring.visible = true; this.ring.updateMatrixWorld(true);
  }

  /** One dab of the brush at a world point. */
  dab(p: THREE.Vector3, b: BrushSettings): void {
    const target = Math.round(THREE.MathUtils.clamp(b.value, 0, 1) * 254); const r2 = b.radius * b.radius;
    for (const l of this.layers) {
      const { values, world } = l; let touched = false;
      if (b.mode === "fill") { values.fill(target); this.recolor(l); this.dirty = true; continue; }
      // Local average for smoothing.
      let avg = 0, aw = 0;
      if (b.mode === "smooth") for (let v = 0; v < values.length; v++) {
        const d2 = (world[v * 3]! - p.x) ** 2 + (world[v * 3 + 1]! - p.y) ** 2 + (world[v * 3 + 2]! - p.z) ** 2;
        if (d2 < r2 && values[v] !== PAINT_UNSET) { avg += values[v]!; aw++; }
      }
      if (b.mode === "smooth" && !aw) continue;
      for (let v = 0; v < values.length; v++) {
        const d2 = (world[v * 3]! - p.x) ** 2 + (world[v * 3 + 1]! - p.y) ** 2 + (world[v * 3 + 2]! - p.z) ** 2;
        if (d2 >= r2) continue;
        const f = (1 - d2 / r2) ** 2 * THREE.MathUtils.clamp(b.strength, 0, 1);
        if (b.mode === "erase") { if (f > 0.25) values[v] = PAINT_UNSET; touched = true; continue; }
        const cur = values[v] === PAINT_UNSET ? (b.mode === "smooth" ? avg / aw : target) : values[v]!;
        const goal = b.mode === "smooth" ? avg / aw : target;
        values[v] = Math.round(cur + (goal - cur) * f); touched = true;
      }
      if (touched) { this.recolor(l); this.dirty = true; }
    }
  }

  /** The painted maps (only meshes with something painted), and whether anything changed. */
  take(): { maps: Record<string, string>; changed: boolean } {
    const maps: Record<string, string> = {};
    this.layers.forEach((l, i) => { if (l.values.some((v) => v !== PAINT_UNSET)) maps[String(i)] = encodePaint(l.values); });
    const changed = this.dirty; this.dirty = false; this.last = JSON.stringify(maps);
    return { maps, changed };
  }

  dispose(): void {
    for (const l of this.layers) {
      l.mesh.material = l.material; delete l.mesh.userData.apexPaintOverlay;
      const prev = l.mesh.userData.apexPrevColor as THREE.BufferAttribute | undefined;
      if (prev) { l.mesh.geometry.setAttribute("color", prev); delete l.mesh.userData.apexPrevColor; } else l.mesh.geometry.deleteAttribute("color");
    }
    this.layers = [];
    this.heatMat.dispose(); this.ring.geometry.dispose(); (this.ring.material as THREE.Material).dispose(); this.ring.removeFromParent();
  }
}
