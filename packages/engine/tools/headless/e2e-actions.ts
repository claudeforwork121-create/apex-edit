// Ready-made actions on real rigs (?rig=Xbot.glb | brunette.glb | VRM1_Constraint_Twist_Sample.vrm).
// Every action is keyed on a fresh copy of the character, then sampled: nothing sinks into the floor,
// planted feet don't slide on actions that stay in place, hands don't pass through the torso (except
// actions that touch the body on purpose), and root motion moves the character the right way.
// Writes a contact sheet (one frame per action at its middle key) to uploads/actions-<rig>.png.
import * as THREE from "three";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";
import { SceneGraph, applyRenderSettings, prepareCamera } from "../../src/scene/scene-graph";
import { humanoidRig } from "../../../../apps/desktop/src/renderer/model/body-motion";
import { ACTIONS, actionSeconds, applyAction, supportFoot } from "../../../../apps/desktop/src/renderer/model/actions";

const F = 705_600_000;
const RIG = new URLSearchParams(location.search).get("rig") ?? "Xbot.glb";
const ONLY = new URLSearchParams(location.search).get("only");
const out: Record<string, unknown> = { rig: RIG };
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async (ch: string) => { if (ch === "apex-engine:find-textures") return []; throw new Error(`no ${ch}`); }, send() {}, onEvent: () => () => undefined };
const z = (v: unknown) => ({ value: v });
/** Actions where hands touch the body on purpose. */
const TOUCH = new Set(["think", "armsCrossed", "handsHips", "facepalm", "checkWatch", "phone", "hitBody", "drink", "salute", "laugh", "clap", "scared", "block", "stance", "jab", "cross", "hook", "uppercut", "frontKick", "roundhouse", "dodgeLeft", "dodgeRight", "fallDown", "lieDown", "getUp", "type", "putDown", "pickUp", "fistPump", "thumbsUp", "danceShuffle"]);

