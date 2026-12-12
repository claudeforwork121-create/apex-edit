/**
 * Project data model. This is the single source of truth the UI edits and the
 * engine renders. It is plain JSON (saved as .apex files), always treated as
 * IMMUTABLE: the UI produces a new object on every edit (structural sharing),
 * so the engine can detect changes by reference (===) instead of deep diffing.
 */
import type { Flicks, Rational } from "./time";

export type Id = string;
export const PROJECT_FORMAT_VERSION = 1;

/* ------------------------------------------------------------------ */
/* Animation                                                          */
/* ------------------------------------------------------------------ */

export type Interpolation = "linear" | "bezier" | "hold";

export type ParamValue = number | boolean | string | Vec2 | Vec3 | Color;
export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
/** Linear-light RGBA, components 0..1 (alpha 0..1). */
export type Color = [number, number, number, number];

export interface Keyframe<T extends ParamValue = ParamValue> {
  id: Id;
  /** Time relative to the START of the owning clip (or scene, for 3D objects). */
  t: Flicks;
  v: T;
  interp: Interpolation;
  /**
   * Bezier handles, used when interp === "bezier". Expressed as
   * [dt (fraction of segment, 0..1), dv (value units, per numeric component)].
   * Missing handles = auto (smooth) tangents.
   */
  inHandle?: [number, number];
  outHandle?: [number, number];
}

/** A parameter that is either constant or keyframed. If keyframes is non-empty, value is ignored. */
export interface Animatable<T extends ParamValue = ParamValue> {
  value: T;
  keyframes?: Keyframe<T>[];
}

/* ------------------------------------------------------------------ */
/* Media                                                              */
/* ------------------------------------------------------------------ */

export type MediaKind = "video" | "audio" | "image" | "model3d";

export interface VideoStreamInfo {
  codec: string; // "h264" | "hevc" | "av1" | "prores" | "vp9" ...
  width: number;
  height: number;
  fps: Rational;
  pixelFormat: string; // "yuv420p", "yuv420p10le"...
  bitDepth: number;
  colorSpace?: string; // "bt709" | "bt2020nc" ...
  colorTransfer?: string; // "bt709" | "smpte2084" | "arib-std-b67"
  rotation?: number; // degrees from display matrix
  hasAlpha?: boolean;
  frameCount?: number;
  variableFrameRate?: boolean;
}

export interface AudioStreamInfo {
  codec: string;
  sampleRate: number;
  channels: number;
  channelLayout?: string;
}

/** Target bone name → source bone name (null = leave that bone alone). */
export type BoneMap = Record<string, string | null>;
/** Which parts a retarget copies. */
export interface RetargetParts { body: boolean; hands: boolean; face: boolean }
export interface RetargetOptions {
  /** Bone pairs; missing = automatic. */
  map?: BoneMap;
  /** Source time range copied; missing = the source's whole keyed range. */
  range?: [Flicks, Flicks];
  parts?: RetargetParts;
  /** Shift on the target's timeline (target time = source time + offset). */
  offset?: Flicks;
  /** Drop root motion (stay on the spot). */
  inPlace?: boolean;
  /** 0 = copy limb directions only, 1 = also adapt to the target's proportions (feet/hand contacts re-solved). Default 1. */
  proportion?: number;
}
/** Live link to a source character. */
export interface FollowLink extends RetargetOptions { sourceId: Id }
/** A saved move: keyframes on the Apex mannequin skeleton (bone → pose track) plus root motion. */
export interface Move {
  id: Id;
  name: string;
  /** Length in flicks at speed 1. */
  duration: Flicks;
  /** Bone name (mannequin skeleton) → rotation keyframes, times relative to the move start. */
  poses: Record<string, Transform3D>;
  /** Root motion relative to the start (position + yaw), times relative to the move start. */
  root?: { position: Animatable<Vec3>; rotation: Animatable<Vec3> };
  /** Face blend shape tracks by ARKit-style name (0..1), relative times. */
  face?: Record<string, Animatable<number>>;
  loop?: boolean;
  createdAt: string;
}

