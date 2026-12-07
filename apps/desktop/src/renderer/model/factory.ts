/** Constructors for fresh project objects with sane defaults. */
import { nanoid } from "nanoid";
import {
  PROJECT_FORMAT_VERSION, type Project, type Sequence, type SequenceSettings, type Track, type ClipTransform,
  type MediaAsset, type MediaClip, type TextClip, type SolidClip, type AdjustmentClip, type Scene3D, type Scene3DClip,
  type CameraObject, type LightObject, type EmptyObject, type ModelObject, type Transform3D, type Flicks,
  type Color, type AudioSettings, type Vec3, type AssemblyDoc, secondsToFlicks, constant,
} from "@apex/contract";

export const newId = (): string => nanoid(12);

export const defaultSequenceSettings = (): SequenceSettings => ({
  width: 3840, height: 2160, fps: { num: 60, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1],
});

export const newTrack = (kind: "video" | "audio", index: number): Track => ({
  id: newId(), kind, name: `${kind === "video" ? "V" : "A"}${index + 1}`, clips: [], muted: false, solo: false, locked: false,
  ...(kind === "audio" ? { gainDb: 0, pan: 0 } : {}),
});

export const newSequence = (name = "Sequence 1", settings: SequenceSettings = defaultSequenceSettings()): Sequence => ({
  id: newId(), name, settings,
  videoTracks: [newTrack("video", 0), newTrack("video", 1), newTrack("video", 2)],
  audioTracks: [newTrack("audio", 0), newTrack("audio", 1), newTrack("audio", 2)],
  markers: [],
});

export const newProject = (name = "Untitled Project"): Project => {
  const seq = newSequence();
  const now = new Date().toISOString();
  return {
    formatVersion: PROJECT_FORMAT_VERSION, id: newId(), name, createdAt: now, modifiedAt: now,
    media: [], bins: [], sequences: [seq], scenes: [], activeSequenceId: seq.id,
  };
};

export const defaultTransform = (): ClipTransform => ({
  position: constant<[number, number]>([0, 0]),
  scale: constant<[number, number]>([1, 1]),
  rotation: constant(0),
  anchor: constant<[number, number]>([0, 0]),
  crop: { left: constant(0), right: constant(0), top: constant(0), bottom: constant(0) },
  opacity: constant(1),
  blendMode: "normal",
});

export const defaultAudio = (): AudioSettings => ({ gainDb: constant(0), pan: constant(0), muted: false });

const STILL_DURATION = secondsToFlicks(5);

/** Clip(s) for dropping an asset on the timeline. Video assets with audio give a linked pair. */
export function clipsForAsset(asset: MediaAsset, start: Flicks): { video?: MediaClip; audio?: MediaClip } {
  const duration = asset.duration > 0 ? asset.duration : STILL_DURATION;
  const base = { name: asset.name, start, duration, enabled: true, effects: [], mediaId: asset.id, sourceIn: 0, speed: 1, timeInterpolation: "nearest" as const };
  const out: { video?: MediaClip; audio?: MediaClip } = {};
  const link = newId();
  const hasVideo = asset.kind === "video" || asset.kind === "image";
  const hasAudio = asset.kind === "audio" || (asset.kind === "video" && !!asset.audio);
  if (hasVideo) out.video = { ...base, id: newId(), type: "media", stream: "video", transform: defaultTransform(), ...(hasAudio ? { linkGroup: link } : {}) };
  if (hasAudio) out.audio = { ...base, id: newId(), type: "media", stream: "audio", audio: defaultAudio(), ...(hasVideo ? { linkGroup: link } : {}) };
  return out;
}

export const newTextClip = (start: Flicks, text = "Title"): TextClip => ({
  id: newId(), type: "text", name: text, start, duration: STILL_DURATION, enabled: true, effects: [],
  text, font: { family: "Inter", weight: 700, italic: false, size: constant(160) },
  fill: constant<Color>([1, 1, 1, 1]), align: "center", transform: defaultTransform(),
});

export const newSolidClip = (start: Flicks, color: Color = [0.1, 0.1, 0.1, 1]): SolidClip => ({
  id: newId(), type: "solid", name: "Solid", start, duration: STILL_DURATION, enabled: true, effects: [], fill: constant(color), transform: defaultTransform(),
});

export const newAdjustmentClip = (start: Flicks): AdjustmentClip => ({
  id: newId(), type: "adjustment", name: "Adjustment", start, duration: STILL_DURATION, enabled: true, effects: [], transform: defaultTransform(),
});

