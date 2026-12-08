/**
 * Active-ragdoll and rigid-body simulation (Rapier, fixed 240 Hz, deterministic),
 * baked into per-sample world transforms.
 *
 * Characters are ragdolls built from their rig. Joint "muscles" are PD
 * controllers driven by behaviours. The stumble behaviour is a procedural
 * self-balancing controller, modelled on Reissad Studio's Bodycam stumbling
 * system:
 *  - Stagger: the body hunches over and takes quick catch steps toward its
 *    capture point (where it must step to stop falling), placing each foot
 *    with two-bone IK. A torso hit draws the near hand to the wound, while
 *    the other arm reaches out for balance.
 *  - Damage and fatigue drain balance and weaken a hit leg until the body
 *    collapses.
 *  - Fall: the arms reach toward the ground in the direction of the fall and
 *    the legs go soft.
 *  - Ground: the body writhes, knees drawn up and hands clutching, fading
 *    toward stillness.
 */
import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { FLICKS_PER_SECOND, evaluate, type Flicks, type Id, type ModelObject, type PhysicsBehaviour, type Scene3D, type ScenePhysicsEvent } from "@apex/contract";
import { mapHumanoid, SEGMENTS, type Role, type SegmentId, type SegmentSpec } from "./humanoid";
import { buildMapColliders, driveMapMovers, makeGroundQuery, type GroundQuery } from "./map-colliders";
import { blockerModels, buildBlockers, driveBlockers } from "./blockers";
import { buildSoftEntities, driveSoft, hitSoft, type SoftTrack } from "./soft-sim";
import { stepSoft } from "./softbody";
import { buildFlesh, stepFlesh, updateAnchors, type FleshBinding } from "./flesh";
import { paintMaps } from "./soft-sim";
import { buildSpring, ignoreStartingContacts, springRotations, stepSpring } from "./springs";

export const SIM_HZ = 240;
export const BAKE_HZ = 120;
const STEP_FLICKS = FLICKS_PER_SECOND / SIM_HZ; // exactly 2,940,000
const DT = 1 / SIM_HZ;

let ready: Promise<typeof RAPIER> | null = null;
export function loadRapier(): Promise<typeof RAPIER> {
  if (!ready) {
    ready = RAPIER.init().then(() => RAPIER);
    ready.catch(() => { ready = null; });
  }
  return ready;
}

export interface RagdollTrack { start: Flicks; bones: string[]; segments: SegmentId[]; data: Float32Array }
export interface BodyTrack { start: Flicks; data: Float32Array }
export interface PhysicsBake {
  t0: Flicks;
  rate: number;
  count: number;
  ragdolls: Map<Id, RagdollTrack>;
  bodies: Map<Id, BodyTrack>;
  /** Soft bodies: lattice node positions per sample, and how each mesh vertex follows them. */
  softs: Map<Id, SoftTrack>;
  /** Soft flesh on characters: each flesh point's offset from the skin per sample, and how vertices follow. */
  flesh: Map<Id, { n: number; data: Float32Array; bindings: FleshBinding[] }>;
  /** Spring chains: local rotations (x, y, z, w) of every chain bone per sample. */
  springs: Map<Id, { bones: string[]; data: Float32Array }>;
  warnings: string[];
}

/** What the simulator needs from the scene graph (a private instance used only for baking). */
export interface SimGraph {
  update(t: Flicks): void;
  modelRootOf(id: Id): THREE.Object3D | null;
  objectNode(id: Id): THREE.Object3D | null;
}

/* ------------------------------- math helpers ------------------------------- */

const UP = new THREE.Vector3(0, 1, 0);
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const tv = (v: { x: number; y: number; z: number }) => new THREE.Vector3(v.x, v.y, v.z);
const tq = (q: { x: number; y: number; z: number; w: number }) => new THREE.Quaternion(q.x, q.y, q.z, q.w);
const plain = (v: THREE.Vector3) => ({ x: v.x, y: v.y, z: v.z });

function worldPose(o: THREE.Object3D): { p: THREE.Vector3; q: THREE.Quaternion } {
  const p = v3(), q = new THREE.Quaternion(), s = v3();
  o.matrixWorld.decompose(p, q, s);
  return { p, q };
}

/** Rotation error q_e = target * current^-1 as an axis·angle vector (shortest arc). */
function rotErr(target: THREE.Quaternion, current: THREE.Quaternion): THREE.Vector3 {
  const e = target.clone().multiply(current.clone().invert());
  if (e.w < 0) { e.x = -e.x; e.y = -e.y; e.z = -e.z; e.w = -e.w; }
  const s = Math.sqrt(e.x * e.x + e.y * e.y + e.z * e.z);
  if (s < 1e-9) return v3();
  const angle = 2 * Math.atan2(s, e.w);
  return v3(e.x, e.y, e.z).multiplyScalar(angle / s);
}

/** Axis·angle that rotates unit vector a onto unit vector b. */
function dirErr(a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3 {
  const c = v3().crossVectors(a, b);
  const s = c.length();
  const angle = Math.atan2(s, a.dot(b));
  if (s < 1e-9) {
    if (a.dot(b) > 0) return v3();
    // Opposite: any perpendicular axis.
    const perp = Math.abs(a.x) < 0.9 ? v3(1, 0, 0) : v3(0, 1, 0);
    return perp.cross(a).normalize().multiplyScalar(Math.PI);
  }
  return c.multiplyScalar(angle / s);
}

/** Deterministic smooth noise in [-1, 1]. */
function noise(seed: number, t: number): number {
  const s1 = Math.sin(t * 1.7 + seed * 12.9898) + Math.sin(t * 2.9 + seed * 78.233) * 0.6 + Math.sin(t * 0.83 + seed * 3.17) * 0.8;
  return s1 / 2.4;
}

function hashSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 1000;
}

/** Two-bone IK: thigh and shin directions that put the end at `target`, knee toward `pole`. */
export function twoBoneIK(root: THREE.Vector3, target: THREE.Vector3, a: number, b: number, pole: THREE.Vector3): { upper: THREE.Vector3; lower: THREE.Vector3 } {
  const toT = v3().subVectors(target, root);
  let d = toT.length();
  const dir = d > 1e-6 ? toT.clone().divideScalar(d) : v3(0, -1, 0);
  d = Math.min(Math.max(d, Math.abs(a - b) + 1e-4), a + b - 1e-4);
  const cosA = Math.min(1, Math.max(-1, (a * a + d * d - b * b) / (2 * a * d)));
  const n = pole.clone().sub(dir.clone().multiplyScalar(pole.dot(dir)));
  if (n.lengthSq() < 1e-8) n.copy(Math.abs(dir.y) < 0.9 ? UP : v3(1, 0, 0)).sub(dir.clone().multiplyScalar(dir.dot(n))).normalize();
  else n.normalize();
  const knee = root.clone().add(dir.clone().multiplyScalar(a * cosA)).add(n.clone().multiplyScalar(a * Math.sqrt(1 - cosA * cosA)));
  const end = root.clone().add(dir.clone().multiplyScalar(d));
  return { upper: knee.clone().sub(root).normalize(), lower: end.sub(knee).normalize() };
}

/* -------------------------------- ragdoll build -------------------------------- */

interface Seg {
  spec: SegmentSpec;
  boneName: string;
  body: RAPIER.RigidBody;
  parent: Seg | null;
  axisLocal: THREE.Vector3; // body frame
  length: number;
  mass: number;
  inertia: number;
  restRel: THREE.Quaternion; // parent^-1 * child at build
  refDirParent: THREE.Vector3; // child axis in parent frame at build (cone centre)
  hingeParent: THREE.Vector3 | null; // hinge axis in parent frame (positive = allowed bend)
  // per-step state
  p: THREE.Vector3; q: THREE.Quaternion; v: THREE.Vector3; w: THREE.Vector3;
  prevP?: THREE.Vector3; prevQ?: THREE.Quaternion;
  collider: number;
}

type Phase = "stagger" | "fall" | "ground";

interface Character {
  id: Id;
  obj: ModelObject;
  segs: Seg[];
  byId: Map<SegmentId, Seg>;
  boneToSeg: Map<string, Seg>;
  root: THREE.Object3D;
  start: Flicks;
  dynamic: boolean;
  height: number;
  massKg: number;
  pelvisHeight0: number;
  facingLocal: THREE.Vector3; // in pelvis frame
  seed: number;
  // behaviour state
  behaviour: PhysicsBehaviour;
  behaviourStrength: number | undefined;
  behaviourSince: number; // seconds
  phase: Phase;
  phaseSince: number;
  balance: number;
  damage: number;
  legWeak: [number, number];
  swing: { leg: 0 | 1; t0: number; dur: number; from: THREE.Vector3; to: THREE.Vector3 } | null;
  lastSwing: 0 | 1 | null;
  hitSeg: Seg | null;
  hitLocal: THREE.Vector3 | null;
  lowSince: number;
  events: { time: Flicks; behaviour: PhysicsBehaviour; strength?: number }[];
  nextEvent: number;
  impactScale: number;
  drift: THREE.Vector3; // speed above the solver's limit, carried outside Rapier
  launchReaction: PhysicsBehaviour | null;
  airborneSince: number; // seconds; -1 = on the ground
  groundY: number; // walkable surface under the pelvis (maps, else the ground plane), updated every step
}

interface Prop {
  id: Id;
  /** Thrown at the start (scene units/s, rad/s). */
  throwV?: THREE.Vector3; throwW?: THREE.Vector3;
  body: RAPIER.RigidBody;
  type: "dynamic" | "static" | "kinematic";
  start: Flicks;
  node: THREE.Object3D;
  dynamic: boolean;
  prevP?: THREE.Vector3; prevQ?: THREE.Quaternion;
  impactScale: number;
  vel: THREE.Vector3; // velocity before this step (for impacts)
  drift: THREE.Vector3;
}

const LEFT_CHAIN: SegmentId[] = ["thighL", "shinL", "footL"];
const RIGHT_CHAIN: SegmentId[] = ["thighR", "shinR", "footR"];

function collectBoneNames(root: THREE.Object3D): string[] {
  const names: string[] = [];
  root.traverse((o) => { if (o.name) names.push(o.name); });
  return names;
}

/* --------------------------------- simulation --------------------------------- */

export interface SimOptions {
  isCancelled: () => boolean;
  onProgress: (p: number) => void;
  yieldNow: () => Promise<void>;
}

