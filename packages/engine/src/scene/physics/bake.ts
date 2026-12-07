/**
 * Physics bake cache: one simulation per scene, recomputed (debounced) when
 * physics-relevant data changes, and applied to scene graphs at any time.
 */
import * as THREE from "three";
import type { Flicks, Id, Scene3D } from "@apex/contract";
import { simulate, type PhysicsBake, type SimGraph } from "./simulate";
import { deformVertices, softMeshes } from "./softbody";
import { fleshOffsets, toBindSpace } from "./flesh";

export interface PhysicsApplier {
  /** Apply baked physics at t; returns true if anything moved. */
  apply(scene: Scene3D, t: Flicks, roots: (id: Id) => { node: THREE.Object3D; model: THREE.Object3D | null } | null): boolean;
}

interface Entry {
  sig: string;
  result: PhysicsBake | null;
  resultSig: string | null;
  running: { sig: string; cancelled: boolean } | null;
  waiters: (() => void)[];
  timer: ReturnType<typeof setTimeout> | null;
}

const sigCache = new WeakMap<Scene3D, string | null>();

/** Everything that changes the simulation (cameras, lights and looks don't). */
export function physicsSignature(scene: Scene3D): string | null {
  const hit = sigCache.get(scene);
  if (hit !== undefined) return hit;
  const models = scene.objects.filter((o) => o.kind === "model");
  const any = models.some((m) => (m.kind === "model" && (m.ragdoll?.enabled || m.rigidBody || m.softBody?.enabled || m.flesh?.enabled || m.springs?.some((c) => c.enabled))));
  const sig = any ? JSON.stringify({
    m: models.map((m) => m.kind === "model" ? [m.id, m.mediaId, m.transform, m.animation, m.poses, m.parentId, m.parentBone, m.ragdoll, m.rigidBody, m.isMap ?? false, m.isMap ? m.visible : null, m.collision ?? null, m.ragdoll || m.rigidBody || m.isMap ? null : m.visible, m.softBody ?? null, m.flesh ?? null, m.flesh?.enabled ? m.morphs ?? null : null, m.springs ?? null] : null),
    p: scene.physics ?? null, g: scene.environment.groundPlane.height, ge: scene.environment.groundPlane.enabled, u: scene.unitScale, d: scene.duration,
  }) : null;
  sigCache.set(scene, sig);
  return sig;
}

export interface BakeHost {
  /** A private scene graph for simulation, with every model loaded. */
  makeGraph(scene: Scene3D): Promise<SimGraph & { dispose(): void }>;
  onBaked(sceneId: Id): void;
  progress(sceneId: Id, label: string, p: number, state: "running" | "done" | "failed", error?: string): void;
  warn(message: string): void;
}

const yieldNow = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

export class PhysicsBakery implements PhysicsApplier {
  private readonly unculled = new WeakSet<THREE.Object3D>();
  private entries = new Map<Id, Entry>();
  private boneCache = new WeakMap<THREE.Object3D, Map<string, THREE.Object3D | null>>();
  private revs = new Map<Id, number>();

  /** Bumps every time a scene's bake finishes (for frame caches). */
  revision(sceneId: Id): number { return this.revs.get(sceneId) ?? 0; }

  constructor(private readonly host: BakeHost) {}

  /** Physics state for a scene: kicks off a bake when needed. */
  status(scene: Scene3D): "none" | "ready" | "baking" {
    const sig = physicsSignature(scene);
    if (!sig) return "none";
    const e = this.entry(scene.id);
    if (e.resultSig === sig) return "ready";
    if (e.sig !== sig) this.schedule(scene, e, sig);
    return "baking";
  }

  /** Resolves when the scene's current physics is baked. */
  whenReady(scene: Scene3D): Promise<void> {
    if (this.status(scene) !== "baking") return Promise.resolve();
    const e = this.entry(scene.id);
    return new Promise((r) => e.waiters.push(r));
  }

  private entry(id: Id): Entry {
    let e = this.entries.get(id);
    if (!e) { e = { sig: "", result: null, resultSig: null, running: null, waiters: [], timer: null }; this.entries.set(id, e); }
    return e;
  }

