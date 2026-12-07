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
import { JointLimits } from "./joint-limits";

const isBone = (o: THREE.Object3D | null | undefined): o is THREE.Bone => !!o && (o as THREE.Bone).isBone;
const boneKids = (b: THREE.Object3D) => b.children.filter(isBone);
/** Foot/ankle bones (LeftFoot, foot_l, J_Bip_L_Foot…), not toes or end bones. */
const isFoot = (name: string) => /(foot|ankle)/i.test(name) && !/(toe|end|ball|nub|tip|finger|index|thumb)/i.test(name);
/** Whether a joint is held in place while pulling: the user's choice, else feet when `pinFeet` is on. */
export const isPinned = (name: string, pinFeet: boolean, pins?: Record<string, boolean>): boolean => pins?.[name] ?? (pinFeet && isFoot(name));

export interface DragState {
  /** World position of each pinned foot (and its orientation) at drag start. */
  pins: Map<THREE.Bone, { p: THREE.Vector3; q: THREE.Quaternion }>;
  hips: THREE.Bone;
  /** Local rotations at drag start: torso and upper-limb bones may only turn so far from these. */
  start: Map<THREE.Bone, THREE.Quaternion>;
  hipsStart: THREE.Vector3;
  /** Natural joint ranges (null = free posing). */
  limits: JointLimits | null;
  /** Internal: solve the dragged limb only (no leaning, no pulling the body). */
  limbOnly?: boolean;
}

/** Topmost bone of the skeleton that `b` belongs to. */
export function skeletonRoot(b: THREE.Bone): THREE.Bone {
  let r = b; while (isBone(r.parent)) r = r.parent; return r;
}

/**
 * `pins`: per-bone pin choices by name (true = held in place, false = free), overriding the
 * default that feet are pinned when `pinFeet` is on. The dragged joint and anything below it
 * are never held.
 */
export function beginDrag(bone: THREE.Bone, opts: { pinFeet?: boolean; limits?: boolean; rest?: Map<THREE.Bone, THREE.Quaternion>; pins?: Record<string, boolean> } = {}): DragState {
  const hips = skeletonRoot(bone);
  hips.updateMatrixWorld(true);
  const pins = new Map<THREE.Bone, { p: THREE.Vector3; q: THREE.Quaternion }>();
  hips.traverse((o) => {
    if (!isBone(o) || o === hips) return;
    if (!isPinned(o.name, opts.pinFeet !== false, opts.pins)) return;
    // Don't pin the foot being dragged, or any foot below the dragged bone.
    if (o === bone) return;
    if (bone !== hips) { let x: THREE.Object3D | null = o; while (x) { if (x === bone) return; x = x.parent; } }
    pins.set(o, { p: o.getWorldPosition(new THREE.Vector3()), q: o.getWorldQuaternion(new THREE.Quaternion()) });
  });
  const start = new Map<THREE.Bone, THREE.Quaternion>();
  hips.traverse((o) => { if (isBone(o)) start.set(o, o.quaternion.clone()); });
  const limits = opts.limits === false ? null : new JointLimits(hips, opts.rest ?? start);
  return { pins, hips, start, hipsStart: wpOf(hips), limits };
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
function aimChain(chain: THREE.Bone[], joints: THREE.Vector3[], effector: THREE.Object3D, limits?: JointLimits | null): void {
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
    limits?.clamp(b);
  }
}

/**
 * Cyclic coordinate descent with joint limits: each bone (tip first) turns so the effector points
 * at the target, then is clamped to its range. Refines a FABRIK pose when limits stopped a joint,
 * so the joints that can still move make up the difference.
 */
function ccd(chain: THREE.Bone[], effector: THREE.Object3D, target: THREE.Vector3, limits: JointLimits, iterations = 40): void {
  for (let it = 0; it < iterations; it++) {
    for (let i = chain.length - 1; i >= 0; i--) {
      const b = chain[i]!; const head = wp(b); const e = wp(effector).sub(head), t = target.clone().sub(head);
      if (e.lengthSq() < 1e-14 || t.lengthSq() < 1e-14) continue;
      const q = new THREE.Quaternion().setFromUnitVectors(e.normalize(), t.normalize());
      const world = b.getWorldQuaternion(new THREE.Quaternion()); const pw = b.parent ? b.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
      b.quaternion.copy(pw.invert().multiply(q.multiply(world))); b.updateMatrixWorld(true); limits.clamp(b);
    }
    if (wp(effector).distanceTo(target) < 1e-5) break;
  }
}