export async function simulate(scene: Scene3D, graph: SimGraph, opts: SimOptions): Promise<PhysicsBake | null> {
  const R = await loadRapier();
  const unit = scene.unitScale > 0 ? scene.unitScale : 1;
  const events = [...(scene.physics?.events ?? [])].sort((a, b) => a.time - b.time);
  const models = scene.objects.filter((o): o is ModelObject => o.kind === "model");
  const ragdollObjs = models.filter((m) => m.ragdoll?.enabled);
  const propObjs = models.filter((m) => m.rigidBody && !m.ragdoll?.enabled);
  const softObjs = models.filter((m) => m.softBody?.enabled && !m.ragdoll?.enabled && !m.rigidBody);
  const fleshObjs = models.filter((m) => m.flesh?.enabled);
  const springObjs = models.filter((m) => m.springs?.some((c) => c.enabled));
  if (!ragdollObjs.length && !propObjs.length && !softObjs.length && !fleshObjs.length && !springObjs.length) return null;
  // Level geometry collides as fixed triangle meshes (unless it was made a physics object itself).
  const mapObjs = models.filter((m) => m.isMap && !m.rigidBody && !m.ragdoll?.enabled && evaluate(m.visible, 0) !== false);
  const warnings: string[] = [];

  const firstHit = (id: Id): number => {
    let t = Infinity;
    for (const e of events) {
      if (e.kind === "impulse" && e.objectId === id) { t = Math.min(t, e.time); break; }
      if (e.kind === "explosion") { t = Math.min(t, e.time); break; }
    }
    return t;
  };
  const starts = [
    ...ragdollObjs.map((m) => Math.min(m.ragdoll!.start, firstHit(m.id))),
    ...propObjs.filter((m) => m.rigidBody!.type === "dynamic").map((m) => Math.min(m.rigidBody!.start, firstHit(m.id))),
    ...softObjs.map((m) => Math.min(m.softBody!.start, firstHit(m.id))),
    ...(fleshObjs.length || springObjs.length ? [0] : []), // flesh and loose chains move from the start
  ];
  const t0 = Math.max(0, Math.floor(Math.min(...starts, scene.duration) / STEP_FLICKS) * STEP_FLICKS);
  const t1 = Math.max(t0 + STEP_FLICKS, scene.duration);
  const steps = Math.ceil((t1 - t0) / STEP_FLICKS);
  const every = SIM_HZ / BAKE_HZ;
  const count = Math.floor(steps / every) + 1;

  const gravityMs = scene.physics?.gravity ?? [0, -9.81, 0];
  const g = Math.hypot(gravityMs[0], gravityMs[1], gravityMs[2]) / unit;
  const world = new R.World({ x: gravityMs[0] / unit, y: gravityMs[1] / unit, z: gravityMs[2] / unit });
  world.timestep = DT;
  world.numSolverIterations = 8;
  const queue = new R.EventQueue(true);

  try {
    // Pose at t0 - one bake sample (for initial velocities) and at t0.
    const prevT = Math.max(0, t0 - FLICKS_PER_SECOND / BAKE_HZ);
    const dtPrev = (t0 - prevT) / FLICKS_PER_SECOND;
    graph.update(prevT);
    const prevPoses = new Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion }>();
    const remember = (o: THREE.Object3D) => prevPoses.set(o, worldPose(o));
    const charBones: { obj: ModelObject; root: THREE.Object3D; map: Partial<Record<Role, string>>; bones: Map<Role, THREE.Object3D> }[] = [];
    for (const m of ragdollObjs) {
      const root = graph.modelRootOf(m.id);
      if (!root) { warnings.push(`${m.name}: model not loaded`); continue; }
      const map = mapHumanoid(collectBoneNames(root));
      if (!map) { warnings.push(`${m.name}: no humanoid skeleton found (needs hips, spine, head, arms and legs)`); continue; }
      const bones = new Map<Role, THREE.Object3D>();
      for (const [role, name] of Object.entries(map)) { const b = root.getObjectByName(name!); if (b) bones.set(role as Role, b); }
      for (const b of bones.values()) remember(b);
      charBones.push({ obj: m, root, map, bones });
    }
    for (const m of propObjs) { const n = graph.objectNode(m.id); if (n) remember(n); }
    const prevSoft = new Map<Id, THREE.Matrix4>();
    for (const m of softObjs) { const n = graph.objectNode(m.id); if (n) { n.updateWorldMatrix(true, false); prevSoft.set(m.id, n.matrixWorld.clone()); } }
    graph.update(t0);

    // Maps first, so the ground slab can sit under them.
    const maps = buildMapColliders(R, world, mapObjs, graph, warnings);
    // Ground: a deep slab 10 km across, so launched bodies still land on something (a
    // thin slab that wide breaks contact generation; depth keeps the proportions sane).
    // With a map and the ground plane off, the slab drops below the map as a safety net,
    // so terrain that dips under the plane height (a beach, a quarry) stays walkable.
    const gp = scene.environment.groundPlane;
    const groundY = maps.statics.length && !gp.enabled ? Math.min(gp.height, maps.minY - 1 / unit) : gp.height;
    const half = 5_000 / unit, depth = 50 / unit;
    const ground = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, groundY - depth, 0));
    world.createCollider(R.ColliderDesc.cuboid(half, depth, half).setFriction(0.9).setCollisionGroups(0x0001ffff), ground);
    const groundAt = makeGroundQuery(R, groundY, maps.statics);

    const characters: Character[] = [];
    charBones.forEach((cb, idx) => {
      const c = buildCharacter(R, world, cb.obj, cb.root, cb.bones, idx, unit, prevPoses, dtPrev, groundAt);
      if (c) {
        // Physics takes over at the start time or at the first hit, whichever comes first.
        c.start = Math.min(c.start, firstHit(c.id));
        characters.push(c);
      }
    });
    // Everything else in the scene collides too, following its animation and poses.
    const blockers = buildBlockers(R, world, blockerModels(models, scene.physics?.modelsCollide !== false), graph, warnings);
    const softs = buildSoftEntities(softObjs, graph, prevSoft, dtPrev, t0, firstHit, warnings);
    const softObjById = new Map(softObjs.map((m) => [m.id, m]));
    const fleshObjIds = new Set(fleshObjs.map((m) => m.id));
    const fleshes = fleshObjs.flatMap((m) => {
      const root = graph.modelRootOf(m.id); if (!root) return [];
      const pm = paintMaps({ ...m, softBody: { paint: m.flesh!.paint } } as ModelObject, root);
      const b = buildFlesh(m.id, root, m.flesh!, { stiffness: pm.stiffness, jiggle: pm.jiggle });
      if (!b) { warnings.push(`${m.name}: soft flesh needs a rigged (skinned) model`); return []; }
      // Its own bone capsules (or ragdoll body parts) never dent it.
      for (const bl of blockers) if (bl.id === m.id) for (const part of bl.parts) for (let k = 0; k < part.body.numColliders(); k++) b.own.add(part.body.collider(k).handle);
      for (const c of characters) if (c.id === m.id) for (const sg of c.segs) b.own.add(sg.collider);
      updateAnchors(b, DT, true);
      return [b];
    });
    const props: Prop[] = [];
    for (const m of propObjs) {
      const p = buildProp(R, world, m, graph, prevPoses, dtPrev, t0, firstHit(m.id), unit);
      if (p) props.push(p);
      else warnings.push(`${m.name}: couldn't build a collision shape`);
    }

    // Tracks.
    const ragTracks = new Map<Id, RagdollTrack>();
    for (const c of characters) ragTracks.set(c.id, { start: c.start, bones: c.segs.map((s) => s.boneName), segments: c.segs.map((s) => s.spec.id), data: new Float32Array(count * c.segs.length * 7) });
    // Loose chains (hair, straps, tails).
    const springsByObj = new Map<Id, ReturnType<typeof buildSpring>[]>();
    for (const m of springObjs) {
      const root = graph.modelRootOf(m.id); if (!root) continue;
      const sims = m.springs!.filter((c) => c.enabled).map((c) => {
        const sp = buildSpring(m.id, root, c); if (!sp) { warnings.push(`${m.name}: spring chain "${c.root}" not found`); return null; }
        const names = new Set(sp.bones.map((b) => b.name));
        for (const bl of blockers) if (bl.id === m.id) for (const part of bl.parts) if (names.has(part.node.name)) for (let k = 0; k < part.body.numColliders(); k++) sp.own.add(part.body.collider(k).handle);
        for (const c of characters) if (c.id === m.id) for (const sg of c.segs) if (names.has(sg.boneName)) sp.own.add(sg.collider);
        return sp;
      }).filter((x) => !!x);
      springsByObj.set(m.id, sims);
    }
    world.propagateModifiedBodyPositionsToColliders(); (world as unknown as { updateSceneQueries?: () => void }).updateSceneQueries?.(); // colliders at the start pose, to see what the chains already touch
    for (const sims of springsByObj.values()) for (const sp of sims) if (sp) ignoreStartingContacts(sp, world);
    const springTracks = new Map<Id, { bones: string[]; data: Float32Array }>();
    for (const [id, sims] of springsByObj) { const bones = sims.flatMap((sp) => sp!.bones.map((b) => b.name)); springTracks.set(id, { bones, data: new Float32Array(count * bones.length * 4) }); }
    const fleshTracks = new Map<Id, { n: number; data: Float32Array; bindings: FleshBinding[] }>();
    for (const b of fleshes) fleshTracks.set(b.id, { n: b.n, data: new Float32Array(count * b.n * 3), bindings: b.bindings });
    const softTracks = new Map<Id, SoftTrack>();
    for (const e of softs) softTracks.set(e.id, { start: e.start, n: e.L.n, data: new Float32Array(count * e.L.n * 3), bindings: e.L.bindings });
    const softWorld = { gravity: new THREE.Vector3(gravityMs[0] / unit, gravityMs[1] / unit, gravityMs[2] / unit), groundY: gp.enabled || !maps.statics.length ? groundY : null, rapier: { R, world } };
    const bodyTracks = new Map<Id, BodyTrack>();
    for (const p of props) bodyTracks.set(p.id, { start: p.start, data: new Float32Array(count * 7) });

    const segByCollider = new Map<number, { c: Character; s: Seg }>();
    for (const c of characters) for (const sg of c.segs) segByCollider.set(sg.collider, { c, s: sg });
    const propByCollider = new Map<number, Prop>();
    for (const p of props) for (let k = 0; k < p.body.numColliders(); k++) propByCollider.set(p.body.collider(k).handle, p);
    const lastImpact = new Map<string, number>();
    const needsAnim = () => maps.movers.length > 0 || characters.some((c) => !c.dynamic || usesAnimation(c)) || props.some((p) => p.type === "kinematic" || !p.dynamic) || blockers.length > 0 || softs.some((e) => !e.dynamic) || fleshes.length > 0 || springObjs.length > 0;
    let ev = 0;
    let lastYield = performance.now();
    for (let i = 0; i <= steps; i++) {
      const t = t0 + i * STEP_FLICKS;
      const tSec = t / FLICKS_PER_SECOND;
      if (i > 0 && needsAnim()) graph.update(t);
      if (i > 0) driveMapMovers(maps.movers);
      if (i > 0) driveBlockers(blockers);
      readStates(characters);
      for (const c of characters) {
        const pv = c.byId.get("pelvis")!;
        c.groundY = groundAt(pv.p.x, pv.p.y + 0.1 * c.height, pv.p.z);
        if (!c.dynamic) {
          if (t >= c.start) goDynamic(R, c);
          else { driveKinematic(c); continue; }
        }
        advanceBehaviour(c, t, tSec);
        control(c, tSec, groundAt, g, unit, graph);
      }
      for (const p of props) {
        if (p.type === "kinematic" || (p.type === "dynamic" && !p.dynamic)) {
          if (p.type === "dynamic" && t >= p.start) {
            p.dynamic = true;
            p.body.setBodyType(R.RigidBodyType.Dynamic, true);
            const { p: pos, q } = worldPose(p.node);
            if (p.prevP && p.prevQ) {
              p.body.setLinvel(plain(pos.clone().sub(p.prevP).divideScalar(DT)), true);
              p.body.setAngvel(plain(rotErr(q, p.prevQ).divideScalar(DT)), true);
            }
            addThrow(p.body, p.throwV, p.throwW);
          } else {
            const { p: pos, q } = worldPose(p.node);
            p.body.setNextKinematicTranslation(plain(pos));
            p.body.setNextKinematicRotation(q);
            p.prevP = pos; p.prevQ = q;
          }
        }
      }
      while (ev < events.length && events[ev]!.time < t + STEP_FLICKS) {
        const e = events[ev++]!;
        if (e.time < t) continue;
        const soft = e.kind === "impulse" ? softs.find((x) => x.id === e.objectId) : undefined;
        if (soft) hitSoft(soft, e, unit); else applyEvent(e, characters, props, unit, tSec, graph);
      }
      for (const e of softs) driveSoft(e, t, softObjById.get(e.id)!, DT);
      if (i % every === 0) {
        const k = i / every;
        for (const [id, sims] of springsByObj) { const tr = springTracks.get(id)!; let off = k * tr.bones.length * 4; for (const sp of sims) { springRotations(sp!, tr.data, off); off += sp!.bones.length * 4; } }
        for (const b of fleshes) { const d = fleshTracks.get(b.id)!.data; const o = k * b.n * 3; for (let j = 0; j < b.n * 3; j++) d[o + j] = b.u[j]!; }
        for (const e of softs) { const d = softTracks.get(e.id)!.data; const o = k * e.L.n * 3; for (let j = 0; j < e.L.n * 3; j++) d[o + j] = e.L.x[j]!; }
        for (const c of characters) {
          const d = ragTracks.get(c.id)!.data;
          c.segs.forEach((s, j) => {
            const tr = s.body.translation(), r = s.body.rotation();
            const o = (k * c.segs.length + j) * 7;
            d[o] = tr.x; d[o + 1] = tr.y; d[o + 2] = tr.z; d[o + 3] = r.x; d[o + 4] = r.y; d[o + 5] = r.z; d[o + 6] = r.w;
          });
        }
        for (const p of props) {
          const d = bodyTracks.get(p.id)!.data;
          const tr = p.body.translation(), r = p.body.rotation();
          const o = k * 7;
          d[o] = tr.x; d[o + 1] = tr.y; d[o + 2] = tr.z; d[o + 3] = r.x; d[o + 4] = r.y; d[o + 5] = r.z; d[o + 6] = r.w;
        }
      }
      for (const p of props) {
        if (p.dynamic || p.type === "static") p.vel.copy(tv(p.body.linvel()));
        else if (p.prevP) { const { p: pos } = worldPose(p.node); p.vel.copy(pos.sub(p.prevP).divideScalar(DT)); }
      }
      for (const c of characters) if (c.dynamic) carryDrift(c, unit);
      for (const p of props) if (p.dynamic) carryPropDrift(p, unit);
      world.step(queue);
      const live = softs.filter((e) => e.dynamic).map((e) => e.L);
      if (live.length) stepSoft(live, softWorld, DT, 6);
      // Characters that are ragdolls now: pose their skeleton from the bodies, so flesh and loose
      // chains ride on the falling body rather than the animation.
      for (const c of characters) if (c.dynamic && (fleshObjIds.has(c.id) || springsByObj.has(c.id))) poseFromRagdoll(c);
      for (const b of fleshes) { const acc = updateAnchors(b, DT, i === 0); stepFlesh(b, acc, DT, { R, world }); }
      for (const sims of springsByObj.values()) for (const sp of sims) { stepSpring(sp!, softWorld.gravity, DT, { world }); springRotations(sp!, new Float32Array(sp!.bones.length * 4), 0); }
      queue.drainCollisionEvents((h1, h2, started) => {
        if (!started) return;
        const pa = propByCollider.get(h1) ?? propByCollider.get(h2);
        if (!pa) return;
        const other = propByCollider.get(h1) === pa ? h2 : h1;
        const hitSeg = segByCollider.get(other);
        const pb = propByCollider.get(other);
        const key = `${pa.id}|${hitSeg ? hitSeg.c.id : pb?.id ?? other}`;
        if (tSec - (lastImpact.get(key) ?? -1e9) < 0.3) return;
        if (hitSeg) { if (propHitsCharacter(R, pa, hitSeg.c, hitSeg.s, unit, tSec)) lastImpact.set(key, tSec); }
        else if (pb && propHitsProp(pa, pb, unit)) lastImpact.set(key, tSec);
      });
      for (const c of characters) {
        if (!c.dynamic) continue;
        trackAirborne(c, tSec);
        const trk = ragTracks.get(c.id)!;
        if (trk.start > t) trk.start = t; // went dynamic early (struck by an object)
      }
      // Hand the thread back to the app every ~12 ms of work, so editing stays smooth while it bakes.
      if (i % 120 === 0 || performance.now() - lastYield > 12) {
        if (opts.isCancelled()) return null;
        opts.onProgress(i / steps);
        await opts.yieldNow(); lastYield = performance.now();
      }
    }
    return { t0, rate: BAKE_HZ, count, ragdolls: ragTracks, bodies: bodyTracks, softs: softTracks, flesh: fleshTracks, springs: springTracks, warnings };
  } finally {
    queue.free();
    world.free();
  }
}

