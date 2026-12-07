/**
 * Pull-and-push posing (inverse kinematics) on a live skeleton. Dragging a joint moves it to the
 * target by *rotating* the bones above it, never stretching them; when the limb can't reach, the
 * next part of the body joins in (fingers → hand and arm → spine → whole body), and as a last
 * resort the hips travel, the way a real body gets pulled along. Feet stay pinned to where they
 * were unless you're dragging one.
 *
 * FABRIK (Aristidou & Lasenby 2011) solves joint positions with fixed segment lengths; each bone
 * is then turned by the smallest rotation that points it at its solved child, starting from the
 * current pose, so elbows and knees keep bending the way they already bend.
 */
import * as THREE from "three";

const isBone = (o: THREE.Object3D | null | undefined): o is THREE.Bone => !!o && (o as THREE.Bone).isBone;
const boneKids = (b: THREE.Object3D) => b.children.filter(isBone);
/** Foot/ankle bones (LeftFoot, foot_l, J_Bip_L_Foot…), not toes or end bones. */
const isFoot = (name: string) => /(foot|ankle)/i.test(name) && !/(toe|end|ball|nub|tip|finger|index|thumb)/i.test(name);

export interface DragState {
  /** World position of each pinned foot (and its orientation) at drag start. */
  pins: Map<THREE.Bone, { p: THREE.Vector3; q: THREE.Quaternion }>;
  hips: THREE.Bone;
  /** Local rotations at drag start: torso and upper-limb bones may only turn so far from these. */
  start: Map<THREE.Bone, THREE.Quaternion>;
  hipsStart: THREE.Vector3;
}

/** Topmost bone of the skeleton that `b` belongs to. */
export function skeletonRoot(b: THREE.Bone): THREE.Bone {
  let r = b; while (isBone(r.parent)) r = r.parent; return r;
}

export function beginDrag(bone: THREE.Bone, opts: { pinFeet?: boolean } = {}): DragState {
  const hips = skeletonRoot(bone);
  hips.updateMatrixWorld(true);
  const pins = new Map<THREE.Bone, { p: THREE.Vector3; q: THREE.Quaternion }>();
  hips.traverse((o) => {
    if (opts.pinFeet === false || !isBone(o) || !isFoot(o.name)) return;
    // Don't pin the foot being dragged, or any foot below the dragged bone.
    let x: THREE.Object3D | null = o; while (x) { if (x === bone) return; x = x.parent; }
    pins.set(o, { p: o.getWorldPosition(new THREE.Vector3()), q: o.getWorldQuaternion(new THREE.Quaternion()) });
  });
  const start = new Map<THREE.Bone, THREE.Quaternion>();
  hips.traverse((o) => { if (isBone(o)) start.set(o, o.quaternion.clone()); });
  return { pins, hips, start, hipsStart: wpOf(hips) };
}
const wpOf = (o: THREE.Object3D) => { o.updateMatrixWorld(true); return o.getWorldPosition(new THREE.Vector3()); };

const wp = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

/** FABRIK on joint positions (first joint fixed). Lengths are preserved exactly. */
export function fabrik(J: THREE.Vector3[], target: THREE.Vector3, iterations = 60, tol = 1e-6): void {
  const n = J.length; if (n < 2) return;
  const L = J.slice(1).map((p, i) => p.distanceTo(J[i]!));
  const base = J[0]!.clone();
  const total = L.reduce((a, b) => a + b, 0);
  if (base.distanceTo(target) >= total) {
    const dir = target.clone().sub(base).normalize();
    for (let i = 1; i < n; i++) J[i]!.copy(J[i - 1]!).addScaledVector(dir, L[i - 1]!);
    return;
  }
  for (let it = 0; it < iterations; it++) {
    J[n - 1]!.copy(target);
    for (let i = n - 2; i >= 0; i--) { const d = J[i]!.clone().sub(J[i + 1]!).normalize(); J[i]!.copy(J[i + 1]!).addScaledVector(d, L[i]!); }
    J[0]!.copy(base);
    for (let i = 1; i < n; i++) { const d = J[i]!.clone().sub(J[i - 1]!).normalize(); J[i]!.copy(J[i - 1]!).addScaledVector(d, L[i - 1]!); }
    if (J[n - 1]!.distanceTo(target) < tol) break;
  }
}