/**
 * Solve `chain` so `effector` reaches `target`. With joint limits, the bend plane is chosen by
 * swivelling the FABRIK solution about the root→target line and keeping the most natural one
 * (knees and elbows fold their own way), then clamped and refined.
 */
function solveChain(chain: THREE.Bone[], effector: THREE.Object3D, target: THREE.Vector3, limits: JointLimits | null, ccdIters = 150): number {
  if (limits) for (const b of chain) limits.prebend(b);
  const J = [...chain.map(wp), wp(effector)]; fabrik(J, target);
  if (limits && J.length > 2) {
    const q0 = chain.map((b) => b.quaternion.clone());
    const restore = () => { chain.forEach((b, i) => b.quaternion.copy(q0[i]!)); chain[0]!.updateMatrixWorld(true); };
    const axis = J[J.length - 1]!.clone().sub(J[0]!); const ok = axis.lengthSq() > 1e-12; axis.normalize();
    let best = J, bestScore = Infinity;
    for (let deg = 0; ok && deg < 360; deg += 20) {
      const q = new THREE.Quaternion().setFromAxisAngle(axis, deg * Math.PI / 180);
      const Js = J.map((p, i) => (i === 0 || i === J.length - 1 ? p.clone() : p.clone().sub(J[0]!).applyQuaternion(q).add(J[0]!)));
      restore(); aimChain(chain, Js, effector, null);
      const score = chain.reduce((a, b) => a + limits.excess(b), 0) + Math.min(deg, 360 - deg) * 1e-3;
      if (score < bestScore) { bestScore = score; best = Js; }
    }
    restore(); aimChain(chain, best, effector, limits);
  } else aimChain(chain, J, effector, limits);
  if (limits && wp(effector).distanceTo(target) > 1e-5) ccd(chain, effector, target, limits, ccdIters);
  return wp(effector).distanceTo(target);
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
function bendSupport(chain: THREE.Bone[], effector: THREE.Bone, target: THREE.Vector3, st: DragState, changed: Set<THREE.Bone>, iterations = 8): void {
  for (let it = 0; it < iterations; it++) {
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
      b.updateMatrixWorld(true); st.limits?.clamp(b); changed.add(b);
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
  // With both feet planted the body can't lean past its balance: if the pull would put the centre
  // of mass outside the feet, go only as far as balance allows (as if the person stops reaching).
  const feet = [...st.pins.keys()].filter((b) => isFoot(b.name));
  if (feet.length < 2 || bone === st.hips) return dragJointRaw(bone, target, st);
  const bones: THREE.Bone[] = []; st.hips.traverse((o) => { if (isBone(o)) bones.push(o); });
  const save = () => ({ q: bones.map((b) => b.quaternion.clone()), p: st.hips.position.clone() });
  const load = (x: { q: THREE.Quaternion[]; p: THREE.Vector3 }) => { bones.forEach((b, i) => b.quaternion.copy(x.q[i]!)); st.hips.position.copy(x.p); st.hips.updateMatrixWorld(true); };
  const before = save(); const balancedBefore = balanced(st, feet);
  const from = wp(bone);
  let r = dragJointRaw(bone, target, st);
  if (!balancedBefore || balanced(st, feet)) return r;
  let lo = 0, hi = 1; const changed = new Set(r.changed); let hipsMoved = r.hipsMoved; let good = before;
  for (let i = 0; i < 10; i++) {
    const m = (lo + hi) / 2; load(before); r = dragJointRaw(bone, from.clone().lerp(target, m), st);
    r.changed.forEach((b) => changed.add(b)); hipsMoved ||= r.hipsMoved;
    if (balanced(st, feet)) { lo = m; good = save(); } else hi = m;
  }
  load(good);
  // From the furthest balanced lean, the limb alone still reaches toward the target (an arm can
  // point anywhere without tipping the body over).
  const leaned = save(); const dGood = wp(bone).distanceTo(target);
  st.limbOnly = true; r = dragJointRaw(bone, target, st); st.limbOnly = false;
  if (balanced(st, feet) && wp(bone).distanceTo(target) < dGood) r.changed.forEach((b) => changed.add(b)); else load(leaned);
  return { changed, hipsMoved };
}

/** Rough share of body mass at each joint (Dempster-style segment masses, by bone name). */
const MASS: [RegExp, number][] = [
  [/(finger|thumb|index|middle|ring|pinky|little|toe|end|nub|eye|jaw|tongue|hair)/i, 0],
  [/hips|pelvis/i, 0.14], [/spine|chest/i, 0.1], [/neck/i, 0.02], [/head/i, 0.07], [/shoulder|clavicle/i, 0.01],
  [/forearm|lowerarm/i, 0.016], [/hand/i, 0.006], [/arm/i, 0.028], [/upleg|thigh|upperleg/i, 0.1], [/leg|calf|shin/i, 0.046], [/foot/i, 0.015],
];
const massOf = (name: string) => { for (const [re, m] of MASS) if (re.test(name)) return m; return 0.01; };
/** Centre of mass (bones weighted by body mass) over the area between the feet. */
function balanced(st: DragState, feet: THREE.Bone[]): boolean {
  const c = new THREE.Vector3(); let n = 0;
  st.hips.traverse((o) => { if (isBone(o)) { const m = massOf(o.name); if (m > 0) { c.addScaledVector(wp(o), m); n += m; } } });
  if (!n) return true; c.divideScalar(n);
  // Support area: the feet (and toes) plus a margin, as a convex region in the ground plane.
  const pts: THREE.Vector2[] = [];
  for (const f of feet) { f.traverse((o) => { if (isBone(o)) { const p = wp(o); pts.push(new THREE.Vector2(p.x, p.z)); } }); }
  return insideHull(new THREE.Vector2(c.x, c.z), pts, 0.06);
}

function insideHull(p: THREE.Vector2, pts: THREE.Vector2[], margin: number): boolean {
  if (pts.length < 3) return pts.some((q) => q.distanceTo(p) < margin);
  // Convex hull (monotone chain), then the point's distance outside it.
  const s = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: THREE.Vector2[] = []; for (const q of s) { while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop(); lower.push(q); }
  const upper: THREE.Vector2[] = []; for (const q of [...s].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop(); upper.push(q); }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let inside = true, dist = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!, b = hull[(i + 1) % hull.length]!;
    if (cross(a, b, p) < 0) inside = false;
    const ab = b.clone().sub(a); const t = THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-12), 0, 1);
    dist = Math.min(dist, a.clone().addScaledVector(ab, t).distanceTo(p));
  }
  return inside || dist < margin;
}