function usesAnimation(c: Character): boolean {
  return c.behaviour === "animated";
}

function buildCharacter(R: typeof RAPIER, world: RAPIER.World, obj: ModelObject, root: THREE.Object3D, bones: Map<Role, THREE.Object3D>,
  index: number, unit: number, prev: Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion }>, dtPrev: number, groundAt: GroundQuery): Character | null {
  const rd = obj.ragdoll!;
  const pos = (r: Role) => { const b = bones.get(r); return b ? worldPose(b).p : null; };
  const head = pos("head")!, footL = pos("footL")!, footR = pos("footR")!, thighL = pos("thighL")!, thighR = pos("thighR")!;
  const height = Math.max(0.3 / unit, (head.y - Math.min(footL.y, footR.y)) * 1.12);
  const hips = pos("hips") ?? head;
  const groundY = groundAt(hips.x, hips.y + 0.1 * height, hips.z);
  const right = v3().subVectors(thighR, thighL); right.y = 0;
  const facing = v3().crossVectors(UP, right.lengthSq() > 1e-10 ? right.normalize() : v3(-1, 0, 0)).normalize();
  const massKg = rd.massKg > 0 ? rd.massKg : 80;
  const bit = 1 << (1 + (index % 15));
  const groups = ((bit & 0xffff) << 16) | (rd.selfCollision ? 0xffff : 0xffff & ~bit);
  const friction = rd.friction > 0 ? rd.friction : 0.8;
  const impactScale = Math.max(0, rd.impactScale ?? 1);
  const gravityScale = rd.gravityScale ?? 1;
  const cartoon = impactScale > 1;

  const segs: Seg[] = [];
  const byId = new Map<SegmentId, Seg>();
  for (const spec of SEGMENTS) {
    const bone = bones.get(spec.bone);
    if (!bone) return null;
    const { p, q } = worldPose(bone);
    let e: THREE.Vector3 | null = spec.end ? pos(spec.end) : null;
    if (spec.id === "head") {
      const chest = byId.get("chest")!;
      e = p.clone().add(p.clone().sub(chest.p).normalize().multiplyScalar(0.13 * height));
    } else if (spec.id === "chest" && !e) {
      e = head.clone();
    } else if (spec.id.startsWith("foreArm") && e) {
      e = e.clone().add(e.clone().sub(p).multiplyScalar(0.35)); // include the hand
    } else if (spec.id.startsWith("foot") && !e) {
      e = p.clone().add(facing.clone().multiplyScalar(0.11 * height));
      e.setY(groundAt(e.x, p.y + 0.25 * height, e.z) + 0.02 * height);
    }
    if (!e || e.distanceTo(p) < 1e-5) e = p.clone().add(v3(0, 0.05 * height, 0));
    const axisW = v3().subVectors(e, p);
    const length = axisW.length();
    const qInv = q.clone().invert();
    const axisLocal = axisW.clone().normalize().applyQuaternion(qInv);
    const radius = Math.min(spec.radius * height, length * 0.45);
    const halfH = Math.max(1e-4, length / 2 - radius);
    const mass = spec.mass * massKg;

    const parent = spec.parent ? byId.get(spec.parent)! : null;
    const pp = prev.get(bone);
    const desc = R.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z).setRotation(q)
      .setLinearDamping(0.05).setAngularDamping(0.9).setGravityScale(gravityScale)
      .setCcdEnabled(cartoon || spec.id === "head" || spec.id.startsWith("foreArm"));
    const body = world.createRigidBody(desc);
    const colRot = new THREE.Quaternion().setFromUnitVectors(UP, axisLocal);
    const centre = axisLocal.clone().multiplyScalar(length / 2);
    const collider = world.createCollider(R.ColliderDesc.capsule(halfH, radius).setTranslation(centre.x, centre.y, centre.z).setRotation(colRot)
      .setMass(mass).setFriction(friction).setRestitution(0.05).setCollisionGroups(groups), body);
    // Real torsos are much wider than a capsule along the spine: add their inertia
    // so hip and spine muscles have something to push against.
    if (spec.id === "pelvis" || spec.id === "abdomen" || spec.id === "chest") {
      const ia = mass * (0.09 * height) ** 2;
      body.setAdditionalMassProperties(0, plain(centre), { x: ia, y: ia, z: ia }, { x: 0, y: 0, z: 0, w: 1 }, false);
    }
    body.recomputeMassPropertiesFromColliders();
    const pi = body.principalInertia();
    const inertia = (pi.x + pi.y + pi.z) / 3 + mass * (length / 2) ** 2;
    const seg: Seg = {
      spec, boneName: bone.name, body, parent, axisLocal, length, mass, inertia,
      restRel: parent ? parent.q.clone().invert().multiply(q) : q.clone(),
      refDirParent: parent ? axisW.clone().normalize().applyQuaternion(parent.q.clone().invert()) : axisLocal.clone(),
      hingeParent: null,
      p: p.clone(), q: q.clone(), v: v3(), w: v3(), collider: collider.handle,
      ...(pp ? { prevP: pp.p, prevQ: pp.q } : {}),
    };
    if (pp && dtPrev > 0) {
      seg.v = p.clone().sub(pp.p).divideScalar(dtPrev);
      seg.w = rotErr(q, pp.q).divideScalar(dtPrev);
    }
    if (parent) {
      const anchor1 = p.clone().sub(parent.p).applyQuaternion(parent.q.clone().invert());
      const j = world.createImpulseJoint(R.JointData.spherical(plain(anchor1), { x: 0, y: 0, z: 0 }), parent.body, body, true);
      j.setContactsEnabled(false);
      if (spec.joint === "hinge") {
        const parentAxisW = parent.axisLocal.clone().applyQuaternion(parent.q);
        let h = v3().crossVectors(parentAxisW, facing);
        if (h.lengthSq() < 1e-8) h = v3().crossVectors(parentAxisW, UP);
        h.normalize();
        // Positive rotation about h must bend toward the facing (elbow) or away from it (knee).
        const test = parentAxisW.clone().applyAxisAngle(h, 0.3);
        const toward = test.dot(facing) > parentAxisW.dot(facing);
        if (toward !== !!spec.bendForward) h.negate();
        seg.hingeParent = h.applyQuaternion(parent.q.clone().invert());
      }
    }
    segs.push(seg);
    byId.set(spec.id, seg);
  }
  const pelvis = byId.get("pelvis")!;
  const boneToSeg = new Map<string, Seg>();
  for (const s of segs) boneToSeg.set(s.boneName, s);
  const evs = [...rd.events].sort((a, b) => a.time - b.time).map((e) => ({ time: e.time, behaviour: e.behaviour, ...(e.strength !== undefined ? { strength: e.strength } : {}) }));
  return {
    id: obj.id, obj, segs, byId, boneToSeg, root,
    start: rd.start, dynamic: false, height, massKg,
    pelvisHeight0: Math.max(0.1 * height, pelvis.p.y - groundY),
    facingLocal: facing.clone().applyQuaternion(pelvis.q.clone().invert()),
    seed: hashSeed(obj.id),
    behaviour: rd.behaviour, behaviourStrength: undefined, behaviourSince: 0,
    phase: "stagger", phaseSince: 0, balance: 1, damage: 0, legWeak: [1, 1], swing: null, lastSwing: null,
    hitSeg: null, hitLocal: null, lowSince: -1,
    events: evs, nextEvent: 0,
    impactScale, drift: v3(), launchReaction: rd.launchReaction ?? (cartoon ? "flail" : null), airborneSince: -1,
    groundY,
  };
}