/** What a model's screen shows. */
export interface ScreenContent {
  /** Image or video from the media bin; empty = screen off. */
  mediaId?: Id;
  /** Faces to use: mesh or material names containing this text (case-insensitive). Default "screen". */
  target?: string;
  /** cover: fill the screen and crop; stretch: squash to fit exactly. */
  fit?: "cover" | "stretch";
  /** Glow of the picture (1 = normal). */
  brightness?: number;
  /** Video: scene time the clip starts playing. */
  start?: Flicks;
  /** Video: seconds into the clip at that moment. */
  offset?: number;
  /** Video: playback speed (1 = normal). */
  speed?: number;
  /** Video: loop when it ends (otherwise hold the last frame). */
  loop?: boolean;
}

export interface Model3DInfo {
  format: Model3DFormat;
  meshCount: number;
  triangleCount: number;
  materialCount: number;
  /** Axis-aligned bounds in model units. */
  bounds: { min: Vec3; max: Vec3 };
  /** Skeletal / node animations embedded in the file (FBX, glTF, DAE). */
  animations: { name: string; duration: Flicks }[];
  hasSkeleton: boolean;
  /** Bone names (skinned rigs), parents first. */
  /** `pos`/`rot`: rest position and rotation (quaternion x, y, z, w) in the parent's space, so motions can aim limbs on any rig. */
  bones?: { name: string; parent?: string; pos?: Vec3; rot?: [number, number, number, number] }[];
  /** Blend-shape / morph-target names (face expressions, visemes). */
  morphTargets?: string[];
  /** CAD formats: parts in the assembly tree (STEP/IGES), else empty. */
  parts: { id: string; name: string; parentId?: string }[];
}

export type Model3DFormat =
  | "stl" | "obj" | "fbx" | "gltf" | "glb" | "ply" | "3mf" | "dae"
  | "usdz" | "3ds" | "step" | "iges" | "vrm" | "vox" | "amf";

export interface MediaAsset {
  id: Id;
  kind: MediaKind;
  name: string;
  /** Absolute path on disk at import time. */
  path: string;
  /** Path relative to the .apex file, used to relink when projects move. */
  relativePath?: string;
  sizeBytes: number;
  duration: Flicks; // 0 for images and static models
  video?: VideoStreamInfo;
  audio?: AudioStreamInfo;
  model?: Model3DInfo;
  /** Engine-generated proxy (lower-res edit file) if one exists. */
  proxyPath?: string;
  /** True when path no longer exists; UI shows relink. */
  offline?: boolean;
  importedAt: string; // ISO date
  /**
   * Who is talking when (speaker detection), in the asset's source time. Speaker numbers index
   * `names` and are shared by every asset detected together, so one voice keeps one number
   * across clips. `colors` overrides the default caption colour per speaker.
   */
  speakers?: { names: string[]; colors?: (Color | null)[]; segments: { start: Flicks; end: Flicks; speaker: number }[] };
}

/* ------------------------------------------------------------------ */
/* Effects & transitions (engine-defined registry, UI-rendered params) */
/* ------------------------------------------------------------------ */

export interface EffectInstance {
  id: Id;
  /** Key into the engine's effect registry, e.g. "color.lift-gamma-gain". */
  type: string;
  enabled: boolean;
  params: Record<string, Animatable>;
}

export interface TransitionInstance {
  id: Id;
  /** Key into the engine's transition registry, e.g. "dissolve.cross". */
  type: string;
  duration: Flicks;
  /** Where the transition sits relative to the cut. */
  alignment: "center" | "start" | "end";
  params: Record<string, ParamValue>;
}

/* ------------------------------------------------------------------ */
/* Timeline                                                           */
/* ------------------------------------------------------------------ */

export type BlendMode =
  | "normal" | "add" | "multiply" | "screen" | "overlay" | "darken" | "lighten"
  | "color-dodge" | "color-burn" | "hard-light" | "soft-light" | "difference" | "exclusion";

