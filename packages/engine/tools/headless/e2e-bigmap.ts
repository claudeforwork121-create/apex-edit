// Large-map handling: a generated 1.6M-triangle terrain map (plus 400 buildings) exported to GLB,
// loaded through the engine's model loader (chunks + LOD), then:
//  - triangle count and chunking report;
//  - frame time of the optimised model vs the raw GLB (plain three.js, same camera, GPU-synced);
//  - an aerial and an eye-level render through renderFrame (www/uploads/bigmap.png);
//  - ground snapping on the chunked terrain through a real viewport.
// Run: node run-check.mjs e2e-bigmap.ts 900000
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import createEngine from "../../src/index";
import { loadModelFile } from "../../src/scene/scene-module";
import { modelInfo } from "../../src/scene/model-loader";
import { exportGlb } from "../../../../apps/desktop/src/renderer/model/starter-maps/install";
import { lookRotation, m3ToEulerXYZ } from "../../../../apps/desktop/src/renderer/model/camera-shots";

const F = 705_600_000;
(window as any).apex = { mediaUrl: (p: string) => `/uploads/${encodeURIComponent(p.split("/").pop()!)}` };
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
  },
  send() {}, onEvent: () => () => undefined,
};
const P = (s: string) => { (window as any).__progress = s; };
const z = (v: unknown) => ({ value: v });
const tr = (p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) => ({ position: z(p), rotation: z(r), scale: z(s) });
type V3 = [number, number, number];
const height = (x: number, zz: number) => Math.sin(x * 0.021) * 6 + Math.cos(zz * 0.017) * 5 + Math.sin((x + zz) * 0.06) * 1.2;

function buildBigMap(): THREE.Group {
  const g = new THREE.Group();
  const N = 900, SIZE = 1200;
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, N, N);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position!;
  for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const terrain = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x7a8a4a, roughness: 0.95 }));
  terrain.name = "Terrain";
  g.add(terrain);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const walls = new THREE.MeshStandardMaterial({ color: 0xc9b79a, roughness: 0.9 });
  let s = 7;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let i = 0; i < 400; i++) {
    const x = (rnd() - 0.5) * 1000, zz = (rnd() - 0.5) * 1000, w = 6 + rnd() * 10, h = 4 + rnd() * 12, d = 6 + rnd() * 10;
    const b = new THREE.Mesh(box, walls); b.name = `Building ${i}`;
    b.scale.set(w, h, d); b.position.set(x, height(x, zz) + h / 2 - 0.5, zz);
    g.add(b);
  }
  return g;
}

/** Render `root` with plain three.js and return the median GPU-synced frame time over a camera path. */
function frameTime(root: THREE.Object3D, canvas: HTMLCanvasElement): number {
  const r = new THREE.WebGLRenderer({ canvas, antialias: false });
  r.setSize(480, 270, false);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445533, 1.5), root);
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 3000);
  const px = new Uint8Array(4), gl = r.getContext();
  const times: number[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2, x = Math.cos(a) * 300, zz = Math.sin(a) * 300;
    cam.position.set(x, height(x, zz) + 1.7, zz);
    cam.lookAt(x + Math.cos(a + 1.3) * 50, height(x, zz) + 1.2, zz + Math.sin(a + 1.3) * 50);
    const t0 = performance.now();
    r.render(scene, cam);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    times.push(performance.now() - t0);
  }
  r.info.reset();
  r.render(scene, cam);
  const tris = r.info.render.triangles;
  r.dispose();
  times.sort((a, b) => a - b);
  (frameTime as any).lastTris = tris;
  return Math.round(times[Math.floor(times.length / 2)]! * 10) / 10;
}