function buildProp(R: typeof RAPIER, world: RAPIER.World, m: ModelObject, graph: SimGraph, prev: Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion }>,
  dtPrev: number, t0: Flicks, hit: number, unit = 1): Prop | null {
  const rb = m.rigidBody!;
  const node = graph.objectNode(m.id);
  const root = graph.modelRootOf(m.id);
  if (!node || !root) return null;
  node.updateWorldMatrix(true, true);
  const { p, q } = worldPose(node);
  const toBody = new THREE.Matrix4().compose(p, q, v3(1, 1, 1)).invert();
  const pts: number[] = [];
  const idx: number[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    // Simplified LOD copies of large models repeat the same surface (full detail is level 0).
    if (!mesh.isMesh || !mesh.geometry || (mesh.userData?.lodLevel ?? 0) > 0) return;
    const pos = mesh.geometry.getAttribute("position");
    if (!pos) return;
    const mtx = toBody.clone().multiply(mesh.matrixWorld);
    const base = pts.length / 3;
    const stride = rb.shape === "mesh" ? 1 : Math.max(1, Math.floor(pos.count / 4000));
    const tmp = v3();
    for (let i = 0; i < pos.count; i += stride) { tmp.fromBufferAttribute(pos, i).applyMatrix4(mtx); pts.push(tmp.x, tmp.y, tmp.z); }
    if (rb.shape === "mesh") {
      const ind = mesh.geometry.index;
      if (ind) for (let i = 0; i < ind.count; i++) idx.push(base + ind.getX(i));
      else for (let i = 0; i < pos.count; i++) idx.push(base + i);
    }
  });
  if (pts.length < 9) return null;
  const box = new THREE.Box3();
  for (let i = 0; i < pts.length; i += 3) box.expandByPoint(v3(pts[i], pts[i + 1], pts[i + 2]));
  const size = box.getSize(v3()), c = box.getCenter(v3());
  let desc: RAPIER.ColliderDesc | null;
  switch (rb.shape) {
    case "sphere": desc = R.ColliderDesc.ball(Math.max(size.x, size.y, size.z) / 2).setTranslation(c.x, c.y, c.z); break;
    case "capsule": {
      const ax = size.x >= size.y && size.x >= size.z ? "x" : size.y >= size.z ? "y" : "z";
      const long = size[ax], r = Math.max(1e-4, (ax === "x" ? Math.max(size.y, size.z) : ax === "y" ? Math.max(size.x, size.z) : Math.max(size.x, size.y)) / 2);
      const rot = new THREE.Quaternion().setFromUnitVectors(UP, ax === "x" ? v3(1, 0, 0) : ax === "y" ? UP : v3(0, 0, 1));
      desc = R.ColliderDesc.capsule(Math.max(1e-4, long / 2 - r), r).setTranslation(c.x, c.y, c.z).setRotation(rot);
      break;
    }
    case "convex": desc = R.ColliderDesc.convexHull(new Float32Array(pts)); break;
    case "mesh": desc = rb.type === "dynamic" ? R.ColliderDesc.convexHull(new Float32Array(pts)) : R.ColliderDesc.trimesh(new Float32Array(pts), new Uint32Array(idx)); break;
    default: desc = R.ColliderDesc.cuboid(Math.max(1e-4, size.x / 2), Math.max(1e-4, size.y / 2), Math.max(1e-4, size.z / 2)).setTranslation(c.x, c.y, c.z);
  }
  if (!desc) return null;
  const start = rb.type === "dynamic" ? Math.min(rb.start, hit) : Infinity;
  const bodyDesc = rb.type === "static" ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.kinematicPositionBased();
  bodyDesc.setTranslation(p.x, p.y, p.z).setRotation(q).setLinearDamping(0.02).setAngularDamping(0.1).setGravityScale(rb.gravityScale ?? 1)
    .setCcdEnabled((rb.impactScale ?? 1) > 1 || rb.type === "dynamic");
  const body = world.createRigidBody(bodyDesc);
  // Collision events (and kinematic-vs-kinematic contacts) so hits on characters can be detected and amplified.
  world.createCollider(desc.setMass(Math.max(0.01, rb.massKg)).setFriction(rb.friction).setRestitution(rb.restitution).setCollisionGroups(0x0001ffff)
    .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS).setActiveCollisionTypes(R.ActiveCollisionTypes.ALL), body);
  const pp = prev.get(node);
  const vel0 = pp && dtPrev > 0 ? p.clone().sub(pp.p).divideScalar(dtPrev) : v3();
  const prop: Prop = { id: m.id, body, type: rb.type, start, node, dynamic: false, impactScale: Math.max(0, rb.impactScale ?? 1), vel: vel0, drift: v3(), ...(pp ? { prevP: pp.p, prevQ: pp.q } : {}) };
  if (rb.velocity) prop.throwV = new THREE.Vector3(...rb.velocity).divideScalar(unit);
  if (rb.spin) prop.throwW = new THREE.Vector3(...rb.spin);
  if (rb.type === "dynamic" && start <= t0) {
    prop.dynamic = true;
    body.setBodyType(R.RigidBodyType.Dynamic, true);
    if (pp && dtPrev > 0) {
      body.setLinvel(plain(p.clone().sub(pp.p).divideScalar(dtPrev)), true);
      body.setAngvel(plain(rotErr(q, pp.q).divideScalar(dtPrev)), true);
    }
    addThrow(body, prop.throwV, prop.throwW);
  }
  return prop;
}

/** Write a ragdoll's body poses onto its bones (world rotations; the root bone's position too). */
function poseFromRagdoll(c: Character): void {
  const pq = new THREE.Quaternion(), ps = v3(), pp = v3();
  c.segs.forEach((sg, j) => {
    const bone = c.root.getObjectByName(sg.boneName); if (!bone) return;
    const p = tv(sg.body.translation()), q = tq(sg.body.rotation());
    const parent = bone.parent;
    if (parent) { parent.updateWorldMatrix(true, false); parent.matrixWorld.decompose(pp, pq, ps); bone.quaternion.copy(pq.invert().multiply(q)); if (j === 0) bone.position.copy(parent.worldToLocal(p.clone())); }
    else { bone.quaternion.copy(q); if (j === 0) bone.position.copy(p); }
    bone.updateMatrixWorld(true);
  });
}