export const transform3D = (position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Transform3D => ({
  position: constant(position), rotation: constant(rotation), scale: constant(scale),
});

export const newCamera = (name = "Camera", position: Vec3 = [4, 3, 6], rotation: Vec3 = [-20, 35, 0], focalLengthMm = 35): CameraObject => ({
  id: newId(), kind: "camera", name, transform: transform3D(position, rotation), visible: constant(true), locked: false,
  projection: "perspective", focalLengthMm: constant(focalLengthMm), orthoHeight: constant(5), near: 0.01, far: 5000,
  depthOfField: { enabled: false, focusDistance: constant(5), fStop: constant(2.8) },
  motionBlur: { enabled: false, shutterAngle: 180 },
});

export const newLight = (lightType: LightObject["lightType"] = "directional", name = "Key Light"): LightObject => ({
  id: newId(), kind: "light", name, lightType, transform: transform3D([3, 6, 4], [-50, 30, 0]), visible: constant(true), locked: false,
  color: constant<Color>([1, 0.97, 0.92, 1]), intensity: constant(lightType === "directional" ? 3 : 50), castShadow: true,
  ...(lightType === "spot" ? { spotAngle: constant(35), spotPenumbra: constant(0.3) } : {}),
  ...(lightType === "point" || lightType === "spot" ? { range: constant(0) } : {}),
  ...(lightType === "area" ? { areaSize: [2, 2] as [number, number] } : {}),
});

export const newEmpty = (name = "Empty"): EmptyObject => ({
  id: newId(), kind: "empty", name, transform: transform3D(), visible: constant(true), locked: false,
});

/**
 * A model object for an asset. When the asset is the file an assembly was last sent to 3D as,
 * the object carries that assembly's mates (snapshot), so its parts move with them at scene time.
 */
export const newModelObject = (asset: MediaAsset, assemblies?: readonly AssemblyDoc[]): ModelObject => {
  const cad = asset.model?.format === "step" || asset.model?.format === "iges" || asset.model?.format === "stl" || asset.model?.format === "3mf";
  const s = cad ? 0.001 : 1; // CAD files are in millimetres
  const anim = asset.model?.animations[0];
  return {
    id: newId(), kind: "model", name: asset.name.replace(/\.[^.]+$/, ""), mediaId: asset.id,
    transform: transform3D([0, 0, 0], [cad ? -90 : 0, 0, 0], [s, s, s]), visible: constant(true), locked: false,
    materials: [], castShadow: true, receiveShadow: true, poses: {},
    ...(anim ? { animation: { clipName: anim.name, offset: 0, speed: constant(1), loop: true, weight: constant(1) } } : {}),
    ...(asset.model && asset.model.parts.length > 1 ? { explode: constant(0) } : {}),
    ...assemblyLink(asset, assemblies),
  };
};

function assemblyLink(asset: MediaAsset, assemblies?: readonly AssemblyDoc[]): Pick<ModelObject, "assembly"> {
  const a = assemblies?.find((x) => x.sent && x.sent.path === asset.path);
  if (!a?.sent) return {};
  const s = JSON.parse(JSON.stringify(a.sent)) as NonNullable<AssemblyDoc["sent"]>;
  return { assembly: { sourceId: a.id, instances: s.instances, mates: s.mates, nodes: s.nodes, rest: s.rest } };
}

export const newScene = (name = "Scene 1"): Scene3D => {
  const cam = newCamera();
  return {
    id: newId(), name, objects: [cam, newLight("directional"), newLight("hemisphere", "Fill Light")], activeCameraId: cam.id,
    environment: {
      background: { type: "color", color: [0.06, 0.06, 0.06, 1] }, ambient: constant<Color>([0.2, 0.2, 0.22, 1]),
      groundPlane: { enabled: true, shadowOnly: true, height: 0 },
    },
    render: { toneMapping: "agx", exposure: constant(0), shadows: "soft", ambientOcclusion: true, bloom: { enabled: false, strength: 0.5, threshold: 0.9 }, antialias: "msaa4" },
    duration: secondsToFlicks(10), unitScale: 1,
  };
};

export const newSceneClip = (scene: Scene3D, start: Flicks): Scene3DClip => ({
  id: newId(), type: "scene3d", name: scene.name, start, duration: scene.duration, enabled: true, effects: [], sceneId: scene.id, sceneIn: 0, transform: defaultTransform(),
});