(async () => {
  const out: Record<string, unknown> = {}, fails: string[] = [];
  try {
    P("build");
    const map = buildBigMap();
    const glb = await exportGlb(map);
    await fetch("/upload/bigmap.glb", { method: "POST", body: glb });
    out.glbMB = Math.round(glb.byteLength / 1e5) / 10;

    P("load optimised");
    const logs: string[] = [];
    const info0 = console.info; console.info = (...a: unknown[]) => { logs.push(a.join(" ")); info0(...a); };
    const t0 = performance.now();
    const loaded = await loadModelFile("/x/bigmap.glb");
    out.loadMs = Math.round(performance.now() - t0);
    console.info = info0;
    out.report = logs.find((l) => l.startsWith("large model")) ?? null;
    const info = modelInfo("glb", loaded);
    out.triangles = info.triangleCount;
    let lods = 0; loaded.root.traverse((o) => { if ((o as THREE.LOD).isLOD) lods++; });
    out.lodChunks = lods;
    if (!out.report || lods < 10) fails.push("model wasn't chunked");
    if (Math.abs(info.triangleCount - (900 * 900 * 2 + 400 * 12)) > 10) fails.push(`triangle count ${info.triangleCount} should exclude LOD copies`);

    P("frame times");
    const c1 = document.createElement("canvas"), c2 = document.createElement("canvas");
    const raw = (await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, "")).scene;
    out.rawFrameMs = frameTime(raw, c1); out.rawTris = (frameTime as any).lastTris;
    out.optFrameMs = frameTime(loaded.root.clone(), c2); out.optTris = (frameTime as any).lastTris;
    if (!((out.optTris as number) < (out.rawTris as number) * 0.6)) fails.push("LOD/culling didn't cut drawn triangles");

    P("renderFrame");
    const W = 640, H = 360;
    const asset = { id: "m-big", kind: "model3d", name: "bigmap.glb", path: "/x/bigmap.glb", sizeBytes: glb.byteLength, duration: 0, importedAt: "", model: info };
    const camera = (id: string, eye: V3, target: V3, mm: number) => ({
      id, name: id, kind: "camera", transform: tr(eye, m3ToEulerXYZ(lookRotation(eye, target))), visible: z(true), locked: false,
      projection: "perspective", focalLengthMm: z(mm), orthoHeight: z(5), near: 0.1, far: 5000,
      depthOfField: { enabled: false, focusDistance: z(5), fStop: z(2.8) }, motionBlur: { enabled: false, shutterAngle: 180 },
    });
    const light = (id: string, type: string, r: number[], c: number[], i: number, shadow: boolean) => ({ id, name: id, kind: "light", lightType: type, transform: tr([0, 0, 0], r), visible: z(true), locked: false, color: z(c), intensity: z(i), castShadow: shadow });
    const eye: V3 = [120, height(120, 80) + 1.7, 80];
    const sc: any = {
      id: "sc", name: "big", activeCameraId: "aerial", duration: F * 2, unitScale: 1,
      objects: [
        light("sun", "directional", [-40, 35, 0], [1, 0.96, 0.9, 1], 3.2, true),
        light("sky", "hemisphere", [0, 0, 0], [0.75, 0.82, 0.95, 1], 0.9, false),
        { id: "map", name: "Map", kind: "model", mediaId: "m-big", isMap: true, transform: tr(), visible: z(true), locked: true, materials: [], castShadow: true, receiveShadow: true, poses: {} },
        camera("aerial", [260, 160, 300], [0, 0, 0], 28),
        camera("ground", eye, [eye[0] - 40, eye[1] - 1, eye[2] - 30], 24),
      ],
      environment: { background: { type: "color", color: [0.7, 0.76, 0.82, 1] }, ambient: z([0.2, 0.2, 0.22, 1]), fog: { enabled: true, color: [0.7, 0.76, 0.82, 1], near: 150, far: 1400 }, groundPlane: { enabled: false, shadowOnly: true, height: 0 } },
      render: { toneMapping: "agx", exposure: z(0), shadows: "soft", ambientOcclusion: false, bloom: { enabled: false, strength: 0.5, threshold: 0.9 }, antialias: "msaa4" },
    };
    const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
    const clips = ["aerial", "ground"].map((cam, i) => ({ id: `c-${cam}`, type: "scene3d", name: cam, start: i * F, duration: F, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, cameraId: cam, transform: ctf }));
    const S = { width: W, height: H, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] };
    const project: any = { formatVersion: 1, id: "p", name: "big", createdAt: "", modifiedAt: "", bins: [], scenes: [sc], activeSequenceId: "s", media: [asset],
      sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [{ id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips }] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const sheet = new OffscreenCanvas(W * 2, H), sg = sheet.getContext("2d")!;
    const ms: number[] = [];
    for (let i = 0; i < 2; i++) {
      const t1 = performance.now();
      const bmp: ImageBitmap = await engine.renderFrame(i * F + F / 2);
      ms.push(Math.round(performance.now() - t1));
      sg.drawImage(bmp, i * W, 0, W, H); bmp.close();
    }
    out.renderFrameMs = ms;
    await fetch("/upload/bigmap.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });

    P("snap");
    const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 180; document.body.appendChild(canvas);
    const vp = await engine.createSceneViewport(canvas, "sc");
    vp.resize(320, 180, 1);
    let hit = null; const ts = performance.now();
    while (!hit && performance.now() - ts < 120000) { vp.setTime(0); hit = vp.surfaceBelow([300, 200, -250]); if (!hit) await new Promise((r) => setTimeout(r, 300)); }
    const want = height(300, -250);
    out.snap = { y: hit?.y, want: Math.round(want * 1000) / 1000 };
    // The terrain is a grid of flat triangles, so the hit lies within a few cm of the analytic surface.
    if (!hit || Math.abs(hit.y - want) > 0.1) fails.push(`snap at ${hit?.y}, terrain at ${want}`);
    vp.dispose();
  } catch (e) { fails.push(String((e as Error)?.stack ?? e)); }
  (window as any).__result = { ok: fails.length === 0, fails, ...out };
})();