/** Add a thrown start velocity and spin to a body that just became dynamic. */
function addThrow(body: RAPIER.RigidBody, v?: THREE.Vector3, w?: THREE.Vector3): void {
  if (v) body.setLinvel(plain(tv(body.linvel()).add(v)), true);
  if (w) body.setAngvel(plain(tv(body.angvel()).add(w)), true);
}

function readStates(chars: Character[]): void {
  for (const c of chars) for (const s of c.segs) {
    // Rapier keeps user forces until reset; controllers add fresh ones every step.
    s.body.resetForces(false);
    s.body.resetTorques(false);
    s.p.copy(tv(s.body.translation()));
    s.q.copy(tq(s.body.rotation()));
    s.v.copy(tv(s.body.linvel()));
    s.w.copy(tv(s.body.angvel()));
  }
}

function boneWorld(c: Character, s: Seg): { p: THREE.Vector3; q: THREE.Quaternion } | null {
  const b = c.root.getObjectByName(s.boneName);
  return b ? worldPose(b) : null;
}

function driveKinematic(c: Character): void {
  for (const s of c.segs) {
    const bw = boneWorld(c, s);
    if (!bw) continue;
    s.body.setNextKinematicTranslation(plain(bw.p));
    s.body.setNextKinematicRotation(bw.q);
    s.prevP = s.p.clone(); s.prevQ = s.q.clone();
    s.v = bw.p.clone().sub(s.p).divideScalar(DT);
    s.w = rotErr(bw.q, s.q).divideScalar(DT);
  }
}

function goDynamic(R: typeof RAPIER, c: Character): void {
  c.dynamic = true;
  for (const s of c.segs) {
    s.body.setBodyType(R.RigidBodyType.Dynamic, true);
    s.body.setLinvel(plain(s.v), true);
    s.body.setAngvel(plain(s.w), true);
  }
}

/* -------------------------------- behaviours -------------------------------- */

function setBehaviour(c: Character, b: PhysicsBehaviour, tSec: number, strength?: number): void {
  c.behaviour = b;
  c.behaviourStrength = strength;
  c.behaviourSince = tSec;
  if (b === "stumble" || b === "stagger" || b === "balance") {
    if (c.phase !== "stagger" && c.behaviour !== b) { /* keep the current phase */ }
  }
  if (b === "writhe") setPhase(c, "ground", tSec);
  if (b === "brace") setPhase(c, "fall", tSec);
}

function setPhase(c: Character, p: Phase, tSec: number): void {
  if (c.phase === p) return;
  c.phase = p;
  c.phaseSince = tSec;
  c.swing = null;
}

function advanceBehaviour(c: Character, t: Flicks, tSec: number): void {
  while (c.nextEvent < c.events.length && c.events[c.nextEvent]!.time <= t) {
    const e = c.events[c.nextEvent++]!;
    setBehaviour(c, e.behaviour, tSec, e.strength);
  }
}

function applyEvent(e: ScenePhysicsEvent, chars: Character[], props: Prop[], unit: number, tSec: number, graph: SimGraph): void {
  if (e.kind === "impulse") {
    const c = chars.find((x) => x.id === e.objectId);
    const dir = tv({ x: e.direction?.[0] ?? 0, y: e.direction?.[1] ?? 0, z: e.direction?.[2] ?? -1 });
    if (dir.lengthSq() < 1e-12) dir.set(0, 0, -1);
    dir.normalize();
    const J = dir.multiplyScalar(e.magnitude / unit);
    if (c && c.dynamic) {
      const seg = segForBone(c, e.bone) ?? c.byId.get("chest")!;
      const point = e.position ? tv({ x: e.position[0], y: e.position[1], z: e.position[2] }) : segCentre(seg);
      const launched = launch(c, J, point, seg, c.impactScale, e.upward ?? 0, e.spin ?? 0, tSec);
      c.hitSeg = seg;
      c.hitLocal = point.clone().sub(seg.p).applyQuaternion(seg.q.clone().invert());
      if (e.lethal) { if (!launched || c.behaviour !== "flail") setBehaviour(c, "relax", tSec); return; }
      if (launched) return;
      c.damage += e.magnitude / (c.massKg * 2.5);
      c.balance = Math.max(0, c.balance - Math.min(0.45, (e.magnitude / c.massKg) * 0.25));
      if (LEFT_CHAIN.includes(seg.spec.id)) c.legWeak[0] *= 0.35;
      if (RIGHT_CHAIN.includes(seg.spec.id)) c.legWeak[1] *= 0.35;
      if (c.behaviour === "animated") {
        const react = c.obj.ragdoll?.hitReaction ?? "stumble";
        if (react !== "animated") { setBehaviour(c, react, tSec); setPhase(c, "stagger", tSec); }
      }
    } else {
      const p = props.find((x) => x.id === e.objectId);
      if (p && p.dynamic) {
        const point = e.position ? { x: e.position[0], y: e.position[1], z: e.position[2] } : p.body.translation();
        p.body.applyImpulseAtPoint(plain(J), point, true);
      }
    }
    void graph;
    return;
  }
  // Explosion.
  const centre = tv({ x: e.position?.[0] ?? 0, y: e.position?.[1] ?? 0, z: e.position?.[2] ?? 0 });
  const radius = Math.max(1e-3, e.radius ?? 5 / unit);
  const blast = (body: RAPIER.RigidBody, mass: number, scale = 1): number => {
    const bp = tv(body.translation());
    const d = bp.distanceTo(centre);
    if (d >= radius) return 0;
    const fall = (1 - d / radius) ** 2;
    const dir = bp.clone().sub(centre);
    if (dir.lengthSq() < 1e-10) dir.set(0, 1, 0);
    dir.normalize().add(v3(0, 0.35 + 2 * (e.upward ?? 0), 0)).normalize();
    body.applyImpulse(plain(dir.multiplyScalar((e.magnitude / unit) * fall * (mass / 80) * scale)), true);
    return fall;
  };
  for (const c of chars) {
    if (!c.dynamic) continue;
    let maxFall = 0;
    const v0 = com(c).v;
    for (const s of c.segs) maxFall = Math.max(maxFall, blast(s.body, s.mass, c.impactScale));
    if (maxFall > 0) {
      const away = com(c).p.sub(centre).setY(0);
      if (e.spin) tumble(c, away.lengthSq() > 1e-8 ? v3().crossVectors(UP, away.normalize()) : v3(1, 0, 0), e.spin * maxFall);
      for (const s of c.segs) s.v.copy(tv(s.body.linvel()));
      if (checkLaunch(c, com(c).v.sub(v0).length(), tSec)) continue;
      c.damage += maxFall * 2;
      c.balance = Math.max(0, c.balance - maxFall);
      if (maxFall > 0.35) { if (c.behaviour === "animated" || c.behaviour === "balance") setBehaviour(c, "stumble", tSec); setPhase(c, "fall", tSec); }
      else if (c.behaviour === "animated") setBehaviour(c, c.obj.ragdoll?.hitReaction ?? "stumble", tSec);
    }
  }
  for (const p of props) if (p.dynamic) blast(p.body, p.body.mass());
}


/**
 * Rapier clamps every body to 400 m/s. Cartoon launches go far beyond that, so the part of
 * the speed above SIM_MAX_SPEED rides outside the solver: each step it is handed back as far
 * as the limit allows, and the remainder moves the whole body along (positions stay true, so
 * collisions and the ground still work).
 */
const SIM_MAX_SPEED = 300; // m/s, safely under Rapier's limit

function carryDrift(c: Character, unit: number): void {
  const vmax = SIM_MAX_SPEED / unit;
  let M = 0;
  const vsim = v3();
  for (const sg of c.segs) { vsim.addScaledVector(tv(sg.body.linvel()), sg.mass); M += sg.mass; }
  vsim.divideScalar(M);
  const total = vsim.clone().add(c.drift);
  if (total.length() <= vmax && c.drift.lengthSq() === 0) return;
  const target = total.length() > vmax ? total.clone().multiplyScalar(vmax / total.length()) : total.clone();
  const delta = target.clone().sub(vsim);
  c.drift.copy(total.sub(target));
  const move = c.drift.clone().multiplyScalar(DT);
  for (const sg of c.segs) {
    sg.body.setLinvel(plain(tv(sg.body.linvel()).add(delta)), true);
    if (move.lengthSq() > 0) sg.body.setTranslation(plain(tv(sg.body.translation()).add(move)), true);
  }
}

function carryPropDrift(p: Prop, unit: number): void {
  const vmax = SIM_MAX_SPEED / unit;
  const total = tv(p.body.linvel()).add(p.drift);
  if (total.length() <= vmax && p.drift.lengthSq() === 0) return;
  const target = total.length() > vmax ? total.clone().multiplyScalar(vmax / total.length()) : total.clone();
  p.drift.copy(total.sub(target));
  p.body.setLinvel(plain(target), true);
  if (p.drift.lengthSq() > 0) p.body.setTranslation(plain(tv(p.body.translation()).addScaledVector(p.drift, DT)), true);
}

/* ------------------------------ launches & impacts ------------------------------ */

function segCentre(s: Seg): THREE.Vector3 {
  return s.p.clone().add(s.axisLocal.clone().applyQuaternion(s.q).multiplyScalar(s.length * 0.5));
}

/** Add a whole-body tumble (turns per second about a world axis through the centre of mass). */
function tumble(c: Character, axis: THREE.Vector3, turnsPerSec: number): void {
  if (!turnsPerSec || axis.lengthSq() < 1e-10) return;
  const w = axis.clone().normalize().multiplyScalar(turnsPerSec * 2 * Math.PI);
  const centre = com(c).p;
  for (const sg of c.segs) {
    const dv = v3().crossVectors(w, segCentre(sg).sub(centre));
    sg.body.applyImpulse(plain(dv.multiplyScalar(sg.mass)), true);
    sg.body.setAngvel(plain(tv(sg.body.angvel()).add(w)), true);
  }
}

/** A big enough change of speed is a launch: switch to the launch reaction (flail by default for cartoon bodies). */
function checkLaunch(c: Character, dv: number, tSec: number): boolean {
  if (!c.launchReaction || dv < 2.8 * c.height) return false;
  if (c.behaviour !== c.launchReaction) setBehaviour(c, c.launchReaction, tSec);
  setPhase(c, "fall", tSec);
  c.airborneSince = tSec;
  return true;
}