  private schedule(scene: Scene3D, e: Entry, sig: string): void {
    e.sig = sig;
    if (e.running) e.running.cancelled = true;
    if (e.timer) clearTimeout(e.timer);
    // Debounce: edits often arrive in bursts (dragging a keyframe).
    e.timer = setTimeout(() => { e.timer = null; void this.run(scene, e, sig); }, e.result ? 250 : 0);
  }

  private async run(scene: Scene3D, e: Entry, sig: string): Promise<void> {
    const job = { sig, cancelled: false };
    e.running = job;
    const label = `Simulating physics: ${scene.name}`;
    this.host.progress(scene.id, label, 0, "running");
    let graph: (SimGraph & { dispose(): void }) | null = null;
    try {
      graph = await this.host.makeGraph(scene);
      if (job.cancelled) return;
      const result = await simulate(scene, graph, {
        isCancelled: () => job.cancelled,
        onProgress: (p) => this.host.progress(scene.id, label, p, "running"),
        yieldNow,
      });
      if (job.cancelled) return;
      e.result = result;
      e.resultSig = sig;
      for (const w of result?.warnings ?? []) this.host.warn(w);
      this.host.progress(scene.id, label, 1, "done");
    } catch (err) {
      if (job.cancelled) return;
      e.resultSig = sig; // don't retry the same input forever
      e.result = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.host.progress(scene.id, label, 1, "failed", msg);
      this.host.warn(`Physics simulation failed for ${scene.name}: ${msg}`);
    } finally {
      graph?.dispose();
      if (e.running === job) e.running = null;
      if (!job.cancelled) {
        this.revs.set(scene.id, this.revision(scene.id) + 1);
        const ws = e.waiters.splice(0);
        for (const w of ws) w();
        this.host.onBaked(scene.id);
      }
    }
  }

  private bone(root: THREE.Object3D, name: string): THREE.Object3D | null {
    let m = this.boneCache.get(root);
    if (!m) { m = new Map(); this.boneCache.set(root, m); }
    let b = m.get(name);
    if (b === undefined) { b = root.getObjectByName(name) ?? null; m.set(name, b); }
    return b;
  }

