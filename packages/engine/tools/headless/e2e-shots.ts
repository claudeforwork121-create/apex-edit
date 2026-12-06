// Camera shot presets + physical depth of field on a real rigged character.
// Needs www/media/Soldier.glb (three.js example model, Mixamo rig with Run/Walk/Idle):
//   curl -L -o www/media/Soldier.glb https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Soldier.glb
// Checks: each preset is placed from the live pose, the gun camera stays rigid on the hand while the
// character runs, the close-up keeps the head centred and in focus while a figure 8 m behind is
// blurred (gradient energy with DOF on vs off), and full renders (motion blur, DOF) run without errors.
import * as THREE from "three";
import createEngine from "../../src/index";
import { loadModelFile } from "../../src/scene/scene-module";
import { modelInfo } from "../../src/scene/model-loader";
import { SceneGraph, prepareCamera } from "../../src/scene/scene-graph";
import { buildCameraShot, CAMERA_SHOTS } from "../../../../apps/desktop/src/renderer/model/camera-shots";

const F = 705_600_000, FPS = 30, FD = F / FPS;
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
  },
  send() {}, onEvent: () => () => undefined,
};
const P = (s: string) => { (window as any).__progress = s; };
// Add ?gl to the page URL (GL=1) to force the WebGL2 compositor.
if (location.search.includes("gl")) Object.defineProperty(navigator, "gpu", { value: undefined });
const z = (v: unknown) => ({ value: v });
const tr = (p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) => ({ position: z(p), rotation: z(r), scale: z(s) });
const round = (v: number[], k = 1000) => v.map((x) => Math.round(x * k) / k);

/** Mean squared Laplacian (sharpness) of a luma region. */
function sharpness(img: ImageData, x0: number, y0: number, w: number, h: number): number {
  const L = (x: number, y: number) => { const i = (y * img.width + x) * 4; return 0.2126 * img.data[i]! + 0.7152 * img.data[i + 1]! + 0.0722 * img.data[i + 2]!; };
  let sum = 0, n = 0;
  for (let y = Math.max(1, y0); y < Math.min(img.height - 1, y0 + h); y++) for (let x = Math.max(1, x0); x < Math.min(img.width - 1, x0 + w); x++) {
    const l = 4 * L(x, y) - L(x - 1, y) - L(x + 1, y) - L(x, y - 1) - L(x, y + 1);
    sum += l * l; n++;
  }
  return n ? sum / n : 0;
}