/**
 * Deliver impulse J at a point on a body part. scale 1 is realistic; above 1 the extra
 * push is spread over the whole body by mass (it flies as one piece instead of tearing a
 * limb off), with an optional upward bias and tumble. Returns true if this was a launch.
 */
function launch(c: Character, J: THREE.Vector3, point: THREE.Vector3, seg: Seg, scale: number, upward: number, spin: number, tSec: number): boolean {
  const mag = J.length();
  if (mag < 1e-9) return false;
  const u = Math.max(0, Math.min(1, upward));
  const dir = J.clone().divideScalar(mag).multiplyScalar(1 - u).add(v3(0, u, 0));
  if (dir.lengthSq() < 1e-10) dir.set(0, 1, 0);
  dir.normalize();
  const direct = dir.clone().multiplyScalar(mag * Math.min(1, scale));
  seg.body.applyImpulseAtPoint(plain(direct), plain(point), true);
  const M = c.segs.reduce((a, s) => a + s.mass, 0);
  if (scale > 1) {
    const dv = dir.clone().multiplyScalar((mag * (scale - 1)) / M);
    for (const sg of c.segs) sg.body.applyImpulse(plain(dv.clone().multiplyScalar(sg.mass)), true);
  }
  if (spin) {
    const flat = dir.clone().setY(0);
    tumble(c, flat.lengthSq() > 1e-8 ? v3().crossVectors(UP, flat.normalize()) : v3(1, 0, 0), spin);
  }
  return checkLaunch(c, (mag * Math.max(1, scale)) / M, tSec);
}

const RESTITUTION_GUESS = 0.25;

/** A prop struck a body part: realistic momentum if the character was still animated, plus any cartoon amplification. */
function propHitsCharacter(R: typeof RAPIER, p: Prop, c: Character, seg: Seg, unit: number, tSec: number): boolean {
  const rel = p.vel.clone().sub(seg.v);
  const closing = rel.length();
  if (closing < 1.5 / unit) return false;
  const M = c.segs.reduce((a, s) => a + s.mass, 0);
  const mp = p.type === "dynamic" ? p.body.mass() : Infinity;
  const mRed = Number.isFinite(mp) ? (mp * M) / (mp + M) : M;
  const Jreal = rel.clone().multiplyScalar(mRed * (1 + RESTITUTION_GUESS));
  const k = p.impactScale * c.impactScale;
  const point = segCentre(seg);
  let launched = false;
  if (!c.dynamic) {
    // Still following its animation: the solver treated it as immovable, so hand over to physics and deliver the hit.
    goDynamic(R, c);
    launched = launch(c, Jreal, point, seg, k, k > 1 ? 0.25 : 0, k > 1 ? Math.min(2.5, 0.2 * Math.sqrt(k)) : 0, tSec);
  } else if (k > 1) {
    // The solver already transferred the real momentum; add the extra.
    launched = launch(c, Jreal.clone().multiplyScalar(k - 1), point, seg, 1, 0.25, Math.min(2.5, 0.2 * Math.sqrt(k)), tSec);
  }
  c.hitSeg = seg;
  c.hitLocal = point.clone().sub(seg.p).applyQuaternion(seg.q.clone().invert());
  if (!launched) {
    c.damage += Jreal.length() * unit / (c.massKg * 2.5);
    c.balance = Math.max(0, c.balance - Math.min(0.45, (Jreal.length() * unit / c.massKg) * 0.25));
    if (c.behaviour === "animated") {
      const react = c.obj.ragdoll?.hitReaction ?? "stumble";
      if (react !== "animated") { setBehaviour(c, react, tSec); setPhase(c, "stagger", tSec); }
    }
  }
  return true;
}

/** A prop struck another prop: only the cartoon extra is added (the solver handles the real collision). */
function propHitsProp(a: Prop, b: Prop, unit: number): boolean {
  if (a.impactScale <= 1 || !b.dynamic) return false;
  const rel = a.vel.clone().sub(b.vel);
  if (rel.length() < 1.5 / unit) return false;
  const mb = b.body.mass();
  const ma = a.type === "dynamic" ? a.body.mass() : Infinity;
  const mRed = Number.isFinite(ma) ? (ma * mb) / (ma + mb) : mb;
  b.body.applyImpulse(plain(rel.multiplyScalar(mRed * (1 + RESTITUTION_GUESS) * (a.impactScale - 1))), true);
  return true;
}

/** Landing after a launch ends the flail and drops into a fading writhe. */
function trackAirborne(c: Character, tSec: number): void {
  const groundY = c.groundY;
  if (c.behaviour !== "flail") return;
  let low = Infinity, speed = 0;
  for (const sg of c.segs) { low = Math.min(low, sg.p.y); speed = Math.max(speed, sg.v.length()); }
  const grounded = low < groundY + 0.12 * c.height;
  if (!grounded) { c.airborneSince = tSec; return; }
  if (speed < 1.2 * c.height && tSec - c.airborneSince > 0.35 && tSec - c.behaviourSince > 0.4) {
    setBehaviour(c, "stumble", tSec);
    setPhase(c, "ground", tSec);
  }
}

/** Cartoon airborne flailing: arms windmill, legs bicycle, trunk loosely held. */
function flail(c: Character, tSec: number, S: number): void {
  const seg = (id: SegmentId) => c.byId.get(id)!;
  const pelvis = seg("pelvis");
  const up = pelvis.axisLocal.clone().applyQuaternion(pelvis.q).normalize();
  const fwd = c.facingLocal.clone().applyQuaternion(pelvis.q);
  fwd.addScaledVector(up, -fwd.dot(up)).normalize();
  const right = v3().crossVectors(fwd, up).normalize();
  const s = 0.75 * S;
  for (const [ua, fa, k] of [["upperArmL", "foreArmL", 0], ["upperArmR", "foreArmR", 1]] as const) {
    const sgn = k ? 1 : -1;
    const a = 2 * Math.PI * (2.1 + 0.3 * noise(c.seed + k, tSec * 0.5)) * tSec + k * Math.PI;
    const arm = right.clone().multiplyScalar(0.55 * sgn).add(up.clone().multiplyScalar(Math.cos(a))).add(fwd.clone().multiplyScalar(Math.sin(a)));
    pdDir(seg(ua), arm, 8, s);
    const b = a + 0.7;
    pdDir(seg(fa), right.clone().multiplyScalar(0.4 * sgn).add(up.clone().multiplyScalar(Math.cos(b))).add(fwd.clone().multiplyScalar(Math.sin(b))), 8, 0.8 * s);
  }
  for (const [th, sh, k] of [["thighL", "shinL", 0], ["thighR", "shinR", 1]] as const) {
    const b = 2 * Math.PI * 1.7 * tSec + k * Math.PI + noise(c.seed + 4 + k, tSec) * 0.6;
    const thigh = up.clone().multiplyScalar(-(0.75 + 0.25 * Math.cos(b))).add(fwd.clone().multiplyScalar(0.25 + 0.55 * Math.sin(b))).add(right.clone().multiplyScalar((k ? 1 : -1) * 0.15));
    pdDir(seg(th), thigh, 7, s);
    const knee = 0.35 + 0.35 * (0.5 + 0.5 * Math.sin(b + 1.2));
    pdDir(seg(sh), thigh.clone().normalize().multiplyScalar(1 - knee).add(up.clone().multiplyScalar(-knee)).sub(fwd.clone().multiplyScalar(0.3 * knee)), 7, s);
  }
  for (const id of ["abdomen", "chest", "head"] as SegmentId[]) pdRel(seg(id), seg(id).restRel, 5, 0.3 * S);
}

function segForBone(c: Character, bone?: string): Seg | null {
  if (!bone) return null;
  let o: THREE.Object3D | null | undefined = c.root.getObjectByName(bone);
  if (!o) {
    const want = bone.toLowerCase();
    c.root.traverse((x) => { if (!o && x.name.toLowerCase().includes(want)) o = x; });
  }
  for (let n = o ?? null; n; n = n.parent) { const s = c.boneToSeg.get(n.name); if (s) return s; }
  return null;
}

/* ------------------------------ muscle control ------------------------------ */

/**
 * PD gains for a joint. With a reaction torque on the parent, the relative
 * rotation sees the reduced inertia of the pair, which keeps light parents
 * (pelvis, hands) stable under strong muscles.
 */
function gains(s: Seg, freqHz: number, strength: number, reaction = true): { kp: number; kd: number } {
  const w = 2 * Math.PI * freqHz * Math.sqrt(Math.max(0, strength));
  const I = reaction && s.parent ? (s.inertia * s.parent.inertia) / (s.inertia + s.parent.inertia) : s.inertia;
  return { kp: I * w * w, kd: 2 * I * w };
}

function applyTorque(s: Seg, tau: THREE.Vector3, withReaction: boolean): void {
  const cap = s.mass * 9.81 * Math.max(s.length, 0.05) * 6 + 1e-6;
  const m = tau.length();
  if (m > cap * 40) tau.multiplyScalar((cap * 40) / m);
  s.body.addTorque(plain(tau), true);
  if (withReaction && s.parent) s.parent.body.addTorque(plain(tau.clone().negate()), true);
}

/** Drive child orientation relative to its parent. */
function pdRel(s: Seg, rel: THREE.Quaternion, freq: number, strength: number): void {
  if (!s.parent || strength <= 0) return;
  const { kp, kd } = gains(s, freq, strength);
  const target = s.parent.q.clone().multiply(rel);
  const tau = rotErr(target, s.q).multiplyScalar(kp).sub(s.w.clone().sub(s.parent.w).multiplyScalar(kd));
  applyTorque(s, tau, true);
}

/** Point a segment's axis along a world direction (twist left free). */
function pdDir(s: Seg, dir: THREE.Vector3, freq: number, strength: number, external = false): void {
  if (strength <= 0) return;
  const { kp, kd } = gains(s, freq, strength, !external);
  const cur = s.axisLocal.clone().applyQuaternion(s.q);
  const rel = s.parent && !external ? s.w.clone().sub(s.parent.w) : s.w.clone();
  // Damp only swing (perpendicular to the axis) so twist stays loose.
  const swingW = rel.clone().sub(cur.clone().multiplyScalar(rel.dot(cur)));
  const tau = dirErr(cur, dir.clone().normalize()).multiplyScalar(kp).sub(swingW.multiplyScalar(kd));
  applyTorque(s, tau, !external);
}

