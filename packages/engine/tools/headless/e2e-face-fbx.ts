// Face blend shapes, expression presets, lip-sync and finger posing on Charles's male test model (CC-BY, Mike Alger).
import * as THREE from "three";
import createEngine from "../../src/index";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";
import { SceneGraph } from "../../src/scene/scene-graph";
import { applyExpression, EXPRESSIONS, lipSyncTarget, speechEnvelope, applyLipSync, applyBodyPreset } from "../../../../apps/desktop/src/renderer/model/posing";

const F = 705_600_000;
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:find-textures": return ["/x/textures/MikeAlger_Texture.jpeg"];
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:find-proxy": return null;
      default: throw new Error(`no ${ch}`);
    }
  }, send() {}, onEvent: () => () => undefined,
};
const z = (v: unknown) => ({ value: v });
const tr = (p = [0, 0, 0], r = [0, 0, 0]) => ({ position: z(p), rotation: z(r), scale: z([1, 1, 1]) });
(async () => {
  try {
    const m = await loadModelFile("/x/source/MikeAlger.fbx");
    const info = modelInfo("fbx", m);
    out.tris = info.triangleCount; out.bounds = info.bounds;
    out.bones = info.bones?.map((b) => b.name);
    out.morphs = info.morphTargets;
    const morphs = info.morphTargets ?? [], bones = (info.bones ?? []).map((b) => b.name);
    const asset: any = { id: "man", kind: "model3d", name: "male.glb", path: "/x/source/MikeAlger.fbx", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const obj: any = { id: "man", name: "Man", kind: "model", mediaId: "man", transform: tr(), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {} };
    // Expressions at 1 s steps; then 2 s of synthetic speech; arm/fingers posed throughout.
    const ids = EXPRESSIONS.map((e) => e.id).filter((id) => id !== "blink");
    ids.forEach((id, i) => applyExpression(obj, morphs, id, i * F, F / 60));
    const T0 = ids.length * F;
    const target = lipSyncTarget(morphs, bones);
    out.lipTarget = target;
    const peaks = new Float32Array(2 * 120);
    for (let i = 0; i < 120; i++) { const syl = Math.max(0, Math.sin(i / 120 * Math.PI * 7)); peaks[2 * i] = -syl * 0.8; peaks[2 * i + 1] = syl * 0.8; }
    if (target) out.lipKeys = applyLipSync(obj, target, speechEnvelope(peaks), (i) => T0 + Math.round(i / 60 * F));
    // Head tilt to show bones work alongside the face.
    applyBodyPreset(obj, bones, "tilt", T0);
    // Bounds → camera framing on the head.
    const g = new SceneGraph({ get: () => m, request: async () => m, asset: () => asset }, () => undefined);
    const base: any = { id: "sc", name: "Face", objects: [obj], duration: T0 + 2 * F, unitScale: 1,
      environment: { background: { type: "color", color: [0.06, 0.065, 0.075, 1] }, ambient: z([0.5, 0.5, 0.55, 0.6]), groundPlane: { enabled: false, shadowOnly: true, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0.3), shadows: "soft", ambientOcclusion: false, bloom: { enabled: false, strength: 0.2, threshold: 1 }, antialias: "msaa4" } };
    g.sync(base); g.update(0);
    const headName = bones.find((b) => /head$/i.test(b.replace(/^mixamorig\d*:/i, ""))) ?? bones.find((b) => /head/i.test(b));
    const box = new THREE.Box3().setFromObject(g.objectNode("man")!);
    const size = box.getSize(new THREE.Vector3());
    const headP = headName ? new THREE.Vector3().fromArray(g.worldPose("man", headName)!.position) : new THREE.Vector3(box.max.x * 0, box.max.y - size.y * 0.08, 0);
    out.head = headName; out.size = size.toArray();
    const face = headP.clone().add(new THREE.Vector3(0, size.y * 0.035, 0));
    // Character faces +Z or -Z depending on the export; try +Z first (glTF convention).
    const dist = size.y * 0.28;
    const camPos = face.clone().add(new THREE.Vector3(0, size.y * 0.01, dist));
    const look = new THREE.Matrix4().lookAt(camPos, face, new THREE.Vector3(0, 1, 0));
    const e = new THREE.Euler().setFromRotationMatrix(look, "XYZ");
    const R = 180 / Math.PI;
    const cam = { id: "cam", name: "Face cam", kind: "camera", transform: tr(camPos.toArray(), [e.x * R, e.y * R, e.z * R]), visible: z(true), locked: false, projection: "perspective", focalLengthMm: z(50), orthoHeight: z(1), near: dist * 0.05, far: dist * 50,
      depthOfField: { enabled: false, focusDistance: z(dist), fStop: z(4) }, motionBlur: { enabled: false, shutterAngle: 180 } };
    const key = { id: "key", name: "Key", kind: "light", lightType: "directional", transform: tr(face.clone().add(new THREE.Vector3(size.y, size.y, size.y * 1.2)).toArray()), visible: z(true), locked: false, color: z([1, 0.96, 0.9, 1]), intensity: z(3), castShadow: true };
    const rim = { id: "rim", name: "Rim", kind: "light", lightType: "directional", transform: tr(face.clone().add(new THREE.Vector3(-size.y, size.y * 0.5, -size.y)).toArray()), visible: z(true), locked: false, color: z([0.6, 0.75, 1, 1]), intensity: z(2), castShadow: false };
    const scene = { ...base, objects: [obj, cam, key, rim], activeCameraId: "cam" };
    const W = 480, H = 480;
    const S = { width: W, height: H, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] };
    const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
    const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], scenes: [scene], activeSequenceId: "s", media: [asset],
      sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [{ id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips: [{ id: "c", type: "scene3d", name: "face", start: 0, duration: scene.duration, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, transform: ctf }] }] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const c = new OffscreenCanvas(W, H), cx = c.getContext("2d")!;
    const shots: [string, number][] = [...ids.map((id, i) => [id, i * F + F / 2] as [string, number]), ["speech-open", T0 + Math.round(F * 0.21)], ["speech-closed", T0 + Math.round(F * 0.3)], ["tilt", T0 + Math.round(F * 0.8)]];
    for (const [name, t] of shots) {
      const bmp: ImageBitmap = await engine.renderFrame(Math.round(t - (t % (F / 30))));
      cx.drawImage(bmp, 0, 0, W, H); bmp.close();
      await fetch(`/upload/face-${name}.png`, { method: "POST", body: await c.convertToBlob({ type: "image/png" }) });
    }
    out.ok = true;
  } catch (e) { out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