/** 2D transform applied to every visual clip. Units: sequence pixels, degrees. */
export interface ClipTransform {
  position: Animatable<Vec2>; // offset from frame centre
  scale: Animatable<Vec2>; // 1 = 100%
  rotation: Animatable<number>; // degrees
  anchor: Animatable<Vec2>; // offset from clip centre
  crop: { left: Animatable<number>; right: Animatable<number>; top: Animatable<number>; bottom: Animatable<number> }; // 0..1
  opacity: Animatable<number>; // 0..1
  blendMode: BlendMode;
}

export interface AudioSettings {
  gainDb: Animatable<number>;
  pan: Animatable<number>; // -1..1
  muted: boolean;
}

interface ClipBase {
  id: Id;
  name: string;
  /** Position on the timeline. */
  start: Flicks;
  duration: Flicks;
  enabled: boolean;
  /** Clip label colour index (UI only). */
  color?: number;
  /** Linked clips (e.g. video + its audio) move/trim together. */
  linkGroup?: Id;
  effects: EffectInstance[];
  /** Transition into this clip from the previous clip on the same track. */
  transitionIn?: TransitionInstance;
}

export interface MediaClip extends ClipBase {
  type: "media";
  mediaId: Id;
  /** Source time at the clip's first frame. */
  sourceIn: Flicks;
  /** Playback speed; negative = reverse. Duration on timeline already reflects speed. */
  speed: number;
  /**
   * Speed ramp (time remapping): speed multiplier over clip-local time, keyframed.
   * When present it replaces `speed` for mapping timeline time to source time
   * (source offset = integral of the curve); the clip's timeline duration is unchanged.
   * Use `clipSourceTime()` from the contract to evaluate it.
   */
  speedRamp?: Animatable<number>;
  /** Frame blending / optical flow when speed != 1. */
  timeInterpolation: "nearest" | "blend" | "optical-flow";
  /** Which stream this clip uses from the asset. */
  stream: "video" | "audio";
  transform?: ClipTransform; // video/image only
  audio?: AudioSettings; // audio only
  /** Motion tracks measured on this clip's footage (video only). */
  motionTracks?: MotionTrack[];
}

/** One tracked position. */
export interface MotionTrackSample {
  /** Clip-local timeline time (same base as keyframes). */
  t: Flicks;
  /** Position in the displayed source frame, 0..1 on each axis (rotation metadata applied). */
  p: Vec2;
  /** Match quality 0..1 (normalised cross-correlation); 1 for points the user placed. */
  score: number;
}

/** A point/region tracker on a media clip. */
export interface MotionTrack {
  id: Id;
  name: string;
  /** Pattern box size as a fraction of the displayed frame (w, h). */
  pattern: Vec2;
  /** Search box size as a fraction of the displayed frame (w, h); must contain the pattern. */
  search: Vec2;
  /** Sorted by t, at most one per frame. */
  samples: MotionTrackSample[];
}

export interface Scene3DClip extends ClipBase {
  type: "scene3d";
  sceneId: Id;
  /** Scene time at the clip's first frame (lets one scene be cut into many shots). */
  sceneIn: Flicks;
  /** Override the scene's active camera for this shot. */
  cameraId?: Id;
  transform: ClipTransform;
}

export interface TextClip extends ClipBase {
  type: "text";
  text: string;
  font: { family: string; weight: number; italic: boolean; size: Animatable<number> };
  fill: Animatable<Color>;
  stroke?: { color: Animatable<Color>; width: Animatable<number> };
  shadow?: { color: Color; blur: number; offset: Vec2 };
  align: "left" | "center" | "right";
  /** Typewriter reveal: fraction of characters shown (0..1). Layout uses the full text, so it types in place. */
  reveal?: Animatable<number>;
  transform: ClipTransform;
}

export interface SolidClip extends ClipBase {
  type: "solid";
  fill: Animatable<Color>;
  transform: ClipTransform;
}

/** Applies its effects to everything on tracks below it. */
export interface AdjustmentClip extends ClipBase {
  type: "adjustment";
  transform: ClipTransform; // only opacity is used (effect mix)
}