/**
 * Joint limits as velocity-level corrections (stable at any stiffness): when a
 * joint is past its limit, the child's angular velocity is changed so it stops
 * moving further out and returns at a rate proportional to the excess.
 */
function enforceLimits(c: Character): void {
  const BETA = 0.08;
  const MAXV = 1.5; // rad/s: return speed cap (bigger values pump energy into contacts)
  for (const s of c.segs) {
    const P = s.parent;
    if (!P) continue;
    const cur = s.axisLocal.clone().applyQuaternion(s.q);
    const relW = s.w.clone().sub(P.w);
    const delta = v3();
    const push = (axis: THREE.Vector3, wantRaw: number) => {
      const want = Math.min(MAXV, wantRaw);
      const now = relW.dot(axis);
      if (now < want) delta.addScaledVector(axis, want - now);
    };
    if (s.spec.joint === "hinge" && s.hingeParent) {
      const h = s.hingeParent.clone().applyQuaternion(P.q);
      const pa = P.axisLocal.clone().applyQuaternion(P.q);
      const theta = Math.atan2(v3().crossVectors(pa, cur).dot(h), pa.dot(cur));
      const max = (s.spec.limitDeg * Math.PI) / 180;
      const slack = 0.03;
      if (theta < -slack) push(h, (BETA * -theta) / DT);
      else if (theta > max + slack) push(h.clone().negate(), (BETA * (theta - max)) / DT);
      // Stay in the hinge plane: rotate cur away from h.
      const off = cur.dot(h);
      if (Math.abs(off) > 0.03) {
        const b = v3().crossVectors(h, cur);
        if (b.lengthSq() > 1e-10) push(b.normalize().multiplyScalar(Math.sign(off)), (BETA * Math.abs(off)) / DT);
      }
    } else {
      const ref = s.refDirParent.clone().applyQuaternion(P.q);
      const ang = Math.acos(Math.min(1, Math.max(-1, ref.dot(cur))));
      const max = (s.spec.limitDeg * Math.PI) / 180;
      if (ang > max + 0.03) {
        const axis = v3().crossVectors(cur, ref);
        if (axis.lengthSq() > 1e-10) push(axis.normalize(), (BETA * (ang - max)) / DT);
      }
    }
    if (delta.lengthSq() > 0) {
      // Split the correction by inertia so angular momentum is conserved.
      const share = P.inertia / (P.inertia + s.inertia);
      s.w.addScaledVector(delta, share);
      P.w.addScaledVector(delta, -(1 - share));
      s.body.setAngvel(plain(s.w), true);
      P.body.setAngvel(plain(P.w), true);
    }
  }
}

function com(c: Character): { p: THREE.Vector3; v: THREE.Vector3; m: number } {
  const p = v3(), v = v3();
  let m = 0;
  for (const s of c.segs) {
    const centre = s.p.clone().add(s.axisLocal.clone().applyQuaternion(s.q).multiplyScalar(s.length / 2));
    p.addScaledVector(centre, s.mass);
    v.addScaledVector(s.v, s.mass);
    m += s.mass;
  }
  return { p: p.divideScalar(m), v: v.divideScalar(m), m };
}

function control(c: Character, tSec: number, groundAt: GroundQuery, g: number, unit: number, graph: SimGraph): void {
  const base = Math.max(0, Math.min(1, evaluate(c.obj.ragdoll!.strength, Math.round(tSec * FLICKS_PER_SECOND))));
  const S = (c.behaviourStrength ?? 1) * base;
  const seg = (id: SegmentId) => c.byId.get(id)!;
  const pelvis = seg("pelvis");
  const facing = c.facingLocal.clone().applyQuaternion(pelvis.q); facing.y = 0;
  if (facing.lengthSq() < 1e-8) facing.set(0, 0, 1);
  facing.normalize();
  const side = v3().crossVectors(facing, UP).normalize(); // character's right
  const h = c.height;

  switch (c.behaviour) {
    case "animated": {
      for (const s of c.segs) {
        if (!s.parent) continue;
        const pb = boneWorld(c, s.parent), cb = boneWorld(c, s);
        if (!pb || !cb) continue;
        pdRel(s, pb.q.clone().invert().multiply(cb.q), s.spec.id.startsWith("thigh") || s.spec.id.startsWith("shin") ? 9 : 7, S);
      }
      // Root follows the animation (balance assist) so the body carries its own weight.
      const rb = boneWorld(c, pelvis);
      if (rb) {
        // A whole-body "hand of god" spread by mass (stable: each part gets the
        // acceleration it would need), tracking the animated pelvis.
        const w = 2 * Math.PI * 4 * Math.sqrt(S);
        const err = rb.p.clone().sub(pelvis.p);
        for (const sg of c.segs) {
          const F = err.clone().multiplyScalar(sg.mass * w * w).sub(sg.v.clone().multiplyScalar(2 * sg.mass * w));
          F.y += sg.mass * g * S;
          sg.body.addForce(plain(F), true);
        }
        const I = pelvis.inertia;
        const tau = rotErr(rb.q, pelvis.q).multiplyScalar(I * w * w).sub(pelvis.w.clone().multiplyScalar(2 * I * w));
        pelvis.body.addTorque(plain(tau), true);
      }
      break;
    }
    case "relax":
      // Limp: no muscle drive, only joint limits and damping.
      break;
    case "protectHead":
      protectHead(c, facing, side, S);
      for (const id of ["abdomen", "chest", "head", "thighL", "shinL", "footL", "thighR", "shinR", "footR"] as SegmentId[]) pdRel(seg(id), seg(id).restRel, 6, 0.4 * S);
      break;
    case "writhe":
      writhe(c, tSec, facing, side, S);
      break;
    case "brace":
      brace(c, facing, side, S);
      break;
    case "flail":
      flail(c, tSec, S);
      break;
    default:
      stumble(c, tSec, groundAt, g, facing, side, S);
  }
  enforceLimits(c);
  void unit; void graph;
}

function brace(c: Character, facing: THREE.Vector3, side: THREE.Vector3, S: number): void {
  const seg = (id: SegmentId) => c.byId.get(id)!;
  const { v } = com(c);
  const fall = v.clone().setY(0);
  if (fall.lengthSq() < 0.04) {
    // Not moving much: fall the way the trunk leans.
    fall.copy(seg("chest").axisLocal.clone().applyQuaternion(seg("chest").q)).setY(0);
  }
  if (fall.lengthSq() < 1e-6) fall.copy(facing);
  fall.normalize();
  const down = v3(0, -1, 0);
  for (const [ua, fa, sgn] of [["upperArmL", "foreArmL", -1], ["upperArmR", "foreArmR", 1]] as const) {
    pdDir(seg(ua), fall.clone().multiplyScalar(0.85).add(down.clone().multiplyScalar(0.55)).add(side.clone().multiplyScalar(0.3 * sgn)), 8, 0.75 * S);
    pdDir(seg(fa), fall.clone().multiplyScalar(0.7).add(down.clone().multiplyScalar(0.7)), 8, 0.7 * S);
  }
  // Chin tucks when going backwards, lifts when going forwards.
  pdRel(seg("head"), seg("head").restRel, 6, 0.5 * S);
  for (const id of ["abdomen", "chest"] as SegmentId[]) pdRel(seg(id), seg(id).restRel, 5, 0.35 * S);
  for (const id of ["thighL", "shinL", "footL", "thighR", "shinR", "footR"] as SegmentId[]) pdRel(seg(id), seg(id).restRel, 5, 0.2 * S);
}

function protectHead(c: Character, facing: THREE.Vector3, side: THREE.Vector3, S: number): void {
  const seg = (id: SegmentId) => c.byId.get(id)!;
  const head = seg("head");
  const headTop = head.p.clone().add(head.axisLocal.clone().applyQuaternion(head.q).multiplyScalar(head.length * 0.5));
  for (const [ua, fa, sgn] of [["upperArmL", "foreArmL", -1], ["upperArmR", "foreArmR", 1]] as const) {
    pdDir(seg(ua), facing.clone().multiplyScalar(0.6).add(UP.clone().multiplyScalar(0.55)).add(side.clone().multiplyScalar(0.35 * sgn)), 9, 0.8 * S);
    const f = seg(fa);
    pdDir(f, headTop.clone().sub(f.p), 9, 0.8 * S);
  }
}

function writhe(c: Character, tSec: number, facing: THREE.Vector3, side: THREE.Vector3, S: number): void {
  const seg = (id: SegmentId) => c.byId.get(id)!;
  const age = tSec - c.phaseSince;
  // Strong at first, fading toward stillness over ~8 s.
  const life = c.behaviour === "writhe" ? 1 : Math.max(0.12, 1 - age / 8);
  const s = 0.7 * S * life;
  const pelvis = seg("pelvis");
  const bodyUp = pelvis.axisLocal.clone().applyQuaternion(pelvis.q).normalize(); // towards the spine
  const t = tSec;
  // Knees drawn up, alternating; hips flexing toward the chest.
  for (const [th, sh, k] of [["thighL", "shinL", 0], ["thighR", "shinR", 1]] as const) {
    const flex = 0.55 + 0.35 * noise(c.seed + k * 3.1, t * 1.3);
    const thighDir = bodyUp.clone().negate().multiplyScalar(1 - flex).add(facing.clone().multiplyScalar(flex)).add(side.clone().multiplyScalar((k ? 1 : -1) * 0.15)).normalize();
    pdDir(seg(th), thighDir, 7, s);
    const knee = 0.6 + 0.4 * noise(c.seed + k * 5.7, t * 1.1);
    pdDir(seg(sh), thighDir.clone().multiplyScalar(1 - knee).add(bodyUp.clone().negate().multiplyScalar(knee)).normalize(), 7, s);
  }
  // Hands clutch the wound (or the stomach).
  const target = c.hitSeg && c.hitLocal ? c.hitSeg.p.clone().add(c.hitLocal.clone().applyQuaternion(c.hitSeg.q)) : seg("abdomen").p.clone();
  for (const [ua, fa, k] of [["upperArmL", "foreArmL", 0], ["upperArmR", "foreArmR", 1]] as const) {
    const u = seg(ua), f = seg(fa);
    const reach = target.clone().add(v3(noise(c.seed + k, t * 2) * 0.05 * c.height, 0, noise(c.seed + k + 9, t * 2) * 0.05 * c.height));
    pdDir(u, reach.clone().sub(u.p), 6, s * 0.9);
    pdDir(f, reach.clone().sub(f.p), 6, s * 0.9);
  }
  // Curling and rolling the trunk, lifting the head.
  for (const [id, amp] of [["abdomen", 0.25], ["chest", 0.2], ["head", 0.35]] as const) {
    const sg = seg(id);
    const wob = new THREE.Quaternion().setFromEuler(new THREE.Euler(amp * (0.5 + noise(c.seed + amp, t * 0.9)), amp * noise(c.seed + amp * 7, t * 0.7), amp * noise(c.seed + amp * 3, t * 1.2)));
    pdRel(sg, sg.restRel.clone().multiply(wob), 5, s);
  }
}