/** Point each bone in `chain` (top first) at the solved position of the next joint. */
function aimChain(chain: THREE.Bone[], joints: THREE.Vector3[], effector: THREE.Object3D): void {
  for (let i = 0; i < chain.length; i++) {
    const b = chain[i]!; const next = i + 1 < chain.length ? chain[i + 1]! : effector;
    b.updateMatrixWorld(true);
    const cur = wp(next).sub(wp(b)); const want = joints[i + 1]!.clone().sub(joints[i]!);
    if (cur.lengthSq() < 1e-12 || want.lengthSq() < 1e-12) continue;
    const q = new THREE.Quaternion().setFromUnitVectors(cur.normalize(), want.normalize());
    const world = b.getWorldQuaternion(new THREE.Quaternion());
    const parentWorld = b.parent ? b.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
    b.quaternion.copy(parentWorld.invert().multiply(q.multiply(world)));
    b.updateMatrixWorld(true);
  }
}

/** Move a bone's head (world space) to `p` by moving the bone itself (used for the hips). */
function translateTo(b: THREE.Bone, p: THREE.Vector3): void {
  const local = b.parent ? b.parent.worldToLocal(p.clone()) : p.clone();
  b.position.copy(local); b.updateMatrixWorld(true);
}

/** How far (degrees from the drag's start) a bone that isn't part of the dragged limb may turn. */
const SUPPORT_LIMIT = 28;

/**
 * Bend supporting bones (spine, or hand/arm for a finger) a little at a time toward bringing the
 * dragged joint to the target (cyclic coordinate descent), each within SUPPORT_LIMIT of where it
 * started, so the torso leans and twists rather than folding.
 */
function bendSupport(chain: THREE.Bone[], effector: THREE.Bone, target: THREE.Vector3, st: DragState, changed: Set<THREE.Bone>): void {
  for (let it = 0; it < 8; it++) {
    for (const b of chain) { // nearest the limb first
      const head = wp(b); const e = wp(effector).sub(head), t = target.clone().sub(head);
      if (e.lengthSq() < 1e-12 || t.lengthSq() < 1e-12) continue;
      const q = new THREE.Quaternion().setFromUnitVectors(e.normalize(), t.normalize());
      const world = b.getWorldQuaternion(new THREE.Quaternion()); const parentWorld = b.parent ? b.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
      // Take a share of the turn, then clamp to the limit from the start pose.
      const step = new THREE.Quaternion().slerp(q, 0.5);
      const next = parentWorld.clone().invert().multiply(step.multiply(world));
      const s0 = st.start.get(b) ?? b.quaternion; const ang = s0.angleTo(next) / (Math.PI / 180);
      b.quaternion.copy(ang > SUPPORT_LIMIT ? s0.clone().slerp(next, SUPPORT_LIMIT / ang) : next);
      b.updateMatrixWorld(true); changed.add(b);
    }
  }
}

/** Longest a two-or-more-bone leg can reach (thigh head to foot head). */
function legReach(foot: THREE.Bone): { top: THREE.Bone; reach: number } | null {
  const shin = foot.parent, thigh = shin?.parent; if (!isBone(shin) || !isBone(thigh)) return null;
  return { top: thigh, reach: wp(shin).distanceTo(wp(thigh)) + wp(foot).distanceTo(wp(shin)) };
}

/**
 * Pull the hips (whole body) by up to `want` (world delta), only as far as the pinned feet can
 * still be reached; dropping the hips (bending the knees) is tried too, so reaching down or far
 * crouches the way a person would. With `score`, the best candidate is the one that brings the
 * limb closest to its target.
 */
function pullHips(st: DragState, want: THREE.Vector3, score?: (delta: THREE.Vector3) => number): boolean {
  const hips = st.hips; const from = wp(hips);
  const legs = [...st.pins].map(([foot, pin]) => ({ L: legReach(foot), pin })).filter((x) => x.L);
  const fits = (d: THREE.Vector3) => legs.every(({ L, pin }) => {
    const top = wp(L!.top); const now = top.distanceTo(pin.p), next = top.add(d).distanceTo(pin.p);
    return next <= Math.max(L!.reach * 0.995, now + 1e-9) || next <= now;
  });
  const maxAlong = (dir: THREE.Vector3, extra: THREE.Vector3) => {
    if (!fits(extra)) return -1;
    if (fits(dir.clone().add(extra))) return 1;
    let lo = 0, hi = 1; for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; if (fits(dir.clone().multiplyScalar(m).add(extra))) lo = m; else hi = m; }
    return lo;
  };
  const legLen = Math.max(...legs.map((l) => l.L!.reach), 0);
  let best: THREE.Vector3 | null = null, bestScore = score ? score(new THREE.Vector3()) : 0;
  for (const drop of [0, 0.08, 0.16, 0.24, 0.32, 0.4]) {
    const extra = new THREE.Vector3(0, -drop * legLen, 0);
    if (want.y < 0) extra.y = Math.min(extra.y, 0); // reaching down already lowers
    const f = maxAlong(want, extra); if (f < 0) continue;
    const d = want.clone().multiplyScalar(f).add(extra);
    const sc = score ? score(d) : -f + drop * 0.01;
    if (best === null || sc < bestScore - 1e-6) { best = d; bestScore = sc; }
    if (!score && f >= 1) break;
  }
  if (!best || best.lengthSq() < 1e-12) return false;
  translateTo(hips, from.add(best)); return true;
}