/**
 * Another sequence of the project used as a clip (nested sequence), or a multicam
 * clip when `angle` is set. Like media clips, the picture and the sound are two
 * linked clips: `stream: "video"` on a video track, `stream: "audio"` on an audio track.
 */
export interface SequenceClip extends ClipBase {
  type: "sequence";
  sequenceId: Id;
  /** Time in the nested sequence at the clip's first frame. */
  sourceIn: Flicks;
  stream: "video" | "audio";
  transform?: ClipTransform; // video only
  audio?: AudioSettings; // audio only
  /** Multicam: show only this video track of the nested sequence (0 = V1). Video only. */
  angle?: number;
}

export type Clip = MediaClip | Scene3DClip | TextClip | SolidClip | AdjustmentClip | SequenceClip;

export interface Track {
  id: Id;
  kind: "video" | "audio";
  name: string;
  /** Clips sorted by start, never overlapping. */
  clips: Clip[];
  muted: boolean; // audio: silent, video: hidden
  solo: boolean;
  locked: boolean;
  /** Audio track volume / pan (applied after clip audio). */
  gainDb?: number;
  pan?: number;
  heightPx?: number; // UI only
}

export interface Marker {
  id: Id;
  t: Flicks;
  duration: Flicks;
  name: string;
  color: number;
  note?: string;
}

export interface SequenceSettings {
  width: number; // e.g. 3840
  height: number; // e.g. 2160
  fps: Rational; // e.g. {num:120,den:1}
  sampleRate: number; // 48000
  audioChannels: 2;
  /** Working colour space. Engine composites in linear light internally. */
  colorSpace: "rec709" | "rec2020" | "rec2020-pq" | "rec2020-hlg";
  background: Color;
}

export interface Sequence {
  id: Id;
  name: string;
  settings: SequenceSettings;
  /**
   * Video tracks: index 0 is the BOTTOM layer (V1). Higher indexes composite on top.
   * Audio tracks: index 0 is A1.
   */
  videoTracks: Track[];
  audioTracks: Track[];
  markers: Marker[];
  inPoint?: Flicks;
  outPoint?: Flicks;
  /** A multicam source: each video track is one camera angle (track names are the angle names). */
  multicam?: boolean;
}

/* ------------------------------------------------------------------ */
/* 3D scenes (Source-Filmmaker-style)                                 */
/* ------------------------------------------------------------------ */

export interface Transform3D {
  position: Animatable<Vec3>;
  /** Euler XYZ in degrees (so curves are editable in the graph editor). */
  rotation: Animatable<Vec3>;
  scale: Animatable<Vec3>;
}

export interface MaterialOverride {
  /** Target material name in the model, or "*" for all. */
  target: string;
  baseColor?: Animatable<Color>;
  metalness?: Animatable<number>;
  roughness?: Animatable<number>;
  emissive?: Animatable<Color>;
  emissiveIntensity?: Animatable<number>;
  opacity?: Animatable<number>;
  wireframe?: boolean;
}

interface SceneObjectBase {
  id: Id;
  name: string;
  parentId?: Id;
  /**
   * Attach to a named bone or part of the parent model (e.g. a weapon or hand
   * bone). The object follows it rigidly; `transform` is the offset from it.
   */
  parentBone?: string;
  /** With parentBone: drop the bone's roll so a camera keeps the horizon level. */
  keepLevel?: boolean;
  /**
   * With parentBone: follow only the bone's movement along the ground. Height
   * comes from the parent object's origin and rotation from the parent object,
   * so a tracking camera moves with a running character without bobbing or
   * swaying with the gait.
   */
  groundTrack?: boolean;
  transform: Transform3D;
  visible: Animatable<boolean>;
  locked: boolean;
}