(async () => {
  try {
    const ext = RIG.split(".").pop()!;
    const m = await loadModelFile(`/x/${RIG}`);
    const info = modelInfo(ext as any, m);
    const rig = humanoidRig(info.bones ?? []); if ("error" in rig) throw new Error(rig.error);
    const K = rig.key;
    const asset: any = { id: "m", kind: "model3d", name: RIG, path: `/x/${RIG}`, sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const light = (id: string, type: string, p: number[], i: number) => ({ id, name: id, kind: "light", lightType: type, transform: { position: z(p), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, color: z([1, 1, 1]), intensity: z(i), range: z(0), angle: z(30), penumbra: z(0.2), castShadow: false });
    const fresh = (): any => ({ id: "a", name: "Actor", kind: "model", mediaId: "m", transform: { position: { value: [0, 0, 0], keyframes: [] }, rotation: { value: [0, 0, 0], keyframes: [] }, scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: false, receiveShadow: false, poses: {}, morphs: {} });
    const sceneOf = (obj: any): any => ({ id: "sc", name: "A", objects: [obj, light("key", "directional", [2, 4, 3], 2.6), light("fill", "hemisphere", [0, 5, 0], 1.1)], duration: 20 * F, unitScale: 1,
      environment: { background: { type: "color", color: [0.93, 0.93, 0.93, 1] }, ambient: z([0.5, 0.5, 0.5, 0.6]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "msaa4" } });
    const src = { get: () => m, request: async () => m, asset: () => asset };
    const g = new SceneGraph(src as any, () => undefined);
    let obj = fresh(); let scene = sceneOf(obj); g.sync(scene); g.update(0);
    const root = () => g.modelRootOf("a")!;
    const bone = (n: string) => root().getObjectByName(n)!;
    const W = 200, H = 260, COLS = 10;
    const list = ACTIONS.filter((a) => !ONLY || ONLY.split(",").includes(a.id));
    const sheet = new OffscreenCanvas(W * COLS, H * Math.ceil(list.length / COLS)), sg = sheet.getContext("2d")!;
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true }); r.outputColorSpace = THREE.SRGBColorSpace; r.setSize(W, H, false);
    const cam = new THREE.PerspectiveCamera(34, W / H, 0.05, 100);
    const wp = (b: THREE.Object3D) => b.getWorldPosition(new THREE.Vector3());
    // Standing height for scale-free thresholds.
    const standHead = wp(bone(K.head ?? K.hips!)).y;
    out.standHead = +standHead.toFixed(3);
    const report: Record<string, string[]> = {};
    for (const [i, a] of list.entries()) {
      obj = fresh(); const n = applyAction(obj, info.bones!, a.id, 0);
      if (typeof n !== "number") { report[a.id] = [n.error]; continue; }
      scene = sceneOf(obj); g.sync(scene);
      const dur = actionSeconds(a);
      const at = (s: number) => { g.update(Math.round(s * F)); root().updateMatrixWorld(true); };
      const skinned: THREE.SkinnedMesh[] = []; root().traverse((c) => { if ((c as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(c as THREE.SkinnedMesh); });
      let lowBone = "", lowAt = 0; let curS = 0;
      const lowest = () => { let mn = Infinity; const v = new THREE.Vector3(); for (const sm of skinned) { const p = sm.geometry.getAttribute("position"); const si = sm.geometry.getAttribute("skinIndex"); for (let k = 0; k < p.count; k += 13) { sm.getVertexPosition(k, v); v.applyMatrix4(sm.matrixWorld); if (v.y < mn) { mn = v.y; if (mn < low) { lowBone = sm.skeleton.bones[si.getX(k)]?.name ?? "?"; lowAt = curS; } } } } return mn; };
      const issues: string[] = [];
      const moves = a.keys.some(([, , rt]) => rt && (rt.forward || rt.side || rt.yaw || rt.up));
      let low = Infinity, slide = 0, through = 0;
      let prev: { l: THREE.Vector3; r: THREE.Vector3 } | null = null;
      for (let s = 0; s <= dur + 1e-6; s += dur / 24) {
        at(s); curS = s; const lw = lowest(); low = Math.min(low, lw); if (ONLY) ((out.trace ??= []) as any[]).push([+s.toFixed(2), +lw.toFixed(3), +wp(bone(K.lFoot!)).y.toFixed(3), +wp(bone(K.hips!)).y.toFixed(3)]);
        const l = wp(bone(K.lFoot!)), rr = wp(bone(K.rFoot!));
        if (prev && !moves) for (const [p, q] of [supportFoot(a) === "l" ? [prev.l, l] : [prev.r, rr]] as const) if (p.y < 0.12 * standHead / 1.7 && q.y < 0.12 * standHead / 1.7) slide = Math.max(slide, Math.hypot(q.x - p.x, q.z - p.z));
        prev = { l, r: rr };
        // Hands vs the torso: distance from the hand to the hips→chest segment.
        const h0 = wp(bone(K.hips!)), h1 = wp(bone(K.spine2 ?? K.spine1 ?? K.spine!));
        const seg = new THREE.Line3(h0, h1);
        for (const hn of [K.lHand!, K.rHand!]) { const hp = wp(bone(hn)); const c = seg.closestPointToPoint(hp, true, new THREE.Vector3()); through = Math.max(through, (0.07 * standHead / 1.7) - hp.distanceTo(c)); }
      }
      if (low < -0.04 * standHead / 1.7) issues.push(`sinks into floor ${low.toFixed(3)} (${lowBone} at ${lowAt.toFixed(2)} s)`);
      if (slide > 0.06 * standHead / 1.7) issues.push(`planted foot slides ${slide.toFixed(3)}`);
      if (through > 0 && !TOUCH.has(a.id)) issues.push(`hand inside torso by ${through.toFixed(3)}`);
      if (a.id === "walk" || a.id === "run") { at(dur); const p = wp(root()); if (!(p.z > 0.5)) issues.push(`doesn't move forward (${p.z.toFixed(2)})`); }
      if (issues.length) report[a.id] = issues;
      // Contact sheet frame at the middle key, camera following the character.
      const AT = new URLSearchParams(location.search).get("at"); const mid = AT ? Number(AT) : a.keys[Math.floor(a.keys.length / 2)]![0];
      at(mid); applyRenderSettings(r, scene, Math.round(mid * F));
      const c = wp(root()); const hh = standHead;
      if (new URLSearchParams(location.search).has("side")) cam.position.set(c.x + hh * 2.2, hh * 0.3, c.z); else cam.position.set(c.x + hh * 0.9, hh * 0.62, c.z + hh * 2.1); cam.lookAt(c.x, hh * 0.5, c.z); prepareCamera(cam, W, H); r.render(g.scene, cam);
      const x = (i % COLS) * W, y = Math.floor(i / COLS) * H;
      sg.drawImage(canvas, x, y);
      sg.fillStyle = issues.length ? "#a00" : "#222"; sg.font = "bold 13px sans-serif"; sg.fillText(a.label, x + 6, y + 16);
      sg.strokeStyle = "#bbb"; sg.strokeRect(x + 0.5, y + 0.5, W - 1, H - 1);
      (window as any).__progress = `${i + 1}/${list.length}`;
    }
    await fetch(`/upload/actions-${RIG.split(".")[0]}.png`, { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
    out.issues = report;
    (window as any).__result = { ok: Object.keys(report).length === 0, ...out };
  } catch (e) { (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out }; }
})();
