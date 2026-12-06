// Camera shot presets on Charles's Halo Mark IV FBX (no embedded animation: the punch is bone keyframes).
// Needs the model and textures linked into www/media and punch.json (tools/headless/punch-render.sh makes it).
import * as THREE from "three";
import createEngine from "../../src/index";
import { loadModelFile } from "../../src/scene/scene-module";
import { modelInfo } from "../../src/scene/model-loader";
import { SceneGraph, prepareCamera } from "../../src/scene/scene-graph";
import { buildCameraShot, CAMERA_SHOTS } from "../../../../apps/desktop/src/renderer/model/camera-shots";

const F = 705_600_000, FPS = 30, FD = F / FPS;
const out: Record<string, unknown> = {};
const TEX = ["Legs_Roughness.png","Chest_Metallic.png","Arms_Base_color.png","Helmet_Base_color.png","Chest_Normal_OpenGL.png","Legs_Metallic.png","Arms_Normal_OpenGL.png","Chest_Roughness.png","Chest_Base_color.png","Helmet_Roughness.png","Arms_Roughness.png","Legs_Base_color.png","Helmet_Metallic.png","Arms_Metallic.png","Legs_Normal_OpenGL.png","Helmet_Normal_OpenGL.png"].map((n) => "/x/textures/" + n);
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:find-textures": return TEX;
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:find-proxy": return null;
      default: throw new Error(`no ${ch}`);
    }
  }, send() {}, onEvent: () => () => undefined,
};
const P = (s: string) => { (window as any).__progress = s; };
const z = (v: unknown) => ({ value: v });
const tr = (p = [0, 0, 0], r = [0, 0, 0]) => ({ position: z(p), rotation: z(r), scale: z([1, 1, 1]) });
(async () => {
  try {
    const d = await (await fetch("/media/punch.json")).json();
    const path = "/x/source/Atlasted MK IV.fbx";
    const m = await loadModelFile(path);
    const info = modelInfo("fbx", m);
    const asset: any = { id: "halo", kind: "model3d", name: "Atlasted MK IV.fbx", path, sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const U = 0.025; // metres per unit: the armour is ~72 units tall
    const hero: any = { id: "hero", name: "Mark IV", kind: "model", mediaId: "halo", visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: d.poses,
      transform: { position: { value: [0, 0, 0], keyframes: d.hips.map((k: any, i: number) => ({ id: `h${i}`, t: k.t, v: k.v, interp: "bezier" })) }, rotation: z([0, 0, 0]), scale: z([1, 1, 1]) } };
    const light = (id: string, type: string, p: number[], c: number[], i: number, sh: boolean) => ({ id, name: id, kind: "light", lightType: type, transform: tr(p), visible: z(true), locked: false, color: z(c), intensity: z(i), castShadow: sh });
    const base: any = { id: "sc", name: "Shots", objects: [hero, light("key", "directional", [120, 240, 160], [1, 0.95, 0.88, 1], 4, true), light("fill", "hemisphere", [0, 400, 0], [0.55, 0.6, 0.7, 1], 0.7, false)],
      duration: d.duration, unitScale: U,
      environment: { background: { type: "color", color: [0.05, 0.06, 0.08, 1] }, ambient: z([0.4, 0.42, 0.45, 0.5]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0.4), shadows: "soft", ambientOcclusion: true, bloom: { enabled: false, strength: 0.3, threshold: 0.9 }, antialias: "msaa4" } };
    const src = { get: () => m, request: async () => m, asset: () => asset };
    P("presets");
    const t0 = Math.round(0.4 * F);
    const g = new SceneGraph(src, () => undefined);
    g.sync(base); g.update(t0);
    const shots: Record<string, any> = {};
    let objects = [...base.objects];
    for (const [i, s] of CAMERA_SHOTS.entries()) {
      const r = buildCameraShot(s.kind, hero, asset, (id, bone) => g.worldPose(id, bone), U, i + 1);
      if ("error" in r) { out[`${s.kind}Error`] = r.error; continue; }
      shots[s.kind] = r.camera;
      objects = objects.concat(r.objects);
    }
    out.gunBone = shots.gun?.parentBone;
    const scene = { ...base, objects, activeCameraId: shots.closeUp?.id };
    const g2 = new SceneGraph(src, () => undefined);
    g2.sync(scene);
    const v3 = (a: number[]) => new THREE.Vector3(a[0], a[1], a[2]);
    const rigid: number[] = [], head: number[][] = [];
    for (let k = 0; k <= 10; k++) {
      const t = Math.round((k * d.duration) / 10);
      g2.update(t);
      if (shots.gun) rigid.push(v3(g2.worldPose("hero", shots.gun.parentBone)!.position).distanceTo(g2.cameraOf(shots.gun.id)!.getWorldPosition(new THREE.Vector3())));
      if (shots.closeUp) { const c = g2.cameraOf(shots.closeUp.id)!; prepareCamera(c, 16, 9); c.updateMatrixWorld(true); const h = v3(g2.worldPose("hero", "Head")!.position).project(c); head.push([Math.round(h.x * 100) / 100, Math.round(h.y * 100) / 100]); }
    }
    out.gunRigid = rigid.length ? Math.max(...rigid) - Math.min(...rigid) : null;
    out.closeUpHeadNdc = head;
    P("render");
    const W = 960, H = 540;
    const S = { width: W, height: H, fps: { num: FPS, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] };
    const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
    const kinds = Object.keys(shots);
    const clips = kinds.map((k, i) => ({ id: `c${i}`, type: "scene3d", name: k, start: i * d.duration, duration: d.duration, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, cameraId: shots[k].id, transform: ctf }));
    const project: any = { formatVersion: 1, id: "p", name: "shots", createdAt: "", modifiedAt: "", bins: [], scenes: [scene], activeSequenceId: "s", media: [asset],
      sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [{ id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips }] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const c = new OffscreenCanvas(W, H), cx = c.getContext("2d")!;
    for (const [i, cl] of clips.entries()) for (const sec of [0.4, 1.0]) {
      const bmp: ImageBitmap = await engine.renderFrame(Math.round(i * d.duration + sec * F - ((i * d.duration + sec * F) % FD)));
      cx.drawImage(bmp, 0, 0, W, H); bmp.close();
      await fetch(`/upload/halo-${cl.name}-${sec}.png`, { method: "POST", body: await c.convertToBlob({ type: "image/png" }) });
    }
    const fails: string[] = [];
    if (out.gunRigid === null || (out.gunRigid as number) > 1e-3) fails.push("gun camera not rigid");
    if (head.some(([x, y]) => Math.abs(x!) > 0.3 || Math.abs(y!) > 0.6)) fails.push("close-up loses the head");
    out.fails = fails; out.ok = !fails.length;
  } catch (e) { out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