export interface ModelObject extends SceneObjectBase {
  kind: "model";
  mediaId: Id; // MediaAsset with kind "model3d"
  /** Which detected speaker (index into the voice clip's `MediaAsset.speakers.names`) this character voices; lip-sync follows only their lines. */
  speaker?: number;
  /**
   * How a mesh covering the face behaves (by part name; default comes from `coveringByName`).
   * "rigid" (helmets, visors, metal) never deforms with the face and rides the head; "soft"
   * (balaclavas, ski masks, scarves) gets the face's blend shapes transferred so it moves like skin.
   */
  coverings?: Record<string, "rigid" | "soft">;
  /**
   * Level geometry from the map library (terrain, buildings): static, never posed or animated,
   * the surface that "Snap to ground" lands objects on. The engine may skip per-frame pose work
   * and build raycast acceleration for it. In the physics bake it is a fixed triangle-mesh
   * collider; parts with keyed `poses` (doors) move as kinematic bodies.
   */
  isMap?: boolean;
  materials: MaterialOverride[];
  castShadow: boolean;
  receiveShadow: boolean;
  /** Embedded animation playback (rigged FBX/glTF etc.). */
  animation?: {
    clipName: string;
    /** Scene time where the animation's t=0 plays. */
    offset: Flicks;
    speed: Animatable<number>;
    loop: boolean;
    weight: Animatable<number>;
  };
  /**
   * Per-bone / per-part pose overrides (SFM-style posing). Key = bone or part
   * name. Applied on top of the embedded animation.
   */
  poses: Record<string, Transform3D>;
  /** Blend-shape weights by morph-target name (0..1), e.g. jawOpen, mouthSmileLeft, viseme_aa. */
  morphs?: Record<string, Animatable<number>>;
  /** CAD assemblies: exploded-view factor 0..1 (0 = assembled). */
  explode?: Animatable<number>;
  /**
   * A CAD assembly sent to 3D (snapshot taken when sent). Its parts move with the mates at
   * scene time: mate values (`mates[].value`) are keyframed in scene time. Each instance is the
   * node named `nodes[instanceId]` in the model file, baked there at `rest[instanceId]` (mm,
   * file space).
   */
  assembly?: {
    sourceId?: Id;
    instances: import("./assembly").AssemblyInstance[];
    mates: import("./assembly").AssemblyMate[];
    /** Gear, rack, screw and linear relations between the mates (followers move with their leaders). */
    relations?: import("./assembly").MateRelation[];
    nodes: Record<Id, string>;
    rest: Record<Id, import("./assembly").RigidPose>;
  };
  /** Active ragdoll physics for a humanoid rig (Endorphin-style). */
  ragdoll?: RagdollPhysics;
  /** Rigid-body physics for props (dropped weapons, debris). */
  rigidBody?: RigidBodyPhysics;
  /**
   * How this model collides with other models (absent = collides, shape "auto"). While dragging
   * in the viewport it stops at contact; in the physics bake a model that isn't simulated is a
   * moving collider that follows its animation and poses.
   */
  collision?: ModelCollision;
  /** Soft-body physics: the model bends, squashes and wobbles (pizza, jelly, a ball). */
  softBody?: SoftBodyPhysics;
  /** Joints the user deleted: their mesh follows the nearest kept parent and they can't be posed. */
  deletedBones?: string[];
  /** Picture or clip shown on the model's screen faces (TVs, monitors, phones, billboards). */
  screen?: ScreenContent;
  /** Live link: follow another character's animation (retargeted every frame) until baked. */
  follow?: FollowLink;
  /** Saved bone mapping for retargeting onto this model: target bone → source bone (null = leave alone). */
  boneMap?: BoneMap;
  /** Marks the built-in Apex mannequin (height/build applied by the scene graph). */
  mannequin?: { height: number; build: number };
  /**
   * Soft flesh on a rigged character: the skeleton still drives the skin; painted regions wobble
   * when the body moves (bellies, arms, cheeks) and dent when something hits them (a fist on a
   * face), always springing back to the skin's own shape.
   */
  flesh?: FleshPhysics;
  /**
   * Spring chains: loose bone chains (hair, ponytails, braids, straps, tails, earrings) that
   * swing, droop and settle on their own, colliding with the body and other models.
   */
  springs?: SpringChain[];
}

