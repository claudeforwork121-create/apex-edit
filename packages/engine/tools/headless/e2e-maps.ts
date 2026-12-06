// Starter map library: builds the six procedural maps exactly as the app does, exports each to GLB,
// loads it back through the engine's model loader and renders an aerial and a ground-level view
// through renderFrame (fog, lights and the map's look from its manifest). Also times the load,
// and checks ground snapping through a real viewport (surfaceBelow) on the desert compound.
// Writes www/uploads/maps-sheet.png and maps-thumbs.png (library thumbnails: map framing on top, whole-bounds below). Run: node run-check.mjs e2e-maps.ts 600000 (and GL=1).
import createEngine from "../../src/index";
import { loadModelFile } from "../../src/scene/scene-module";
import { modelInfo } from "../../src/scene/model-loader";
import { buildStarterMap, STARTER_MAPS } from "../../../../apps/desktop/src/renderer/model/starter-maps/maps";
import { exportGlb, starterManifest } from "../../../../apps/desktop/src/renderer/model/starter-maps/install";
import { parseManifest, placeMapInScene } from "../../../../apps/desktop/src/renderer/model/maps";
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
if (location.search.includes("gl")) Object.defineProperty(navigator, "gpu", { value: undefined });
const P = (s: string) => { (window as any).__progress = s; };
const z = (v: unknown) => ({ value: v });
const tr = (p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) => ({ position: z(p), rotation: z(r), scale: z(s) });
type V3 = [number, number, number];
const camera = (id: string, eye: V3, target: V3, mm: number) => ({
  id, name: id, kind: "camera", transform: tr(eye, m3ToEulerXYZ(lookRotation(eye, target))), visible: z(true), locked: false,
  projection: "perspective", focalLengthMm: z(mm), orthoHeight: z(5), near: 0.1, far: 5000,
  depthOfField: { enabled: false, focusDistance: z(5), fStop: z(2.8) }, motionBlur: { enabled: false, shutterAngle: 180 },
});
const light = (id: string, type: string, p: number[], r: number[], c: number[], i: number, shadow: boolean) => ({ id, name: id, kind: "light", lightType: type, transform: tr(p, r), visible: z(true), locked: false, color: z(c), intensity: z(i), castShadow: shadow });

