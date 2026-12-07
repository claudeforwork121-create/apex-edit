// Soft flesh through the real engine and viewport: a fist (kinematic prop) punches Xbot's face,
// the face dents and springs back; the dent is visible in the rendered frames.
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
    const xb = await loadModelFile("/x/Xbot.glb"); const fm = await loadModelFile("/x/fist.glb");
    const asset = (id: string, name: string, m: any) => ({ id, kind: "model3d", name, path: `/x/${name}`, sizeBytes: 1, duration: 0, importedAt: "", model: modelInfo("glb" as any, m) });
    const tr = (p: any) => ({ position: p, rotation: z([0, 0, 0]), scale: z([1, 1, 1]) });
    const mk = (id: string, media: string, p: any, extra: any = {}) => ({ id, name: id, kind: "model", mediaId: media, transform: tr(p), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, ...extra });
    const objects: any[] = [mk("bot", "x", z([0, 0, 0]), { flesh: { enabled: true, stiffness: 0.35, jiggle: 0.25, depth: 0.03 } }), mk("fist", "f", z([0, 1.6, 0.6]), { rigidBody: { type: "kinematic", shape: "sphere", massKg: 1, friction: 0.5, restitution: 0, start: 0 } })];
    const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], media: [asset("x", "Xbot.glb", xb), asset("f", "fist.glb", fm)], activeSequenceId: "s",
      scenes: [{ id: "sc", name: "S", objects, duration: 1.6 * F, unitScale: 1, environment: { background: { type: "color", color: [0.12, 0.12, 0.13, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
        render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" } }],
      sequences: [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] }, markers: [], audioTracks: [], videoTracks: [] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const W = 520, H = 420;
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H; document.body.appendChild(cv);
    const vp: any = await engine.createSceneViewport(cv, "sc");
    vp.resize(W, H, 1); vp.setGrid(false);
    await new Promise((r) => setTimeout(r, 800));
    const fails: string[] = [];
    // Where the face is: cast a ray at the head from the front.
    const head = vp.graph.boneNode("bot", "mixamorigHead") as THREE.Object3D; const hp = head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.08, 0));
    const botNode = vp.graph.objectNode("bot") as THREE.Object3D;
    const hit = new THREE.Raycaster(new THREE.Vector3(hp.x, hp.y, 2), new THREE.Vector3(0, 0, -1)).intersectObject(botNode, true)[0];
    if (!hit) throw new Error("no face found");
    const faceZ = hit.point.z; out.faceZ = +faceZ.toFixed(3);
    // Fist: in from the front, 2 cm into the face at 0.35–0.5 s, out by 0.7 s.
    const zc = (zz: number) => [hp.x, hp.y, zz]; const R = 0.045; const inZ = faceZ + R - 0.02, farZ = faceZ + 0.5;
    const key = (t: number, v: number[]) => ({ id: `k${t}`, t: Math.round(t * F), v, interp: "linear" });
    // A new scene object (the bake is keyed on it), with the fist keyframed.
    const fist2 = { ...objects[1], transform: { ...objects[1].transform, position: { value: zc(farZ), keyframes: [key(0, zc(farZ)), key(0.25, zc(farZ)), key(0.35, zc(inZ)), key(0.5, zc(inZ)), key(0.7, zc(farZ))] } } };
    const scene = { ...project.scenes[0], objects: [objects[0], fist2] }; const project2 = { ...project, scenes: [scene] };
    await vp.graph.physics.whenReady(project.scenes[0]);
    engine.setProject(project2); vp.projectChanged?.(project2);
    vp.setTime(0); await vp.graph.physics.whenReady(scene);
    const bake = vp.graph.physics.entries.get("sc")?.result; const tr2 = bake?.flesh.get("bot");
    out.warnings = bake?.warnings;
    if (!tr2) throw new Error("no flesh track");
    const inward = (s: number) => { const k = Math.round(s * bake.rate); let m = 0; for (let i = 0; i < tr2.n; i++) m = Math.min(m, tr2.data[k * tr2.n * 3 + i * 3 + 2]); return m; };
    const absMax = (s: number) => { const k = Math.round(s * bake.rate); let m = 0; for (let j = 0; j < tr2.n * 3; j++) m = Math.max(m, Math.abs(tr2.data[k * tr2.n * 3 + j])); return m; };
    out.absByTime = [0.1, 0.3, 0.4, 0.45, 0.6, 1.0, 1.5].map((t) => +(absMax(t) * 1000).toFixed(2));
    out.t0 = bake.t0; out.count = bake.count;
    out.points = tr2.n; out.dentMm = Math.round(-Math.min(inward(0.4), inward(0.45), inward(0.5)) * 1000); out.afterMm = +(absMax(1.5) * 1000).toFixed(2);
    if ((out.dentMm as number) < 8) fails.push("face didn't dent");
    if ((out.afterMm as number) > 1) fails.push("face didn't spring back");
    // Close-up side view of the head at three moments.
    // What's drawn: the displayed mesh's front at the fist (blend shape + skinning, as the GPU does it).
    const front = () => { let m = -Infinity; const v = new THREE.Vector3(); botNode.traverse((o: any) => { if (!o.isSkinnedMesh) return; const pos = o.geometry.getAttribute("position"); for (let i = 0; i < pos.count; i++) { o.getVertexPosition(i, v); v.applyMatrix4(o.matrixWorld); if (Math.abs(v.x - hp.x) < 0.015 && Math.abs(v.y - hp.y) < 0.015) m = Math.max(m, v.z); } }); return m; };
    vp.setTime(Math.round(0.2 * F)); const f0 = front(); vp.setTime(Math.round(0.45 * F)); const f1 = front(); vp.setTime(Math.round(1.5 * F)); const f2 = front();
    out.displayFrontMm = [f0, f1, f2].map((x) => Math.round(x * 1000));
    if (f0 - f1 < 0.012) fails.push("the displayed face didn't dent");
    if (Math.abs(f2 - f0) > 0.001) fails.push("the displayed face didn't recover");
    // Looking down on the head from above, so the dent shows in the outline.
    const cam = vp.editorCam as THREE.PerspectiveCamera; cam.position.set(hp.x + 0.12, hp.y + 0.5, faceZ - 0.02); cam.lookAt(hp.x, hp.y, faceZ - 0.06); cam.updateMatrixWorld(true);
    const shots: OffscreenCanvas[] = []; const labels: string[] = [];
    for (const [s, l] of [[0.2, "before the punch"], [0.45, "fist 2 cm in: face dents"], [1.5, "after: back to its shape"]] as [number, string][]) {
      vp.setTime(Math.round(s * F)); vp.draw(); const c = new OffscreenCanvas(W, H); c.getContext("2d")!.drawImage(cv, 0, 0); shots.push(c); labels.push(`${l} (t = ${s} s)`);
    }
    const sheet = new OffscreenCanvas(W * shots.length, H); const sg = sheet.getContext("2d")!; shots.forEach((c, i) => sg.drawImage(c, i * W, 0));
    sg.fillStyle = "#fff"; sg.font = "17px sans-serif"; labels.forEach((t, i) => sg.fillText(t, i * W + 12, 26));
    await fetch("/upload/flesh-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
    out.fails = fails; out.ok = !fails.length;
  } catch (e) { out.ok = false; out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