export interface SpringChain {
  /** First bone of the chain; every bone below it swings (a branching chain follows its longest branch). */
  root: string;
  enabled: boolean;
  /** 0 = limp … 1 = holds its modelled shape. */
  stiffness: number;
  /** 0..1: how much gravity pulls it down. */
  droop: number;
  /** 0..1: how fast swinging dies away. */
  damping: number;
  /** Thickness for collisions, metres (default from the skin). */
  radius?: number;
}
export interface FleshPhysics {
  enabled: boolean;
  /** 0 = very soft … 1 = firm (unpainted areas). Firm flesh dents less and settles faster. */
  stiffness: number;
  /** 0..1: how long it keeps wobbling (unpainted areas). */
  jiggle: number;
  /** Deepest a dent or wobble may go, in metres (default 0.03). */
  depth: number;
  /** Painted values per channel (stiffness, jiggle), same format as SoftBodyPhysics.paint. */
  paint?: Partial<Record<SoftPaintChannel, Record<string, string>>>;
}

/** Values painted onto a model with the property brush. */
export type SoftPaintChannel = "stiffness" | "jiggle" | "memory";

export interface SoftBodyPhysics {
  enabled: boolean;
  /** "solid": filled volume (ball, jelly, face); "surface": a thin layer (pizza, cloth). */
  kind: "solid" | "surface";
  /** Scene time simulation starts; before it the keyframes play (and give the starting velocity). */
  start: Flicks;
  massKg: number;
  /** 0 = jelly … 1 = nearly rigid (unpainted areas). */
  stiffness: number;
  /** 0..1: how fast wobbling dies away. */
  damping: number;
  /** 0..1: how strongly it keeps its volume when squashed. */
  volume: number;
  friction: number;
  /** 0..1: how much of a dent stays (0 = always springs back, like flesh; 1 = clay). */
  memory: number;
  /** 0..1: extra wobble (unpainted areas). */
  jiggle: number;
  /** Detail: lattice cells along the longest side (default 8; more = finer and slower). */
  resolution: number;
  /** Thrown at the start: velocity (m/s, world) and spin (rad/s about a world axis through the centre). */
  velocity?: Vec3;
  spin?: Vec3;
  /**
   * Painted values per channel, per mesh (key = the mesh's index among the model's meshes in
   * file order): base64 of one byte per vertex, 0..254 = 0..1, 255 = not painted (uses the
   * value above).
   */
  paint?: Partial<Record<SoftPaintChannel, Record<string, string>>>;
}

/**
 * "auto": capsules on the bones for rigged characters, the convex hull for anything else;
 * "bones": capsules on the bones; the others fit one shape to the whole model.
 */
export type CollisionShape = "auto" | "bones" | "box" | "sphere" | "capsule" | "convex" | "mesh";
export interface ModelCollision {
  enabled: boolean;
  shape: CollisionShape;
}

/* ---------------------------- 3D physics ---------------------------- */

/**
 * What the ragdoll's muscles do. "animated" follows the embedded animation
 * (and reacts to hits); "stumble" is the procedural self-balancing stumble
 * (hunched, quick catch steps toward where the body is falling, weakening
 * until it collapses, catches the fall with the arms, then writhes on the
 * ground); "relax" goes limp; "brace" reaches toward the fall; "protectHead"
 * covers the head; "balance" keeps stepping to stay upright without
 * weakening; "stagger" is "stumble" that recovers only if it never falls;
 * "writhe" moves as if injured on the ground.
 */
export type PhysicsBehaviour = "animated" | "stumble" | "relax" | "brace" | "protectHead" | "balance" | "stagger" | "writhe" | "flail";

export interface PhysicsBehaviourEvent {
  id: Id;
  /** Scene time this behaviour starts. */
  time: Flicks;
  behaviour: PhysicsBehaviour;
  /** Muscle strength 0..1 for this behaviour (the engine picks a default per behaviour). */
  strength?: number;
  /** Seconds to blend from the previous behaviour (default 0.15). */
  blendSec?: number;
}