  apply(scene: Scene3D, t: Flicks, roots: (id: Id) => { node: THREE.Object3D; model: THREE.Object3D | null } | null): boolean {
    // Models that stopped being soft go back to their own shape.
    for (const [id, model] of this.softModels) {
      const o = scene.objects.find((x) => x.id === id);
      if (!o || o.kind !== "model" || !o.softBody?.enabled || roots(id)?.model !== model) { this.restoreSoft(model); this.softModels.delete(id); }
    }
    for (const [id, model] of this.fleshModels) {
      const o = scene.objects.find((x) => x.id === id);
      if (!o || o.kind !== "model" || !o.flesh?.enabled || roots(id)?.model !== model) { this.restoreFlesh(model); this.fleshModels.delete(id); }
    }
    if (!physicsSignature(scene)) return false;
    this.status(scene);
    const r = this.entry(scene.id).result; // latest bake (may be one edit behind while re-baking)
    if (!r) return false;
    const f = (t - r.t0) / (705_600_000 / r.rate);
    if (f < 0) return false;
    const i0 = Math.min(r.count - 1, Math.floor(f));
    const i1 = Math.min(r.count - 1, i0 + 1);
    const a = Math.min(1, Math.max(0, f - i0));
    let moved = false;
    const p0 = new THREE.Vector3(), p1 = new THREE.Vector3(), q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion();
    const read = (d: Float32Array, o0: number, o1: number) => {
      p0.set(d[o0]!, d[o0 + 1]!, d[o0 + 2]!); p1.set(d[o1]!, d[o1 + 1]!, d[o1 + 2]!);
      q0.set(d[o0 + 3]!, d[o0 + 4]!, d[o0 + 5]!, d[o0 + 6]!); q1.set(d[o1 + 3]!, d[o1 + 4]!, d[o1 + 5]!, d[o1 + 6]!);
      return { p: p0.clone().lerp(p1, a), q: q0.clone().slerp(q1, a) };
    };
    const pq = new THREE.Quaternion(), ps = new THREE.Vector3(), pp = new THREE.Vector3();
    for (const [id, tr] of r.ragdolls) {
      if (t < tr.start) continue;
      const rt = roots(id);
      if (!rt?.model) continue;
      // The skinned mesh's bounding sphere is computed once at the rest pose; a body thrown
      // away from where it stood would be culled as off-screen. Physics-driven skins always draw.
      if (!this.unculled.has(rt.model)) {
        rt.model.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) o.frustumCulled = false; });
        this.unculled.add(rt.model);
      }
      const n = tr.bones.length;
      for (let j = 0; j < n; j++) {
        const bone = this.bone(rt.model, tr.bones[j]!);
        if (!bone) continue;
        const { p, q } = read(tr.data, (i0 * n + j) * 7, (i1 * n + j) * 7);
        const parent = bone.parent;
        if (parent) {
          parent.updateWorldMatrix(true, false);
          parent.matrixWorld.decompose(pp, pq, ps);
          bone.quaternion.copy(pq.invert().multiply(q));
          if (j === 0) bone.position.copy(parent.worldToLocal(p.clone()));
        } else {
          bone.quaternion.copy(q);
          if (j === 0) bone.position.copy(p);
        }
        bone.updateMatrixWorld(true);
      }
      moved = true;
    }
    for (const [id, tr] of r.bodies) {
      if (t < tr.start) continue;
      const rt = roots(id);
      if (!rt) continue;
      const { p, q } = read(tr.data, i0 * 7, i1 * 7);
      const node = rt.node;
      const scale = new THREE.Vector3();
      node.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
      const world = new THREE.Matrix4().compose(p, q, scale);
      const parentInv = node.parent ? node.parent.matrixWorld.clone().invert() : new THREE.Matrix4();
      parentInv.multiply(world).decompose(node.position, node.quaternion, node.scale);
      node.updateMatrixWorld(true);
      moved = true;
    }
    for (const [id, tr] of r.softs) {
      const rt = roots(id);
      if (!rt?.model) continue;
      if (t < tr.start) { this.restoreSoft(rt.model); continue; }
      this.softModels.set(id, rt.model);
      // Interpolated lattice for this time.
      const n3 = tr.n * 3; const lat = new Float32Array(n3);
      for (let j = 0; j < n3; j++) lat[j] = tr.data[i0 * n3 + j]! * (1 - a) + tr.data[i1 * n3 + j]! * a;
      const meshes = softMeshes(rt.model); const tmp = new THREE.Vector3();
      for (const b of tr.bindings) {
        const mesh = meshes[b.mesh]; if (!mesh) continue;
        const own = this.ownGeometry(mesh); const pos = own.getAttribute("position") as THREE.BufferAttribute;
        if (pos.count * 8 !== b.idx.length) continue;
        const world = new Float32Array(pos.count * 3); deformVertices(b, lat, world);
        mesh.updateWorldMatrix(true, false); const inv = mesh.matrixWorld.clone().invert();
        for (let v = 0; v < pos.count; v++) { tmp.fromArray(world, v * 3).applyMatrix4(inv); pos.setXYZ(v, tmp.x, tmp.y, tmp.z); }
        pos.needsUpdate = true; own.computeVertexNormals(); own.computeBoundingSphere(); own.computeBoundingBox();
        mesh.frustumCulled = false;
      }
      moved = true;
    }
    for (const [id, tr] of r.springs) {
      const rt = roots(id); if (!rt?.model) continue;
      const nb = tr.bones.length; const q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion();
      for (let j = 0; j < nb; j++) {
        const bone = this.bone(rt.model, tr.bones[j]!); if (!bone) continue;
        const o0 = (i0 * nb + j) * 4, o1 = (i1 * nb + j) * 4;
        q0.set(tr.data[o0]!, tr.data[o0 + 1]!, tr.data[o0 + 2]!, tr.data[o0 + 3]!); q1.set(tr.data[o1]!, tr.data[o1 + 1]!, tr.data[o1 + 2]!, tr.data[o1 + 3]!);
        if (q0.lengthSq() < 0.5) continue;
        bone.quaternion.copy(q0.slerp(q1, a)); bone.updateMatrixWorld(true);
      }
      moved = true;
    }
    for (const [id, tr] of r.flesh) {
      const rt = roots(id);
      if (!rt?.model) continue;
      this.fleshModels.set(id, rt.model);
      const n3 = tr.n * 3; const u = new Float32Array(n3);
      for (let j = 0; j < n3; j++) u[j] = tr.data[i0 * n3 + j]! * (1 - a) + tr.data[i1 * n3 + j]! * a;
      const meshes = softMeshes(rt.model);
      for (const b of tr.bindings) {
        const mesh = meshes[b.mesh] as THREE.SkinnedMesh | undefined; if (!mesh?.isSkinnedMesh) continue;
        const V = mesh.geometry.getAttribute("position").count; if (V * 4 !== b.idx.length) continue;
        const slot = this.fleshSlot(mesh); const world = new Float32Array(V * 3); fleshOffsets(b, u, world);
        const delta = slot.attr.array as Float32Array; toBindSpace(mesh, world, delta);
        if (!mesh.geometry.morphTargetsRelative) { const base = mesh.geometry.getAttribute("position"); for (let v = 0; v < V; v++) { delta[v * 3] = delta[v * 3]! + base.getX(v); delta[v * 3 + 1] = delta[v * 3 + 1]! + base.getY(v); delta[v * 3 + 2] = delta[v * 3 + 2]! + base.getZ(v); } }
        slot.attr.needsUpdate = true; mesh.morphTargetInfluences![slot.index] = 1;
      }
      moved = true;
    }
    return moved;
  }

  /** Flesh rides on an extra blend shape ("apexFlesh") added to the skinned mesh's own geometry copy. */
  private readonly fleshModels = new Map<Id, THREE.Object3D>();
  private readonly fleshOrig = new WeakMap<THREE.Mesh, { geo: THREE.BufferGeometry; own: THREE.BufferGeometry; attr: THREE.BufferAttribute; index: number }>();
  private fleshSlot(mesh: THREE.Mesh): { attr: THREE.BufferAttribute; index: number } {
    const e = this.fleshOrig.get(mesh);
    if (e && mesh.geometry === e.own) return e;
    const geo = mesh.geometry; const own = geo.clone(); const V = geo.getAttribute("position").count;
    const attr = new THREE.BufferAttribute(new Float32Array(V * 3), 3); attr.name = "apexFlesh"; attr.setUsage(THREE.DynamicDrawUsage);
    own.morphAttributes.position = [...(own.morphAttributes.position ?? []), attr];
    if (own.morphAttributes.normal?.length) own.morphAttributes.normal = [...own.morphAttributes.normal, new THREE.BufferAttribute(new Float32Array(V * 3), 3)];
    if (!geo.morphAttributes.position?.length) own.morphTargetsRelative = true;
    mesh.geometry = own;
    const index = own.morphAttributes.position.length - 1;
    mesh.morphTargetInfluences ??= []; while (mesh.morphTargetInfluences.length <= index) mesh.morphTargetInfluences.push(0);
    mesh.morphTargetDictionary ??= {}; mesh.morphTargetDictionary.apexFlesh = index;
    const entry = { geo, own, attr, index }; this.fleshOrig.set(mesh, entry); return entry;
  }
  private restoreFlesh(model: THREE.Object3D): void {
    for (const mesh of softMeshes(model)) {
      const e = this.fleshOrig.get(mesh); if (!e || mesh.geometry !== e.own) continue;
      mesh.geometry = e.geo; e.own.dispose(); this.fleshOrig.delete(mesh);
      if (mesh.morphTargetInfluences) mesh.morphTargetInfluences.length = e.index; if (mesh.morphTargetDictionary) delete mesh.morphTargetDictionary.apexFlesh;
    }
  }

  /** Soft meshes get their own copy of the geometry (models share cached geometry). */
  private readonly softModels = new Map<Id, THREE.Object3D>();
  private readonly softOrig = new WeakMap<THREE.Mesh, { geo: THREE.BufferGeometry; own: THREE.BufferGeometry }>();
  private ownGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
    let e = this.softOrig.get(mesh);
    if (!e || mesh.geometry !== e.own) { const own = mesh.geometry.clone(); e = { geo: mesh.geometry, own }; this.softOrig.set(mesh, e); mesh.geometry = own; }
    return e.own;
  }
  private restoreSoft(model: THREE.Object3D): void {
    for (const mesh of softMeshes(model)) { const e = this.softOrig.get(mesh); if (e && mesh.geometry === e.own) { mesh.geometry = e.geo; this.softOrig.delete(mesh); e.own.dispose(); } }
  }
}