/**
 * Drag `bone`'s joint to `target` (world). The limb solves first; if it can't reach, the bones
 * supporting it bend a little; if that's still not enough the hips are pulled along as far as the
 * pinned feet allow. Returns the bones whose rotation changed and whether the hips moved.
 */
export function dragJoint(bone: THREE.Bone, target: THREE.Vector3, st: DragState): { changed: Set<THREE.Bone>; hipsMoved: boolean } {
  const changed = new Set<THREE.Bone>(); let hipsMoved = false;
  const hips = st.hips;
  if (bone === hips) {
    hipsMoved = pullHips(st, target.clone().sub(wp(hips)));
  } else {
    // Ancestors, nearest first, and the branch points (bones with several bone children).
    const anc: THREE.Bone[] = []; let x: THREE.Object3D | null = bone.parent;
    while (isBone(x)) { anc.push(x); if (x === hips) break; x = x.parent; }
    const branch = anc.findIndex((b, i) => i > 0 && (boneKids(b).length > 1 || b === hips));
    const limb = anc.slice(0, branch > 0 ? branch : anc.length).filter((b) => b !== hips).reverse();
    const nextBranch = branch > 0 ? anc.findIndex((b, i) => i > branch && (boneKids(b).length > 1 || b === hips)) : -1;
    const support = branch > 0 ? anc.slice(branch, nextBranch > 0 ? nextBranch : anc.length).filter((b) => b !== hips) : [];
    const solveLimb = () => {
      if (!limb.length) return Infinity;
      const J = [...limb.map(wp), wp(bone)]; fabrik(J, target); aimChain(limb, J, bone); for (const b of limb) changed.add(b);
      return wp(bone).distanceTo(target);
    };
    const reach = () => { const J = [...limb.map(wp), wp(bone)]; return { d: J[0]!.distanceTo(target), L: J.slice(1).reduce((a, p, i) => a + p.distanceTo(J[i]!), 0) }; };
    let r = reach();
    if (r.d > r.L * 0.999 && support.length) { bendSupport(support, bone, target, st, changed); r = reach(); }
    if (r.d > r.L * 0.999 && limb.length) {
      // Pull the body along so the limb root comes within reach.
      const root = wp(limb[0]!); const dir = target.clone().sub(root); const need = dir.length() - r.L * 0.98;
      if (need > 0) hipsMoved = pullHips(st, dir.normalize().multiplyScalar(need), (d) => Math.max(0, root.clone().add(d).distanceTo(target) - r.L * 0.98));
    }
    if (!limb.length && anc[0]) { const b = anc[0]; const J = [wp(b), wp(bone)]; fabrik(J, target); aimChain([b], J, bone); changed.add(b); }
    else solveLimb();
  }
  if (hipsMoved) for (const [foot, pin] of st.pins) pinFoot(foot, pin, changed);
  return { changed, hipsMoved };
}

/** Keep a foot where it was: two-bone leg chain to the pin, foot orientation restored. */
function pinFoot(foot: THREE.Bone, pin: { p: THREE.Vector3; q: THREE.Quaternion }, changed: Set<THREE.Bone>): void {
  const shin = foot.parent, thigh = shin?.parent;
  if (!isBone(shin) || !isBone(thigh)) return;
  const chain = [thigh, shin]; const J = [wp(thigh), wp(shin), wp(foot)];
  fabrik(J, pin.p); aimChain(chain, J, foot); changed.add(thigh); changed.add(shin);
  const parentWorld = shin.getWorldQuaternion(new THREE.Quaternion());
  foot.quaternion.copy(parentWorld.invert().multiply(pin.q)); foot.updateMatrixWorld(true); changed.add(foot);
}