function dragJointRaw(bone: THREE.Bone, target: THREE.Vector3, st: DragState): { changed: Set<THREE.Bone>; hipsMoved: boolean } {
  const changed = new Set<THREE.Bone>(); let hipsMoved = false;
  const hips = st.hips; const hipsFrom = wp(hips);
  if (bone === hips) {
    hipsMoved = pullHips(st, target.clone().sub(wp(hips)));
    if (hipsMoved) settleHips(st, hipsFrom, changed);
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
      // With joint limits, re-solve from the clamped pose a few times so the rest of the limb makes up for a stopped joint.
      const d = solveChain(limb, bone, target, st.limits);
      for (const b of limb) changed.add(b);
      return d;
    };
    const reach = () => { const J = [...limb.map(wp), wp(bone)]; return { d: J[0]!.distanceTo(target), L: J.slice(1).reduce((a, p, i) => a + p.distanceTo(J[i]!), 0) }; };
    let r = reach();
    if (r.d > r.L * 0.99995 && support.length && !st.limbOnly) { bendSupport(support, bone, target, st, changed); r = reach(); }
    if (r.d > r.L * 0.999 && limb.length && !st.limbOnly) {
      // Pull the body along so the limb root comes within reach.
      const root = wp(limb[0]!); const dir = target.clone().sub(root); const need = dir.length() - r.L * 0.98;
      if (need > 0) hipsMoved = pullHips(st, dir.normalize().multiplyScalar(need), (d) => Math.max(0, root.clone().add(d).distanceTo(target) - r.L * 0.98));
      if (hipsMoved) { settleHips(st, hipsFrom, changed); hipsMoved = wp(hips).distanceTo(hipsFrom) > 1e-6; }
    }
    if (!limb.length && anc[0]) { const b = anc[0]; const J = [wp(b), wp(bone)]; fabrik(J, target); aimChain([b], J, bone, st.limits); changed.add(b); }
    else {
      let miss = solveLimb();
      if (miss > 1e-3 && st.limits) {
        // Stuck in a bad fold: try again from the limb's pose at the start of the drag.
        const keep = limb.map((b) => b.quaternion.clone());
        for (const b of limb) { b.quaternion.copy(st.start.get(b) ?? b.quaternion); b.updateMatrixWorld(true); }
        const m = solveLimb(); if (m < miss) miss = m; else { limb.forEach((b, i) => b.quaternion.copy(keep[i]!)); limb[0]?.updateMatrixWorld(true); }
      }
      // A joint stopped at its limit: let the supporting bones (spine, wrist…) make up the rest.
      const far = (() => { const q = reach(); return q.d > q.L * 0.995; })();
      for (let k = 0; k < 8 && miss > 1e-3 && far && support.length && !st.limbOnly; k++) {
        bendSupport(support, bone, target, st, changed, 2); const m = solveLimb(); if (m > miss - 1e-5) { miss = m; break; } miss = m;
      }
    }
  }
  // Hold every pinned joint where it was (its two parent bones bend), unless the user is dragging
  // one of those very bones.
  for (const [j, pin] of st.pins) {
    if (j.parent === bone || j.parent?.parent === bone) continue;
    if (wp(j).distanceTo(pin.p) > 1e-5 || hipsMoved) pinFoot(j, pin, changed, st.limits);
  }
  return { changed, hipsMoved };
}

