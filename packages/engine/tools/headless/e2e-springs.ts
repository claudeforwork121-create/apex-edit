// Spring chains through the real engine and viewport: Xbot's left arm made a loose chain (the
// "selected bone" route): it drops from the T-pose, swings when the body turns, and settles.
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
    const key = (t: number, v: number[]) => ({ id: `k${t}`, t: Math.round(t * F), v, interp: "linear" });
    const bot: any = { id: "bot", name: "bot", kind: "model", mediaId: "x", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true,
      poses: { mixamorigSpine: { position: z([0, 0, 0]), rotation: { value: [0, 0, 0], keyframes: [key(0, [0, 0, 0]), key(1.2, [0, 0, 0]), key(1.4, [0, 70, 0])] }, scale: z([1, 1, 1]) } },
      springs: [{ root: "mixamorigLeftArm", enabled: true, stiffness: 0.03, droop: 1, damping: 0.25 }] };
    const scene: any = { id: "sc", name: "S", objects: [bot], duration: 3 * F, unitScale: 1, environment: { background: { type: "color", color: [0.12, 0.12, 0.13, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" } };
    const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], media: [asset], activeSequenceId: "s", scenes: [scene],
      sequences: [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] }, markers: [], audioTracks: [], videoTracks: [] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const W = 420, H = 460;
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H; document.body.appendChild(cv);
    const vp: any = await engine.createSceneViewport(cv, "sc");
    vp.resize(W, H, 1); vp.setGrid(false);
    await new Promise((r) => setTimeout(r, 800));
    vp.setTime(0); await vp.graph.physics.whenReady(scene);
    const fails: string[] = [];
    const bake = vp.graph.physics.entries.get("sc")?.result; out.warnings = bake?.warnings; out.chainBones = bake?.springs.get("bot")?.bones.length;
    const B = (n: string) => vp.graph.boneNode("bot", n) as THREE.Object3D;
    const at = (s: number) => { vp.setTime(Math.round(s * F)); return { hand: B("mixamorigLeftHand").getWorldPosition(new THREE.Vector3()), sh: B("mixamorigLeftArm").getWorldPosition(new THREE.Vector3()) }; };
    const a = at(1.0); out.handDrop = +(a.sh.y - a.hand.y).toFixed(3);
    if ((out.handDrop as number) < 0.3) fails.push("arm didn't drop");
    // Never through the body: the hand stays outside the torso's capsule (|x| > ~0.1 at chest height).
    let minX = Infinity; for (let s = 0; s <= 3; s += 0.05) { const p = at(s); const hipsN = B("mixamorigHips").getWorldPosition(new THREE.Vector3()); minX = Math.min(minX, Math.hypot(p.hand.x - hipsN.x, p.hand.z - hipsN.z)); }
    out.handFromBodyAxis = +minX.toFixed(3); if (minX < 0.12) fails.push("hand went into the body");
    const e1 = at(2.75).hand, e2 = at(2.95).hand; out.settleMm = Math.round(e1.distanceTo(e2) * 1000); if ((out.settleMm as number) > 10) fails.push("didn't settle");
    vp.frameObjects(["bot"]);
    const shots: OffscreenCanvas[] = []; const labels: string[] = [];
    for (const [s, l] of [[0, "T-pose (t = 0)"], [0.8, "arm hangs (spring chain)"], [1.45, "body turns: arm lags"], [2.9, "settled"]] as [number, string][]) {
      vp.setTime(Math.round(s * F)); vp.draw(); const c = new OffscreenCanvas(W, H); c.getContext("2d")!.drawImage(cv, 0, 0); shots.push(c); labels.push(l);
    }
    const sheet = new OffscreenCanvas(W * shots.length, H); const sg = sheet.getContext("2d")!; shots.forEach((c, i) => sg.drawImage(c, i * W, 0));
    sg.fillStyle = "#fff"; sg.font = "17px sans-serif"; labels.forEach((t, i) => sg.fillText(t, i * W + 12, 26));
    await fetch("/upload/springs-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
    out.fails = fails; out.ok = !fails.length;
  } catch (e) { out.ok = false; out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