function stumble(c: Character, tSec: number, groundAt: GroundQuery, g: number, facing: THREE.Vector3, side: THREE.Vector3, S: number): void {
  const groundY = c.groundY;
  const seg = (id: SegmentId) => c.byId.get(id)!;
  const trace = (globalThis as { __physTrace?: (s: string) => void }).__physTrace;
  if (trace && Math.round(tSec * 240) % 12 === 0) {
    const ch = seg("chest"), pv = seg("pelvis");
    const ax = ch.axisLocal.clone().applyQuaternion(ch.q);
    trace(`${tSec.toFixed(2)} ${c.phase} bal=${c.balance.toFixed(2)} tilt=${(Math.acos(Math.min(1, ax.y)) * 57.3).toFixed(0)} pelvisH=${(pv.p.y - groundY).toFixed(2)} v=${com(c).v.toArray().map((x) => x.toFixed(2))} swing=${c.swing ? c.swing.leg : "-"}`);
  }
  const h = c.height;
  const pelvis = seg("pelvis"), chest = seg("chest");
  const { p: cp0, v: cv, m: M } = com(c);
  const pelvisH = pelvis.p.y - groundY;
  const chestAxis = chest.axisLocal.clone().applyQuaternion(chest.q).normalize();
  const tilt = Math.acos(Math.min(1, Math.max(-1, chestAxis.dot(UP))));
  const decays = c.behaviour === "stumble" ? 0.12 + 0.25 * Math.min(2, c.damage) : c.behaviour === "stagger" ? 0.05 : 0;

  if (c.phase === "stagger") {
    c.balance = Math.max(0, c.balance - decays * DT);
    const collapse = tilt > 1.05 || pelvisH < 0.5 * c.pelvisHeight0 || (decays > 0 && c.balance < 0.15);
    if (collapse) setPhase(c, "fall", tSec);
  }
  if (c.phase === "fall") {
    brace(c, facing, side, Math.max(0.5, S));
    const slow = cv.length() < 0.8 / Math.max(1e-6, 1);
    if (pelvisH < 0.38 * c.pelvisHeight0 && slow) { if (c.lowSince < 0) c.lowSince = tSec; }
    else c.lowSince = -1;
    if ((c.lowSince >= 0 && tSec - c.lowSince > 0.25) || tSec - c.phaseSince > 2.5) setPhase(c, "ground", tSec);
    return;
  }
  if (c.phase === "ground") {
    if (c.behaviour === "balance" || c.behaviour === "stagger" || c.behaviour === "stumble") writhe(c, tSec, facing, side, S);
    return;
  }

  // ---- Stagger: hunched, quick catch steps toward the capture point ----
  const bal = c.balance * S;
  const legs = [c.legWeak[0], c.legWeak[1]];
  const feet = [seg("footL"), seg("footR")];
  // Ground under each foot and under the capture point: stairs, roofs and slopes, not one flat plane.
  const footGround = feet.map((f) => groundAt(f.p.x, f.p.y + 0.25 * h, f.p.z));
  const grounded = feet.map((f, k) => f.p.y - footGround[k]! < 0.09 * h);
  const vxz = cv.clone().setY(0);
  const hCom = Math.max(0.2 * h, cp0.y - groundY);
  const capture = cp0.clone().setY(groundY).add(vxz.clone().multiplyScalar(Math.sqrt(hCom / g) * 1.15));
  capture.y = groundAt(capture.x, cp0.y, capture.z);

  // Trunk: hunched forward and leaning into the motion; assist scales with balance.
  const lean = UP.clone().add(facing.clone().multiplyScalar(0.45)).add(vxz.clone().multiplyScalar(0.12)).normalize();
  pdDir(pelvis, UP.clone().add(vxz.clone().multiplyScalar(0.08)).normalize(), 5, 0.8 * bal, true);
  pdDir(chest, lean, 5, 0.65 * bal, true);
  pdRel(seg("abdomen"), seg("abdomen").restRel, 6, 0.6 * bal);
  pdRel(seg("head"), seg("head").restRel, 6, 0.5 * Math.max(0.3, bal));

  // Legs carry the weight while a foot is down (weak legs sag).
  if (grounded[0] || grounded[1]) {
    const support = (grounded[0] ? legs[0]! : 0) + (grounded[1] ? legs[1]! : 0);
    const k = Math.min(1, support / (grounded[0] && grounded[1] ? 2 : 1));
    // Spread over the trunk by mass so no single small body gets a huge acceleration.
    const trunk = ["pelvis", "abdomen", "chest", "head"].map((id) => seg(id as SegmentId));
    const mt = trunk.reduce((a, t) => a + t.mass, 0);
    // Legs hold the body up until balance is nearly gone (then it sags and buckles).
    const hold = (0.82 + 0.15 * bal) * Math.min(1, c.balance / 0.25) * S;
    const F = v3(0, M * g * hold * k - M * 5 * cv.y * hold, 0);
    F.add(vxz.clone().multiplyScalar(-M * 0.45 * hold));
    for (const t of trunk) t.body.addForce(plain(F.clone().multiplyScalar(t.mass / mt)), true);
  }

  // Step planning.
  if (!c.swing) {
    const dist = [feet[0]!.p.clone().setY(footGround[0]!).distanceTo(capture), feet[1]!.p.clone().setY(footGround[1]!).distanceTo(capture)];
    // Alternate feet: the leg that didn't just step swings next (if the other is down).
    let leg: 0 | 1 = dist[0]! < dist[1]! ? 1 : 0;
    if (c.lastSwing !== null && grounded[c.lastSwing]) leg = (1 - c.lastSwing) as 0 | 1;
    const stanceIdx = 1 - leg;
    const need = Math.min(dist[0]!, dist[1]!) > 0.11 * h || vxz.length() > 0.45;
    if (need && grounded[stanceIdx]) {
      const stance = feet[stanceIdx]!.p.clone().setY(footGround[stanceIdx]!);
      const lateral = side.clone().multiplyScalar((leg ? 1 : -1) * 0.09 * h);
      let to = capture.clone().add(lateral);
      const maxStep = 0.5 * h * Math.max(0.4, legs[leg]!);
      if (to.distanceTo(stance) > maxStep) to = stance.clone().add(to.clone().sub(stance).setLength(maxStep));
      to.y = groundAt(to.x, Math.max(cp0.y, stance.y + 0.25 * h), to.z);
      c.swing = { leg, t0: tSec, dur: 0.18 + 0.1 * (1 - c.balance), from: feet[leg]!.p.clone().setY(footGround[leg]!), to };
      c.lastSwing = leg;
    }
  }
  const legIds: [SegmentId, SegmentId, SegmentId][] = [["thighL", "shinL", "footL"], ["thighR", "shinR", "footR"]];
  for (let L = 0; L < 2; L++) {
    const [thId, shId, ftId] = legIds[L]!;
    const th = seg(thId), sh = seg(shId), ft = seg(ftId);
    const hip = th.p.clone();
    const footLift = 0.02 * h;
    let target: THREE.Vector3;
    let strength: number;
    if (c.swing && c.swing.leg === L) {
      const s = Math.min(1, (tSec - c.swing.t0) / c.swing.dur);
      const e = s * s * (3 - 2 * s);
      target = c.swing.from.clone().lerp(c.swing.to, e);
      // Stepping up onto a stair or kerb: the arc also clears the rise.
      const rise = Math.max(0, c.swing.to.y - c.swing.from.y);
      target.y = c.swing.from.y + (c.swing.to.y - c.swing.from.y) * e + footLift + Math.sin(Math.PI * s) * (0.1 * h + rise);
      strength = (0.9 * bal + 0.1) * legs[L]!;
      if (s >= 1) c.swing = null;
    } else {
      target = ft.p.clone();
      target.y = Math.max(footGround[L]! + footLift, Math.min(target.y, footGround[L]! + 0.05 * h));
      strength = bal * legs[L]!;
    }
    const ik = twoBoneIK(hip, target, th.length, sh.length, facing.clone().add(UP.clone().multiplyScalar(0.1)));
    pdDir(th, ik.upper, 10, strength);
    pdDir(sh, ik.lower, 10, strength);
    pdRel(ft, ft.restRel, 6, 0.5 * strength);
  }

  // Arms: the near hand clutches a torso wound; otherwise both reach out for balance.
  const wound = c.hitSeg && ["pelvis", "abdomen", "chest"].includes(c.hitSeg.spec.id) && c.hitLocal
    ? c.hitSeg.p.clone().add(c.hitLocal.clone().applyQuaternion(c.hitSeg.q)) : null;
  const woundSide = wound ? (wound.clone().sub(pelvis.p).dot(side) > 0 ? 1 : 0) : -1;
  for (const [ua, fa, k] of [["upperArmL", "foreArmL", 0], ["upperArmR", "foreArmR", 1]] as const) {
    const u = seg(ua), f = seg(fa);
    if (wound && k === woundSide) {
      pdDir(u, wound.clone().sub(u.p), 8, 0.7);
      pdDir(f, wound.clone().sub(f.p), 8, 0.7);
    } else {
      const jitter = noise(c.seed + k * 4.2, tSec * 3) * 0.35;
      const out = side.clone().multiplyScalar(k ? 0.65 : -0.65).add(UP.clone().multiplyScalar(-0.45 + jitter)).add(facing.clone().multiplyScalar(0.35 + vxz.dot(facing) * 0.1));
      pdDir(u, out, 7, 0.55);
      pdDir(f, out.clone().add(facing.clone().multiplyScalar(0.4)), 7, 0.45);
    }
  }
}