/**
 * Pin the feet for the hips' new position; if a leg can't get its foot back there within its
 * joint limits, move the hips back toward `from` (bisecting) until both feet stay put.
 */
function settleHips(st: DragState, from: THREE.Vector3, changed: Set<THREE.Bone>): void {
  if (!st.pins.size) return;
  const hips = st.hips; const to = wp(hips);
  const legs = [...st.pins.keys()].flatMap((f) => [f, f.parent, f.parent?.parent].filter(isBone));
  const saved = legs.map((b) => b.quaternion.clone());
  const tryAt = (t: number) => {
    legs.forEach((b, i) => b.quaternion.copy(saved[i]!)); translateTo(hips, from.clone().lerp(to, t));
    let err = 0; for (const [foot, pin] of st.pins) { pinFoot(foot, pin, changed, st.limits); err = Math.max(err, wp(foot).distanceTo(pin.p)); }
    return err;
  };
  if (tryAt(1) <= 5e-4) return;
  let lo = 0, hi = 1; for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; if (tryAt(m) <= 5e-4) lo = m; else hi = m; }
  tryAt(lo);
}

/** Keep a foot where it was: two-bone leg chain to the pin, foot orientation restored. */
function pinFoot(foot: THREE.Bone, pin: { p: THREE.Vector3; q: THREE.Quaternion }, changed: Set<THREE.Bone>, limits?: JointLimits | null): void {
  const shin = foot.parent, thigh = shin?.parent;
  if (!isBone(shin) || !isBone(thigh)) return;
  const chain = [thigh, shin];
  const solve = () => solveChain(chain, foot, pin.p, limits ?? null, 80);
  const q0 = [thigh.quaternion.clone(), shin.quaternion.clone()];
  let err = solve();
  if (limits && err > 2e-4) {
    // The knee only bends one way: turn the thigh about its own axis so the knee faces the foot.
    let best = { err, q: [thigh.quaternion.clone(), shin.quaternion.clone()] };
    const axis = wp(shin).sub(wp(thigh)).normalize();
    for (const deg of [-40, -25, -12, 12, 25, 40]) {
      thigh.quaternion.copy(q0[0]!); shin.quaternion.copy(q0[1]!); thigh.updateMatrixWorld(true);
      const w = thigh.getWorldQuaternion(new THREE.Quaternion()); const pw = thigh.parent!.getWorldQuaternion(new THREE.Quaternion());
      thigh.quaternion.copy(pw.invert().multiply(new THREE.Quaternion().setFromAxisAngle(axis, deg * Math.PI / 180).multiply(w)));
      thigh.updateMatrixWorld(true); limits.clamp(thigh);
      err = solve(); if (err < best.err) best = { err, q: [thigh.quaternion.clone(), shin.quaternion.clone()] };
      if (err < 2e-4) break;
    }
    thigh.quaternion.copy(best.q[0]!); shin.quaternion.copy(best.q[1]!); thigh.updateMatrixWorld(true);
  }
  changed.add(thigh); changed.add(shin);
  const parentWorld = shin.getWorldQuaternion(new THREE.Quaternion());
  foot.quaternion.copy(parentWorld.invert().multiply(pin.q)); foot.updateMatrixWorld(true); limits?.clamp(foot); changed.add(foot);
}