export interface RagdollPhysics {
  enabled: boolean;
  /** Scene time where physics takes over from the animation. Before it, the animation plays as-is. */
  start: Flicks;
  /** Total body mass in kg (split across body parts by anthropometric ratios). Default 80. */
  massKg: number;
  /** Behaviour from `start` until the first behaviour event. */
  behaviour: PhysicsBehaviour;
  /** Overall muscle strength multiplier 0..1. */
  strength: Animatable<number>;
  /** Body parts collide with each other (adjacent parts never do). */
  selfCollision: boolean;
  /** Friction of the body against the ground and props (default 0.8). */
  friction: number;
  events: PhysicsBehaviourEvent[];
  /** Behaviour a non-lethal hit switches to (default "stumble"; "animated" keeps following the animation). */
  hitReaction?: PhysicsBehaviour;
  /**
   * Multiplies every impact this character takes (hits, blasts, objects). 1 = realistic;
   * above 1 the extra push launches the whole body as a unit, so 10 sends them flying and
   * 100+ into orbit. Default 1.
   */
  impactScale?: number;
  /** Gravity multiplier for this character (0.3 = floaty, 0 = drifts off). Default 1. */
  gravityScale?: number;
  /** Behaviour after a launch (body leaving the ground fast). Default "flail" when impactScale > 1, otherwise none. */
  launchReaction?: PhysicsBehaviour;
}

export interface RigidBodyPhysics {
  /** dynamic: simulated; static: immovable collider; kinematic: follows its keyframes and pushes others. */
  type: "dynamic" | "static" | "kinematic";
  /** Collision shape fitted to the model ("mesh" is exact but only for static/kinematic bodies). */
  shape: "box" | "sphere" | "capsule" | "convex" | "mesh";
  massKg: number;
  friction: number;
  restitution: number;
  /** dynamic: scene time simulation starts; before it the keyframes play. Initial velocity comes from the keyframes. */
  start: Flicks;
  /** Thrown at the start (added to the keyframes' velocity): m/s and rad/s, world space. */
  velocity?: Vec3;
  spin?: Vec3;
  /**
   * Multiplies the push this object gives anything it hits (on top of the target's own
   * impactScale). 1 = realistic; 20 = a home-run bat. Default 1.
   */
  impactScale?: number;
  /** Gravity multiplier for this object. Default 1. */
  gravityScale?: number;
}

/** A hit or a blast at a moment in the scene. */
export interface ScenePhysicsEvent {
  id: Id;
  time: Flicks;
  kind: "impulse" | "explosion";
  /** impulse: the object hit, and optionally the bone (a bullet to the "Head"). */
  objectId?: Id;
  bone?: string;
  /** impulse: world-space direction (normalised by the engine). */
  direction?: Vec3;
  /** explosion: world-space centre; impulse: optional world-space hit point. */
  position?: Vec3;
  /** explosion: reach in scene units. */
  radius?: number;
  /**
   * impulse: N·s delivered at the hit point. explosion: N·s an 80 kg body at
   * the centre receives (falls off with distance; scaled by each body's mass).
   */
  magnitude: number;
  /** impulse: the hit is fatal: the character goes limp at once instead of reacting. */
  lethal?: boolean;
  /** Extra upward kick 0..1 (tilts the push toward straight up). Default 0. */
  upward?: number;
  /** Tumble given to the whole body, in turns per second. Default 0. */
  spin?: number;
}

export interface CameraObject extends SceneObjectBase {
  kind: "camera";
  projection: "perspective" | "orthographic";
  focalLengthMm: Animatable<number>; // perspective, 35mm-equivalent
  orthoHeight: Animatable<number>;
  near: number;
  far: number;
  /**
   * Physically based: the blur follows focal length, f-stop and focus distance
   * on a full-frame (36x24 mm) sensor, with scene units converted to metres by
   * Scene3D.unitScale.
   */
  depthOfField: {
    enabled: boolean;
    /** Scene units. Ignored while focusTargetId is set (autofocus). */
    focusDistance: Animatable<number>;
    fStop: Animatable<number>;
    /** Optional object to keep in focus (models: their upper body; others: their origin). */
    focusTargetId?: Id;
  };
  /** Optional look-at target (camera aims at this object every frame). */
  lookAtId?: Id;
  motionBlur: { enabled: boolean; shutterAngle: number };
}