(async () => {
  const out: Record<string, unknown> = {}, fails: string[] = [];
  try {
    const W = 640, H = 360;
    const scenes: any[] = [], media: any[] = [], clips: any[] = [];
    const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
    for (const s of STARTER_MAPS) {
      P(`build ${s.id}`);
      const t0 = performance.now();
      const m = buildStarterMap(s.id);
      const buildMs = performance.now() - t0;
      const glb = await exportGlb(m.group);
      await fetch(`/upload/${s.id}.glb`, { method: "POST", body: glb });
      const t1 = performance.now();
      const loaded = await loadModelFile(`/x/${s.id}.glb`);
      const loadMs = performance.now() - t1;
      const info = modelInfo("glb", loaded);
      const asset = { id: `m-${s.id}`, kind: "model3d", name: `${s.id}.glb`, path: `/x/${s.id}.glb`, sizeBytes: glb.byteLength, duration: 0, importedAt: "", model: info };
      media.push(asset);
      const manifest = parseManifest(JSON.stringify(starterManifest(m, `${s.id}.glb`)), s.name);
      const sc: any = {
        id: `sc-${s.id}`, name: s.name, objects: [
          light("sun", "directional", [0, 0, 0], [-48, 35, 0], [1, 0.96, 0.9, 1], 3.2, true),
          light("sky", "hemisphere", [0, 0, 0], [0, 0, 0], [0.75, 0.82, 0.95, 1], 0.9, false),
        ],
        environment: { background: { type: "color", color: [0.1, 0.1, 0.1, 1] }, ambient: z([0.2, 0.2, 0.22, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
        render: { toneMapping: "agx", exposure: z(0), shadows: "soft", ambientOcclusion: true, bloom: { enabled: false, strength: 0.5, threshold: 0.9 }, antialias: "msaa4" },
        duration: F * 2, unitScale: 1,
      };
      placeMapInScene(sc, asset as any, { name: s.name, manifest });
      // Aerial three-quarter view over the map centre, and an eye-level view from the first spawn.
      const b = info.bounds, cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
      const span = s.id === "interior" ? 40 : s.id === "airfield" ? 520 : s.id === "urban-street" ? 150 : 170;
      const aerialTarget: V3 = s.id === "airfield" ? [-40, 0, 100] : s.id === "beach" ? [0, 0, 20] : [cx * 0, 0, cz * 0];
      sc.objects.push(camera("aerial", [aerialTarget[0] + span * 0.55, span * 0.42, aerialTarget[2] + span * 0.7], aerialTarget, 28));
      const sp = m.spawns[0]!, yaw = (sp.yawDeg * Math.PI) / 180;
      const eye: V3 = [sp.position[0], sp.position[1] + 1.7, sp.position[2]];
      sc.objects.push(camera("ground", eye, [eye[0] + Math.sin(yaw) * 20, eye[1] - 0.6, eye[2] + Math.cos(yaw) * 20], 24));
      sc.activeCameraId = "aerial";
      scenes.push(sc);
      for (const cam of ["aerial", "ground"]) clips.push({ id: `c-${s.id}-${cam}`, type: "scene3d", name: `${s.id}-${cam}`, start: clips.length * F, duration: F, enabled: true, effects: [], sceneId: sc.id, sceneIn: 0, cameraId: cam, transform: ctf });
      out[s.id] = { triangles: m.triangles, meshes: info.meshCount, glbKB: Math.round(glb.byteLength / 1024), buildMs: Math.round(buildMs), loadMs: Math.round(loadMs) };
      if (info.triangleCount !== Math.round(m.triangles)) fails.push(`${s.id}: ${info.triangleCount} triangles loaded, ${m.triangles} built`);
    }
    const S = { width: W, height: H, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] };
    const project: any = { formatVersion: 1, id: "p", name: "maps", createdAt: "", modifiedAt: "", bins: [], scenes, activeSequenceId: "s", media,
      sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [{ id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips }] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    out.backend = engine.getCapabilities().renderBackend;
    engine.setProject(project);
    const sheet = new OffscreenCanvas(W * 2, H * STARTER_MAPS.length), sg = sheet.getContext("2d", { willReadFrequently: true })!;
    for (const [i, cl] of clips.entries()) {
      P(`render ${cl.name}`);
      const ts = performance.now();
      const bmp: ImageBitmap = await engine.renderFrame(i * F + F / 2);
      const ms = Math.round(performance.now() - ts);
      const x = (i % 2) * W, y = Math.floor(i / 2) * H;
      sg.drawImage(bmp, x, y, W, H); bmp.close();
      // A real picture has detail: count distinct coarse colours and luma spread.
      const px = sg.getImageData(x, y, W, H).data; const cols = new Set<number>(); let lo = 255, hi = 0;
      for (let q = 0; q < px.length; q += 16) { cols.add((px[q]! >> 4) << 8 | (px[q + 1]! >> 4) << 4 | (px[q + 2]! >> 4)); const l = 0.2126 * px[q]! + 0.7152 * px[q + 1]! + 0.0722 * px[q + 2]!; lo = Math.min(lo, l); hi = Math.max(hi, l); }
      (out[cl.name.replace(/-(aerial|ground)$/, "")] as any)[`${cl.name.endsWith("aerial") ? "aerial" : "ground"}`] = { ms, colours: cols.size, range: Math.round(hi - lo) };
      if (cols.size < 24 || hi - lo < 40) fails.push(`${cl.name}: flat image (${cols.size} colours, range ${Math.round(hi - lo)})`);
      sg.fillStyle = "rgba(0,0,0,0.55)"; sg.fillRect(x, y, 230, 24); sg.fillStyle = "#fff"; sg.font = "14px sans-serif"; sg.fillText(cl.name, x + 8, y + 17);
    }
    await fetch("/upload/maps-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });

    // Library thumbnails: map framing (closer three-quarter aerial with sun) above the old whole-bounds poster.
    P("thumbnails");
    const TW = 384, TH = 216, thumbs = new OffscreenCanvas(TW * media.length, TH * 2), tg = thumbs.getContext("2d")!;
    for (const [i, m] of media.entries()) {
      const a: ImageBitmap = await engine.renderModelPoster(m.id, TW, TH, { framing: "map" });
      tg.drawImage(a, i * TW, 0); a.close();
      const b: ImageBitmap = await engine.getThumbnail(m.id, 0, TH);
      tg.drawImage(b, i * TW, TH, TW, TH); b.close();
      const px = tg.getImageData(i * TW, 0, TW, TH).data; const cols = new Set<number>();
      for (let q = 0; q < px.length; q += 16) cols.add((px[q]! >> 4) << 8 | (px[q + 1]! >> 4) << 4 | (px[q + 2]! >> 4));
      if (cols.size < 24) fails.push(`${m.id}: flat map thumbnail`);
    }
    await fetch("/upload/maps-thumbs.png", { method: "POST", body: await thumbs.convertToBlob({ type: "image/png" }) });

    // Ground snapping through a real viewport on the desert compound.
    P("viewport");
    const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 180; document.body.appendChild(canvas);
    const vp = await engine.createSceneViewport(canvas, "sc-desert-compound");
    vp.resize(320, 180, 1);
    const t2 = performance.now();
    let hit = null;
    while (!hit && performance.now() - t2 < 60000) { vp.setTime(0); hit = vp.surfaceBelow([-12, 20, -10]); if (!hit) await new Promise((r) => setTimeout(r, 200)); }
    const q0 = performance.now();
    const queries = [vp.surfaceBelow([0, 3, 2]), vp.surfaceBelow([-12, 4.0, -10]), vp.surfaceBelow([-12, 20, -10]), vp.surfaceBelow([0, -50, 0])];
    out.snap = { courtyard: queries[0]?.y, mainHouseUpper: queries[1]?.y, mainHouseRoof: queries[2]?.y, belowEverything: queries[3], msPerQuery: Math.round((performance.now() - q0) / 4 * 100) / 100 };
    const near = (v: number | undefined, want: number) => v !== undefined && Math.abs(v - want) < 0.05;
    if (!near(queries[0]?.y, 0)) fails.push(`courtyard ground at ${queries[0]?.y}`);
    if (!near(queries[1]?.y, 3.22)) fails.push(`upper floor at ${queries[1]?.y}`);
    if (!near(queries[2]?.y, 6.5)) fails.push(`roof at ${queries[2]?.y}`);
    if (queries[3] !== null) fails.push("hit below the map");
    // Doors are posable parts of the frozen map: swing the main house door 90° open.
    const desert = project.scenes.find((x: any) => x.id === "sc-desert-compound");
    const mapObj = desert.objects.find((o: any) => o.isMap);
    const doorYaw = () => { const w = vp.getWorldPose(mapObj.id, "Door_1"); if (!w) return null; const [x, y, zq, ww] = w.quaternion; return Math.round(Math.atan2(2 * (ww * y + x * zq), 1 - 2 * (y * y + x * x)) * 180 / Math.PI); };
    vp.setTime(0);
    const closed = doorYaw();
    mapObj.poses = { Door_1: { position: z([0, 0, 0]), rotation: z([0, 90, 0]), scale: z([1, 1, 1]) } };
    engine.setProject({ ...project, scenes: [...project.scenes] });
    await new Promise((r) => setTimeout(r, 300));
    vp.setTime(1);
    const open = doorYaw();
    mapObj.poses = {};
    engine.setProject({ ...project, scenes: [...project.scenes] });
    await new Promise((r) => setTimeout(r, 300));
    vp.setTime(2);
    const back = doorYaw();
    out.door = { closed, open, back };
    if (closed === null || open === null || Math.abs(((open - closed + 540) % 360) - 180) !== 90) fails.push(`door didn't swing: ${closed} → ${open}`);
    if (back !== closed) fails.push(`door didn't close again: ${back}`);
    vp.dispose();
  } catch (e) { fails.push(String((e as Error)?.stack ?? e)); }
  (window as any).__result = { ok: fails.length === 0, fails, ...out };
})();
