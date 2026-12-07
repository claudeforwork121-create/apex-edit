// Character on character: one Xbot swings round (keyframed) and its hand hits a second Xbot's
// face. The struck face (soft flesh) dents from the other character's bone capsules and recovers.
import * as THREE from "three";
import createEngine from "../../src/index";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";

const F = 705_600_000;
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:find-textures": return [];
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:find-proxy": return null;
      default: throw new Error(`no ${ch}`);
    }
  }, send() {}, onEvent: () => () => undefined,
};
const z = (v: unknown) => ({ value: v });
(async () => {
  try {
    const xb = await loadModelFile("/x/Xbot.glb");
    const asset = { id: "x", kind: "model3d", name: "Xbot.glb", path: "/x/Xbot.glb", sizeBytes: 1, duration: 0, importedAt: "", model: modelInfo("glb" as any, xb) };
    const mk = (id: string, pos: any, rot: any, extra: any = {}) => ({ id, name: id, kind: "model", mediaId: "x", transform: { position: pos, rotation: rot, scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, ...extra });
    const victim = mk("victim", z([0, 0, 0]), z([0, 0, 0]), { flesh: { enabled: true, stiffness: 0.35, jiggle: 0.3, depth: 0.03 } });
    let attacker: any = mk("attacker", z([0, 0.15, 0.8]), z([0, 180, 0]));
    const scene0: any = { id: "sc", name: "S", objects: [victim, attacker], duration: 1.6 * F, unitScale: 1, environment: { background: { type: "color", color: [0.12, 0.12, 0.13, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" } };
    const seq = [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] }, markers: [], audioTracks: [], videoTracks: [] }];
    const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], media: [asset], activeSequenceId: "s", scenes: [scene0], sequences: seq };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const W = 520, H = 420;
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H; document.body.appendChild(cv);
    const vp: any = await engine.createSceneViewport(cv, "sc");
    vp.resize(W, H, 1); vp.setGrid(false);
    await new Promise((r) => setTimeout(r, 800));
    const fails: string[] = [];
    // Face of the victim, and how far the attacker's hand reaches when it turns 90° to face it.
    const head = vp.graph.boneNode("victim", "mixamorigHead") as THREE.Object3D; const hp = head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.08, 0));
    const vNode = vp.graph.objectNode("victim") as THREE.Object3D;
    const faceZ = new THREE.Raycaster(new THREE.Vector3(hp.x, hp.y, 2), new THREE.Vector3(0, 0, -1)).intersectObject(vNode, true)[0]!.point.z;
    const aNode = vp.graph.objectNode("attacker") as THREE.Object3D; const aHand = vp.graph.boneNode("attacker", "mixamorigRightHandMiddle1") as THREE.Object3D;
    // With the attacker turned (yaw 180 − 90 = 90°), where is its hand relative to its root?
    aNode.rotation.set(0, Math.PI / 2, 0); aNode.updateMatrixWorld(true); const reach = aHand.getWorldPosition(new THREE.Vector3()).sub(aNode.position);
    out.reach = reach.toArray().map((v) => +v.toFixed(3));
    // Place the attacker so its knuckles end 2 cm into the face at full turn, at face height.
    const rootZ = faceZ - 0.02 - reach.z, rootX = hp.x - reach.x, rootY = 0.15 + (hp.y - (reach.y + 0.15));
    const key = (t: number, v: number[]) => ({ id: `k${t}`, t: Math.round(t * F), v, interp: "linear" });
    attacker = { ...attacker, transform: { ...attacker.transform, position: z([rootX, rootY, rootZ]), rotation: { value: [0, 150, 0], keyframes: [key(0, [0, 150, 0]), key(0.25, [0, 150, 0]), key(0.4, [0, 90, 0]), key(0.5, [0, 90, 0]), key(0.7, [0, 150, 0])] } } };
    const scene = { ...scene0, objects: [victim, attacker] }; const project2 = { ...project, scenes: [scene] };
    await vp.graph.physics.whenReady(scene0);
    engine.setProject(project2); vp.projectChanged?.(project2);
    vp.setTime(0); await vp.graph.physics.whenReady(scene);
    const bake = vp.graph.physics.entries.get("sc")?.result; const tr = bake?.flesh.get("victim"); out.warnings = bake?.warnings;
    if (!tr) throw new Error("no flesh track");
    const inward = (s: number) => { const k = Math.round(s * bake.rate); let m = 0; for (let i = 0; i < tr.n; i++) m = Math.max(m, Math.hypot(tr.data[k * tr.n * 3 + i * 3], tr.data[k * tr.n * 3 + i * 3 + 1], tr.data[k * tr.n * 3 + i * 3 + 2])); return m; };
    out.dentMm = Math.round(Math.max(inward(0.42), inward(0.45), inward(0.48)) * 1000); out.afterMm = +(inward(1.5) * 1000).toFixed(2);
    if ((out.dentMm as number) < 8) fails.push("the other character's hand didn't dent the face");
    if ((out.afterMm as number) > 1) fails.push("face didn't spring back");
    const cam = vp.editorCam as THREE.PerspectiveCamera; cam.position.set(hp.x + 0.6, hp.y + 0.25, faceZ + 0.35); cam.lookAt(hp.x, hp.y - 0.02, faceZ - 0.04); cam.updateMatrixWorld(true);
    const shots: OffscreenCanvas[] = []; const labels: string[] = [];
    for (const [s, l] of [[0.2, "before"], [0.45, "hand hits the face: dent"], [1.5, "after: face recovered"]] as [number, string][]) {
      vp.setTime(Math.round(s * F)); vp.draw(); const c = new OffscreenCanvas(W, H); c.getContext("2d")!.drawImage(cv, 0, 0); shots.push(c); labels.push(`${l} (t = ${s} s)`);
    }
    const sheet = new OffscreenCanvas(W * shots.length, H); const sg = sheet.getContext("2d")!; shots.forEach((c, i) => sg.drawImage(c, i * W, 0));
    sg.fillStyle = "#fff"; sg.font = "17px sans-serif"; labels.forEach((t, i) => sg.fillText(t, i * W + 12, 26));
    await fetch("/upload/punch2-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
    out.fails = fails; out.ok = !fails.length;
  } catch (e) { out.ok = false; out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