export interface LightObject extends SceneObjectBase {
  kind: "light";
  lightType: "directional" | "point" | "spot" | "area" | "hemisphere";
  color: Animatable<Color>;
  intensity: Animatable<number>;
  range?: Animatable<number>;
  spotAngle?: Animatable<number>; // degrees
  spotPenumbra?: Animatable<number>; // 0..1
  areaSize?: Vec2;
  castShadow: boolean;
}

export interface EmptyObject extends SceneObjectBase {
  kind: "empty"; // group / null for parenting and rigs
}

export type SceneObject = ModelObject | CameraObject | LightObject | EmptyObject;

export interface Scene3D {
  id: Id;
  name: string;
  objects: SceneObject[];
  activeCameraId?: Id;
  environment: {
    /** "color" background or an HDRI (equirect .hdr/.exr MediaAsset path). */
    background: { type: "color"; color: Color } | { type: "hdri"; path: string; blur: number; rotation: number } | { type: "transparent" };
    lightingHdri?: { path: string; intensity: number; rotation: number };
    ambient: Animatable<Color>;
    fog?: { color: Color; near: number; far: number };
    groundPlane: { enabled: boolean; shadowOnly: boolean; height: number };
  };
  render: {
    toneMapping: "aces" | "agx" | "neutral" | "none";
    exposure: Animatable<number>;
    shadows: "off" | "basic" | "soft";
    ambientOcclusion: boolean;
    bloom: { enabled: boolean; strength: number; threshold: number };
    antialias: "fxaa" | "msaa4" | "taa";
    /** Path-traced final renders (export / render frame): global illumination, true soft shadows and lens blur. */
    pathTraced?: { enabled: boolean; samples: number; bounces: number };
  };
  duration: Flicks;
  /** Units: 1 scene unit = this many metres (CAD imports default to mm → 0.001). */
  unitScale: number;
  /** Physics world settings and scene-wide hits/blasts (absent = defaults, no events). */
  physics?: {
    /** m/s² (converted to scene units with unitScale). Default [0, -9.81, 0]. */
    gravity: Vec3;
    events: ScenePhysicsEvent[];
    /** Models collide with each other (viewport drags and the physics bake). Default true. */
    modelsCollide?: boolean;
  };
}

/* ------------------------------------------------------------------ */
/* Project root                                                       */
/* ------------------------------------------------------------------ */

export interface Project {
  formatVersion: typeof PROJECT_FORMAT_VERSION;
  id: Id;
  name: string;
  createdAt: string;
  modifiedAt: string;
  media: MediaAsset[];
  bins: { id: Id; name: string; parentId?: Id; mediaIds: Id[] }[];
  sequences: Sequence[];
  scenes: Scene3D[];
  activeSequenceId: Id;
  /** CAD Part Studios (see cad.ts). */
  parts?: import("./cad").PartDoc[];
  /** CAD assemblies of Part Studio instances joined by mates (see assembly.ts). */
  assemblies?: import("./assembly").AssemblyDoc[];
  /** My moves: saved animations stored on the Apex mannequin skeleton, reusable on any character. */
  moves?: Move[];
}

/** Default covering behaviour from a part name: fabric follows the face, hard gear stays rigid; null = not a covering. */
export function coveringByName(name: string): "rigid" | "soft" | null {
  const n = name.toLowerCase();
  if (/(balaclava|ski.?mask|face.?mask|neck.?gaiter|gaiter|scarf|shemagh|keffiyeh|bandana|snood|hood|cloth|fabric|knit|wool|beanie|veil|beard|moustache|mustache|eyebrow)/.test(n)) return "soft";
  if (/(helmet|helm|visor|faceplate|face.?plate|goggle|nvg|night.?vision|gas.?mask|respirator|armou?r|plate|metal|steel|glass|lens|shield|mandible|cowl)/.test(n)) return "rigid";
  return null;
}