(async () => {
  try {
    P("load");
    const m = await loadModelFile("/x/Soldier.glb");
    const info = modelInfo("glb", m);
    out.animations = info.animations.map((a) => a.name);
    const asset: any = { id: "soldier", kind: "model3d", name: "Soldier.glb", path: "/x/Soldier.glb", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const run = info.animations.find((a) => /run/i.test(a.name))?.name ?? info.animations[0]!.name;
    const subject: any = { id: "hero", name: "Soldier", kind: "model", mediaId: "soldier", transform: tr([0, 0, 0], [0, 0, 0]), visible: z(true), locked: false,
      materials: [], castShadow: true, receiveShadow: true, poses: {}, animation: { clipName: run, offset: 0, speed: z(1), loop: true, weight: z(1) } };
    const backdrop: any = { ...subject, id: "far", name: "Far soldier", transform: tr([0, 0, 8], [0, 0, 0]), animation: undefined };
    const light = (id: string, type: string, p: number[], c: number[], i: number, shadow: boolean) => ({ id, name: id, kind: "light", lightType: type, transform: tr(p), visible: z(true), locked: false, color: z(c), intensity: z(i), castShadow: shadow });
    const base: any = { id: "sc", name: "Shots", objects: [subject, backdrop, light("key", "directional", [3, 6, 4], [1, 0.95, 0.9, 1], 3, true), light("fill", "hemisphere", [0, 10, 0], [0.6, 0.65, 0.75, 1], 0.8, false)],
      duration: 4 * F, unitScale: 1,
      environment: { background: { type: "color", color: [0.32, 0.36, 0.42, 1] }, ambient: z([0.4, 0.42, 0.45, 0.6]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "soft", ambientOcclusion: false, bloom: { enabled: false, strength: 0.3, threshold: 0.9 }, antialias: "msaa4" } };
    const src = { get: () => m, request: async () => m, asset: () => asset };

    // Place every preset from the pose at t = 0.5 s, as the viewport would.
    P("presets");
    const t0 = F / 2;
    const g = new SceneGraph(src, () => undefined);
    g.sync(base); g.update(t0);
    const shots: Record<string, any> = {};
    let objects = [...base.objects];
    for (const [i, s] of CAMERA_SHOTS.entries()) {
      const r = buildCameraShot(s.kind, subject, asset, (id, bone) => g.worldPose(id, bone), base.unitScale, i + 1);
      if ("error" in r) throw new Error(`${s.kind}: ${r.error}`);
      shots[s.kind] = r.camera;
      objects = objects.concat(r.objects);
    }
    out.bones = { gun: shots.gun.parentBone, lowTracking: shots.lowTracking.parentBone, closeUpTarget: objects.find((o) => o.kind === "empty")?.parentBone };
    // Stand the background figure ~11 m down the close-up's line of sight, 1.4 m to the side.
    {
      const gc = new SceneGraph(src, () => undefined);
      gc.sync({ ...base, objects });
      gc.update(t0);
      const cc = gc.cameraOf(shots.closeUp.id)!;
      cc.updateMatrixWorld(true);
      const eye = cc.getWorldPosition(new THREE.Vector3()), dir = cc.getWorldDirection(new THREE.Vector3());
      const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
      const at = eye.addScaledVector(dir.setY(0).normalize(), 11).addScaledVector(side, 1.4);
      backdrop.transform = tr([at.x, 0, at.z], [0, 0, 0]);
    }
    const scene = { ...base, objects, activeCameraId: shots.closeUp.id };

    // Geometry checks over the run cycle.
    P("geometry");
    const g2 = new SceneGraph(src, () => undefined);
    g2.sync(scene);
    const ndc = (camId: string, p: THREE.Vector3) => { const c = g2.cameraOf(camId)!; prepareCamera(c, 16, 9); c.updateMatrixWorld(true); return p.clone().project(c); };
    const v3 = (a: number[]) => new THREE.Vector3(a[0], a[1], a[2]);
    const rigid: number[] = [], headNdc: number[][] = [], lowY: number[] = [], heroInLow: number[][] = [];
    for (let k = 0; k <= 8; k++) {
      const t = Math.round((k * F) / 8);
      g2.update(t);
      const hand = v3(g2.worldPose("hero", shots.gun.parentBone)!.position);
      const gunCam = g2.cameraOf(shots.gun.id)!.getWorldPosition(new THREE.Vector3());
      rigid.push(hand.distanceTo(gunCam));
      const head = v3(g2.worldPose("hero", "mixamorigHead")!.position);
      const h = ndc(shots.closeUp.id, head); headNdc.push(round([h.x, h.y], 100));
      lowY.push(Math.round(g2.cameraOf(shots.lowTracking.id)!.getWorldPosition(new THREE.Vector3()).y * 1000) / 1000);
      const b = g2.worldPose("hero")!.bounds!;
      const c = ndc(shots.lowTracking.id, v3(b.min).add(v3(b.max)).multiplyScalar(0.5)); heroInLow.push(round([c.x, c.y], 100));
    }
    out.gunCamToHandDistance = { min: Math.min(...rigid), max: Math.max(...rigid) };
    out.closeUpHeadNdc = headNdc;
    out.lowTrackingCamY = lowY;
    out.lowTrackingHeroNdc = heroInLow;
    out.closeUpFocus = Math.round((g2.cameraOf(shots.closeUp.id)!.userData.dof as { focus: number }).focus * 1000) / 1000;

    // Full renders through the engine.
    P("engine");
    const W = 960, H = 540;
    const S = { width: W, height: H, fps: { num: FPS, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] };
    const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
    const kinds = CAMERA_SHOTS.map((s) => s.kind);
    const clips = kinds.map((k, i) => ({ id: `c${i}`, type: "scene3d", name: k, start: i * F, duration: F, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, cameraId: shots[k].id, transform: ctf }));
    // Same close-up with DOF off, for the blur comparison.
    const noDof = { ...shots.closeUp, id: "closeNoDof", depthOfField: { ...shots.closeUp.depthOfField, enabled: false } };
    const scene2 = { ...scene, objects: [...scene.objects, noDof] };
    clips.push({ id: "c9", type: "scene3d", name: "closeNoDof", start: kinds.length * F, duration: F, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, cameraId: "closeNoDof", transform: ctf });
    const project: any = { formatVersion: 1, id: "p", name: "shots", createdAt: "", modifiedAt: "", bins: [], scenes: [scene2], activeSequenceId: "s", media: [asset],
      sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [{ id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips }] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    out.backend = engine.getCapabilities().renderBackend;
    engine.setProject(project);
    const c = new OffscreenCanvas(W, H), cx = c.getContext("2d", { willReadFrequently: true })!;
    const images: Record<string, ImageData> = {};
    const timing: Record<string, number> = {};
    for (const [i, cl] of clips.entries()) {
      P(`render ${cl.name}`);
      const ts = performance.now();
      const bmp: ImageBitmap = await engine.renderFrame(Math.round(i * F + t0 - (i * F + t0) % FD));
      timing[cl.name] = Math.round(performance.now() - ts);
      cx.drawImage(bmp, 0, 0, W, H);
      bmp.close();
      images[cl.name] = cx.getImageData(0, 0, W, H);
      await fetch(`/upload/shot-${cl.name}.png`, { method: "POST", body: await c.convertToBlob({ type: "image/png" }) });
    }
    out.renderMs = timing;
    // Where the far soldier and the hero's head land in the close-up frame.
    g2.update(t0);
    const toPx = (p: THREE.Vector3) => { const q = ndc(shots.closeUp.id, p); return [Math.round((q.x + 1) / 2 * W), Math.round((1 - q.y) / 2 * H)]; };
    const farBox = g2.worldPose("far")!.bounds!;
    const farC = toPx(v3(farBox.min).add(v3(farBox.max)).multiplyScalar(0.5));
    const headPx = toPx(v3(g2.worldPose("hero", "mixamorigHead")!.position).add(new THREE.Vector3(0, 0.08, 0)));
    out.eyesNdcY = Math.round((1 - 2 * headPx[1]! / H) * 100) / 100;
    out.farPx = farC; out.headPx = headPx;
    const region = (img: ImageData, p: number[], r: number) => sharpness(img, p[0]! - r, p[1]! - r, 2 * r, 2 * r);
    const on = images.closeUp!, off = images.closeNoDof!;
    out.sharpness = {
      headDofOn: Math.round(region(on, headPx, 24)), headDofOff: Math.round(region(off, headPx, 24)),
      farDofOn: Math.round(region(on, farC, 30) * 10) / 10, farDofOff: Math.round(region(off, farC, 30) * 10) / 10,
    };
    const anyContent = (img: ImageData) => { let lo = 255, hi = 0; for (let i = 0; i < img.data.length; i += 4 * 97) { lo = Math.min(lo, img.data[i]!); hi = Math.max(hi, img.data[i]!); } return hi - lo; };
    out.contrast = Object.fromEntries(Object.entries(images).map(([k, v]) => [k, anyContent(v)]));
    // Pass/fail summary.
    const sh = out.sharpness as Record<string, number>;
    const gd = out.gunCamToHandDistance as { min: number; max: number };
    const fails: string[] = [];
    if (gd.max - gd.min > 1e-4) fails.push("gun camera not rigid on the hand");
    if (headNdc.some(([x, y]) => Math.abs(x!) > 0.2 || Math.abs(y!) > 0.5)) fails.push("close-up loses the head");
    if (Math.max(...lowY) - Math.min(...lowY) > 1e-3) fails.push("low tracking camera bobs");
    if (heroInLow.some(([x, y]) => Math.abs(x!) > 0.05 || Math.abs(y!) > 0.05)) fails.push("low tracking loses the subject");
    if (farC[0]! < 30 || farC[0]! > W - 30 || farC[1]! < 30 || farC[1]! > H - 30) fails.push("background figure out of frame");
    else if (!(sh.farDofOn! < sh.farDofOff! * 0.15)) fails.push("background not blurred by DOF");
    if (!(sh.headDofOn! > sh.headDofOff! * 0.5)) fails.push("eyes not in focus");
    if (Object.values(out.contrast as Record<string, number>).some((c) => c < 40)) fails.push("blank render");
    out.ok = fails.length === 0;
    out.fails = fails;
  } catch (e) { out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
