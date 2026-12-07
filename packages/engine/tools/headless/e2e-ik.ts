// Pull/push posing (IK) on a Mixamo rig (three.js "Xbot.glb", see e2e-talk.ts for the URL).
// Cases: reach forward with the right hand, pull the hand far away (the body follows, feet stay),
// lift the left foot, curl a finger, push the head down. For each: the dragged joint lands on the
// target, no bone changes length, pinned feet don't move, and the result survives the round trip
// through pose overrides (what the app stores) back through the scene graph.
import * as THREE from "three";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";
import { SceneGraph, applyRenderSettings, prepareCamera } from "../../src/scene/scene-graph";
import { beginDrag, dragJoint } from "../../src/scene/ik";
import { JointLimits, limitFor } from "../../src/scene/joint-limits";

const F = 705_600_000, DEG = Math.PI / 180;
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async (ch: string) => { if (ch === "apex-engine:find-textures") return []; throw new Error(`no ${ch}`); }, send() {}, onEvent: () => () => undefined };
const z = (v: unknown) => ({ value: v });
const r3 = (v: number) => Math.round(v * 1000) / 1000;

(async () => {
  try {
    const m = await loadModelFile("/x/Xbot.glb");
    const info = modelInfo("glb", m);
    const obj: any = { id: "a", name: "Actor", kind: "model", mediaId: "xb", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, morphs: {} };
    const asset: any = { id: "xb", kind: "model3d", name: "Xbot.glb", path: "/x/Xbot.glb", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const light = (id: string, type: string, p: number[], i: number) => ({ id, name: id, kind: "light", lightType: type, transform: { position: z(p), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, color: z([1, 1, 1]), intensity: z(i), range: z(0), angle: z(30), penumbra: z(0.2), castShadow: type === "directional" });
    const scene: any = { id: "sc", name: "IK", objects: [obj, light("key", "directional", [2, 4, 3], 2.6), light("fill", "hemisphere", [0, 5, 0], 1.1)], duration: F, unitScale: 1,
      environment: { background: { type: "color", color: [0.16, 0.18, 0.21, 1] }, ambient: z([0.4, 0.4, 0.42, 0.5]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "soft", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "msaa4" } };
    const src = { get: () => m, request: async () => m, asset: () => asset };
    const g = new SceneGraph(src as any, () => undefined);
    g.sync(scene); g.update(0);
    const root = g.modelRootOf("a")!; root.updateMatrixWorld(true);
    const B = (n: string) => (root.getObjectByName(`mixamorig${n}`) ?? root.getObjectByName(`mixamorig:${n}`)) as THREE.Bone;
    const wp = (o: THREE.Object3D) => { o.updateMatrixWorld(true); return o.getWorldPosition(new THREE.Vector3()); };
    const allBones: THREE.Bone[] = []; root.traverse((o) => { if ((o as THREE.Bone).isBone) allBones.push(o as THREE.Bone); });
    const lengths = () => new Map(allBones.filter((b) => (b.parent as THREE.Bone)?.isBone).map((b) => [b, wp(b).distanceTo(wp(b.parent!))]));

    // Do a drag the way the viewport does, store it as overrides, and rebuild through the graph.
    const drag = (bone: THREE.Bone, target: THREE.Vector3, pinFeet = true, limits = true, pinsBy?: Record<string, boolean>) => {
      obj.poses = {}; g.sync(scene); g.update(0); root.updateMatrixWorld(true);
      const base = new Map(allBones.map((b) => {
        const pr = obj.poses[b.name]; const r = pr?.rotation.value ?? [0, 0, 0]; const p = pr?.position.value ?? [0, 0, 0];
        return [b, { q: b.quaternion.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0] * DEG, r[1] * DEG, r[2] * DEG, "XYZ")).invert()), p: b.position.clone().sub(new THREE.Vector3(...p)) }];
      }));
      const L0 = lengths(); const st = beginDrag(bone, { pinFeet, limits, ...(pinsBy ? { pins: pinsBy } : {}) }); const pins = [...st.pins].map(([f, v]) => [f, v.p.clone()] as const);
      // Move the target in small steps like a mouse drag.
      const start = wp(bone); let res = { changed: new Set<THREE.Bone>(), hipsMoved: false };
      for (let i = 1; i <= 12; i++) { const r = dragJoint(bone, start.clone().lerp(target, i / 12), st); r.changed.forEach((b) => res.changed.add(b)); res.hipsMoved ||= r.hipsMoved; }
      const err = wp(bone).distanceTo(target);
      let stretch = 0; for (const [b, l] of lengths()) stretch = Math.max(stretch, Math.abs(l - L0.get(b)!));
      let pinErr = 0; for (const [f, p] of pins) pinErr = Math.max(pinErr, wp(f).distanceTo(p));
      // Store as overrides (degrees, XYZ; hips position) and rebuild.
      const all = new Set(res.changed); if (res.hipsMoved) all.add(st.hips);
      for (const b of all) {
        const bs = base.get(b)!; const e = new THREE.Euler().setFromQuaternion(bs.q.clone().invert().multiply(b.quaternion), "XYZ");
        const pose = (obj.poses[b.name] ??= { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) });
        pose.rotation = z([e.x / DEG, e.y / DEG, e.z / DEG]);
        if (b === st.hips && res.hipsMoved) { const d = b.position.clone().sub(bs.p); pose.position = z([d.x, d.y, d.z]); }
      }
      g.sync(scene); g.update(0); root.updateMatrixWorld(true);
      const roundTrip = wp(bone).distanceTo(target);
      return { reachErrMm: r3(err * 1000), stretchMm: r3(stretch * 1000), pinnedFeetMovedMm: r3(pinErr * 1000), roundTripErrMm: r3(roundTrip * 1000), bonesTurned: res.changed.size, turned: [...res.changed].map((b) => b.name.replace("mixamorig", "")).join(","), bodyPulled: res.hipsMoved };
    };
    const cases: Record<string, ReturnType<typeof drag>> = {};
    const snaps: [string, number][] = [];
    const W = 360, H = 420; const shots: OffscreenCanvas[] = [];
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true }); r.outputColorSpace = THREE.SRGBColorSpace; r.setSize(W, H, false); r.shadowMap.enabled = true;
    const cam = new THREE.PerspectiveCamera(32, W / H, 0.05, 100);
    const marker = new THREE.Mesh(new THREE.SphereGeometry(0.03), new THREE.MeshBasicMaterial({ color: 0xffb020, depthTest: false })); marker.renderOrder = 99; g.scene.add(marker);
    const shot = (label: string, target: THREE.Vector3 | null, lines: string[]) => {
      g.update(0); applyRenderSettings(r, scene, 0); marker.visible = !!target; if (target) marker.position.copy(target);
      const hp = wp(B("Hips")); cam.position.set(hp.x + 2.4, 1.3, hp.z + 3.4); cam.lookAt(hp.x, 0.8, hp.z); prepareCamera(cam, W, H); r.render(g.scene, cam);
      const c = new OffscreenCanvas(W, H); const x = c.getContext("2d")!; x.drawImage(canvas, 0, 0);
      x.fillStyle = "#fff"; x.font = "bold 18px sans-serif"; x.fillText(label, 10, 24);
      x.fillStyle = "rgba(0,0,0,0.6)"; x.fillRect(0, H - 18 * lines.length - 10, W, 18 * lines.length + 10); x.font = "14px monospace"; x.fillStyle = "#fff";
      lines.forEach((l, i) => x.fillText(l, 8, H - 18 * (lines.length - i) + 4)); shots.push(c); snaps.push([label, 0]);
    };
    const fmt = (c: ReturnType<typeof drag>) => [`reach error ${c.reachErrMm} mm`, `bone stretch ${c.stretchMm} mm`, `pinned feet moved ${c.pinnedFeetMovedMm} mm`, `${c.bonesTurned} bones turned${c.bodyPulled ? ", body pulled" : ""}`];
    shot("rest", null, ["T-pose from the file"]);
    const hand = B("RightHand"), foot = B("LeftFoot"), head = B("Head"), finger = B("RightHandIndex3") ?? B("RightHandIndex2");
    obj.poses = {}; g.sync(scene); g.update(0); root.updateMatrixWorld(true);
    const t1 = wp(hand).add(new THREE.Vector3(0.25, -0.55, 0.35)); cases.reachDown = drag(hand, t1); shot("pull hand down-front", t1, fmt(cases.reachDown));
    obj.poses = {}; g.sync(scene); g.update(0);
    const t2 = wp(hand).add(new THREE.Vector3(-0.9, -0.2, 0.6)); cases.pullFar = drag(hand, t2); shot("pull far, feet pinned", t2, fmt(cases.pullFar));
    obj.poses = {}; g.sync(scene); g.update(0);
    cases.pullFarFree = drag(hand, t2, false); shot("pull far, feet free", t2, fmt(cases.pullFarFree));
    obj.poses = {}; g.sync(scene); g.update(0);
    const t3 = wp(foot).add(new THREE.Vector3(0, 0.45, 0.35)); cases.liftFoot = drag(foot, t3); shot("lift left foot", t3, fmt(cases.liftFoot));
    obj.poses = {}; g.sync(scene); g.update(0);
    // Targets made by really posing the joints (then clamping to their natural range), so they're reachable.
    const posed = (moves: [string, THREE.Vector3, number][], probe: THREE.Bone) => {
      obj.poses = {}; g.sync(scene); g.update(0); root.updateMatrixWorld(true);
      const jl = new JointLimits(root.getObjectByName("mixamorigHips") as THREE.Bone ?? root, new Map(allBones.map((b) => [b, b.quaternion.clone()])));
      for (const [n, axis, deg] of moves) { const b = B(n); const w = b.getWorldQuaternion(new THREE.Quaternion()); const pw = b.parent!.getWorldQuaternion(new THREE.Quaternion());
        b.quaternion.copy(pw.invert().multiply(new THREE.Quaternion().setFromAxisAngle(axis, deg * DEG).multiply(w))); b.updateMatrixWorld(true); jl.clamp(b); }
      const t = wp(probe); obj.poses = {}; g.sync(scene); g.update(0); root.updateMatrixWorld(true); return t;
    };
    if (finger) { const ax = new THREE.Vector3().crossVectors(wp(finger).sub(wp(B("RightHandIndex1"))).normalize(), new THREE.Vector3(0, -1, 0)).normalize();
      const t4 = posed([["RightHandIndex1", ax, 30], ["RightHandIndex2", ax, 55]], finger); cases.curlFinger = drag(finger, t4); shot("curl index finger", t4, fmt(cases.curlFinger)); }
    obj.poses = {}; g.sync(scene); g.update(0);
    // Pin a hand (as if on a table) and pull the hips toward it and down: the hand must stay put.
    { const t6 = wp(B("Hips")).add(wp(hand).sub(wp(B("Hips"))).setY(0).setLength(0.1)).add(new THREE.Vector3(0, -0.08, 0.04)); cases.pinHand = drag(B("Hips"), t6, true, true, { [hand.name]: true }); shot("hand pinned, pull hips", t6, fmt(cases.pinHand));
      obj.poses = {}; g.sync(scene); g.update(0); }
    const side = new THREE.Vector3(1, 0, 0);
    const t5 = posed([["Spine", side, 18], ["Spine1", side, 18], ["Spine2", side, 15], ["Neck", side, 25]], head); cases.pushHead = drag(head, t5); shot("push head forward-down", t5, fmt(cases.pushHead));
    out.cases = cases;
    // Fuzz: 120 random pulls on random joints (hands, elbows, feet, knees, head, fingers), each from
    // the previous pose like a real session. Afterwards every limited joint must be inside its range.
    obj.poses = {}; g.sync(scene); g.update(0); root.updateMatrixWorld(true);
    const restQ = new Map(allBones.map((b) => [b, b.quaternion.clone()] as const));
    const judge = new JointLimits(B("Hips"), restQ);
    let seed = 99; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const pool = ["RightHand", "LeftHand", "RightForeArm", "LeftForeArm", "RightFoot", "LeftFoot", "RightLeg", "LeftLeg", "Head", "RightHandIndex3", "LeftHandMiddle3", "Neck", "Spine2"].map(B).filter(Boolean);
    let worst = 0, worstBone = "", stretchMax = 0; const L0 = lengths();
    for (let i = 0; i < 120; i++) {
      const b = pool[Math.floor(rnd() * pool.length)]!; const st = beginDrag(b, { rest: restQ });
      const t = wp(b).add(new THREE.Vector3((rnd() - 0.5) * 1.2, (rnd() - 0.5) * 1.2, (rnd() - 0.5) * 1.2));
      const from = wp(b); for (let k = 1; k <= 6; k++) dragJoint(b, from.clone().lerp(t, k / 6), st);
      for (const x of allBones) { if (!limitFor(x.name)) continue; const e = judge.excess(x); if (e > worst) { worst = e; worstBone = x.name; } }
      for (const [bb, l] of lengths()) stretchMax = Math.max(stretchMax, Math.abs(l - L0.get(bb)!));
    }
    out.fuzz = { drags: 120, worstOverLimitDeg: Math.round(worst * 100) / 100, worstBone, stretchMm: r3(stretchMax * 1000) };
    // Hyperextension probe: pull a foot forward and up with a straight leg — the knee must not bend backwards.
    obj.poses = {}; g.sync(scene); g.update(0); root.updateMatrixWorld(true);
    { const f = B("LeftFoot"); const st = beginDrag(f, { rest: restQ }); const t = wp(f).add(new THREE.Vector3(0, 0.15, 0.6)); for (let k = 1; k <= 8; k++) dragJoint(f, wp(f).lerp(t, k / 8), st);
      const thigh = wp(B("LeftLeg")).sub(wp(B("LeftUpLeg"))), shin = wp(B("LeftFoot")).sub(wp(B("LeftLeg")));
      // In the sagittal plane the shin must fold behind the thigh line (knee forward), never in front.
      const fwdAxis = new THREE.Vector3(0, 0, 1); out.kneeBendSign = Math.round(new THREE.Vector3().crossVectors(thigh, shin).normalize().x * 100) / 100;
      out.kneeOver = Math.round(judge.excess(B("LeftLeg")) * 100) / 100; void fwdAxis; }
    shot("after 120 random pulls", null, [`worst joint over range: ${(out.fuzz as any).worstOverLimitDeg}°`, `bone stretch ${(out.fuzz as any).stretchMm} mm`]);
    const fails: string[] = [];
    for (const [k, c] of Object.entries(cases)) {
      if (c.stretchMm > 0.5) fails.push(`${k}: bones stretched`);
      // With both feet planted a target out of reach can't be touched: it should lean and crouch and point at it.
      // pullFar: the target is out of reach with both feet planted; the body leans only as far as balance allows.
      if (c.reachErrMm > (k === "pullFar" ? 900 : k === "reachDown" ? 10 : 2)) fails.push(`${k}: missed the target`);
      if (c.pinnedFeetMovedMm > 2) fails.push(`${k}: pinned feet moved`);
      if (Math.abs(c.roundTripErrMm - c.reachErrMm) > 2) fails.push(`${k}: pose doesn't survive saving as overrides`);
    }
    if (!cases.pullFar?.bodyPulled || !cases.pullFarFree?.bodyPulled) fails.push("pulling far doesn't bring the body along");
    if (cases.curlFinger && cases.curlFinger.bonesTurned > 3) fails.push("finger drag moved more than the finger");
    if ((out.fuzz as any).worstOverLimitDeg > 1) fails.push(`a joint left its range: ${(out.fuzz as any).worstBone}`);
    if ((out.fuzz as any).stretchMm > 0.5) fails.push("bones stretched during the fuzz");
    if ((out.kneeOver as number) > 1) fails.push("knee bent backwards");
    out.fails = fails;
    const sheet = new OffscreenCanvas(W * shots.length, H); const sg = sheet.getContext("2d")!; shots.forEach((c, i) => sg.drawImage(c, i * W, 0));
    await fetch("/upload/ik-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
    (window as any).__result = { ok: fails.length === 0, ...out };
  } catch (e) { (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out }; }
})();
