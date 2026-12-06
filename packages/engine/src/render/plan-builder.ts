/**
 * Timeline → FramePlan. Pure apart from the injected source resolvers, so the
 * mapping (transforms, crops, effects, transitions, adjustment layers) is
 * unit-tested without a GPU.
 */
import {
  evaluate, frameDuration, type Clip, type EffectInstance, type Flicks, type MediaAsset, type MediaClip,
  type Scene3DClip, type Sequence, type SequenceClip, type TextClip,
} from "@apex/contract";
import { videoItemsAt, sourceTimeAt, type ClipRef, type TrackItem } from "../core/timeline";
import { evaluateTransform, fitBox, outputToLayerUv, type Mat3 } from "../core/transform";
import { AUDIO_EFFECT_MAP } from "../effects/audio-effects";
import { TRANSITION_MAP } from "../effects/transitions";
import { VIDEO_EFFECT_MAP, withDefaults, type EffectExtra, type EvaluatedParams } from "../effects/video-effects";
import type { LutStore } from "./lut-store";
import { blendIndex, type EffectRun, type FramePlan, type LayerDraw, type LayerSource, type PlanItem } from "./plan";

export type Resolved = LayerSource | null | "pending";

export interface StabilizeSample { dx: number; dy: number; angle: number; scale: number }

export interface SourceResolver {
  asset(mediaId: string): MediaAsset | undefined;
  /** Video frame shown by a media clip; `role` distinguishes the outgoing clip of a transition. */
  video(clip: MediaClip, asset: MediaAsset, role: "main" | "out", trackId: string, sourceTime: Flicks, timelineT?: Flicks): Resolved;
  image(asset: MediaAsset): Resolved;
  text(clip: TextClip, local: Flicks, rasterScale: number): Resolved;
  scene(clip: Scene3DClip, local: Flicks, width: number, height: number): Resolved;
  /** Another sequence of the project (nested sequence clips). */
  sequence?(id: string): Sequence | undefined;
  /** Stabilisation correction (source px / radians) or null while analysing. */
  stabilize?(asset: MediaAsset, sourceTime: Flicks, params: EvaluatedParams): StabilizeSample | null;
}

export interface PlanInput {
  seq: Sequence;
  t: Flicks;
  /** Output pixels per sequence pixel. */
  scale: number;
  resolve: SourceResolver;
  luts: LutStore;
  seed?: number;
  /** Override the background (exports with alpha use transparent). */
  background?: [number, number, number, number];
  onUnknownEffect?: (type: string) => void;
  /** Sequence ids being built (nested sequences): guards against a sequence containing itself. */
  nesting?: readonly string[];
}

export interface PlanResult {
  plan: FramePlan;
  /** Sources that are not ready yet (frames still decoding, scenes loading). */
  pending: number;
}

const ROT = new Set([0, 90, 180, 270]);

export function buildPlan(input: PlanInput): PlanResult {
  const { seq, t, scale } = input;
  const W = Math.max(1, Math.round(seq.settings.width * scale));
  const H = Math.max(1, Math.round(seq.settings.height * scale));
  const working = seq.settings.colorSpace === "rec709" ? "rec709" : "rec2020";
  const items: PlanItem[] = [];
  let pending = 0;

  const ctx = { ...input, W, H };
  for (const item of videoItemsAt(seq, t)) {
    const r = buildItem(ctx, item);
    pending += r.pending;
    if (r.item) items.push(r.item);
  }
  const bg = input.background ?? seq.settings.background;
  return {
    plan: { width: W, height: H, scale, background: [bg[0], bg[1], bg[2], bg[3]], working, items, time: t, seed: input.seed ?? Math.floor(t / frameDuration(seq.settings.fps)) },
    pending,
  };
}

type Ctx = PlanInput & { W: number; H: number };

function buildItem(ctx: Ctx, item: TrackItem): { item: PlanItem | null; pending: number } {
  if (item.kind === "clip") {
    const clip = item.ref.clip;
    if (clip.type === "adjustment") {
      const tf = evaluateTransform(clip.transform, item.ref.local);
      const effects = buildEffects(ctx, clip.effects, item.ref.local, { width: ctx.W, height: ctx.H }, null, null);
      return { item: effects.runs.length ? { kind: "adjustment", effects: effects.runs, opacity: tf.opacity } : null, pending: 0 };
    }
    const l = buildLayer(ctx, item.ref, "main", item.track.id);
    if (l === "pending") return { item: null, pending: 1 };
    return { item: l ? { kind: "layer", layer: l } : null, pending: 0 };
  }
  // Transition
  const impl = TRANSITION_MAP.get(item.transition.type);
  if (impl && impl.shader === null) {
    // Audio crossfade on a video track: show the incoming clip.
    const l = buildLayer(ctx, item.to, "main", item.track.id);
    if (l === "pending") return { item: null, pending: 1 };
    return { item: l ? { kind: "layer", layer: l } : null, pending: 0 };
  }
  const to = buildLayer(ctx, item.to, "main", item.track.id);
  const from = item.from ? buildLayer(ctx, item.from, "out", item.track.id) : null;
  const pending = (to === "pending" ? 1 : 0) + (from === "pending" ? 1 : 0);
  if (to === "pending" || from === "pending") return { item: null, pending };
  if (!to) return { item: from ? { kind: "layer", layer: from } : null, pending: 0 };
  const params: Record<string, import("@apex/contract").ParamValue> = {};
  for (const pd of impl?.descriptor.params ?? []) params[pd.key] = item.transition.params[pd.key] ?? pd.default;
  return {
    item: {
      kind: "transition",
      shader: impl?.shader ?? "cross",
      params: impl?.pack ? impl.pack(params) : [],
      progress: item.progress,
      from,
      to,
      blend: to.blend,
    },
    pending: 0,
  };
}

const transformOf = (c: Clip) => ("transform" in c ? c.transform : undefined);

function buildLayer(ctx: Ctx, ref: ClipRef, role: "main" | "out", trackId: string): LayerDraw | null | "pending" {
  const { clip, local } = ref;
  const seqW = ctx.seq.settings.width, seqH = ctx.seq.settings.height;
  let source: Resolved = null;
  let box: [number, number] = [seqW, seqH];
  let rotation = 0;
  let srcPx: [number, number] = [seqW, seqH];
  let asset: MediaAsset | undefined;
  let sourceTime = 0;
  const tf = evaluateTransform(transformOf(clip), local);
  if (tf.opacity <= 0) return null;

  switch (clip.type) {
    case "media": {
      if (clip.stream !== "video") return null;
      asset = ctx.resolve.asset(clip.mediaId);
      if (!asset || asset.offline) return null;
      if (asset.kind === "image") {
        source = ctx.resolve.image(asset);
      } else if (asset.kind === "video") {
        const fd = asset.video ? frameDuration(asset.video.fps) : 0;
        sourceTime = Math.max(0, Math.min(sourceTimeAt(clip, ctx.t), Math.max(0, asset.duration - fd)));
        source = ctx.resolve.video(clip, asset, role, trackId, sourceTime, ctx.t);
      } else {
        return null;
      }
      const v = asset.video;
      const w = v?.width || seqW, h = v?.height || seqH;
      rotation = v?.rotation && ROT.has(v.rotation) ? v.rotation : 0;
      const dw = rotation === 90 || rotation === 270 ? h : w;
      const dh = rotation === 90 || rotation === 270 ? w : h;
      box = fitBox(dw, dh, seqW, seqH);
      srcPx = [w, h];
      break;
    }
    case "solid":
      source = { kind: "solid", color: evaluate(clip.fill, local) };
      break;
    case "text": {
      const maxScale = Math.min(4, Math.max(0.1, Math.abs(tf.scale[0]), Math.abs(tf.scale[1])));
      const r = ctx.resolve.text(clip, local, ctx.scale * maxScale);
      source = r;
      if (r && r !== "pending" && r.kind === "bitmap") {
        const rs = ctx.scale * maxScale;
        box = [r.width / rs, r.height / rs];
        srcPx = [r.width, r.height];
      }
      break;
    }
    case "scene3d":
      source = ctx.resolve.scene(clip, local, ctx.W, ctx.H);
      break;
    case "sequence": {
      if (clip.stream !== "video") return null;
      const nested = nestedSequence(ctx, clip);
      if (!nested) return null;
      const nw = nested.settings.width, nh = nested.settings.height;
      box = fitBox(nw, nh, seqW, seqH);
      // Render the nested frame at the size it is shown (up to 2x for scaled-up clips), not its full size.
      const zoom = Math.min(2, Math.max(1, Math.abs(tf.scale[0]), Math.abs(tf.scale[1])));
      const nScale = Math.max(0.05, Math.min(4, (ctx.scale * box[0] * zoom) / nw));
      const r = buildPlan({ ...ctx, seq: nested, t: clip.sourceIn + local, scale: nScale, background: [0, 0, 0, 0], nesting: [...(ctx.nesting ?? [ctx.seq.id]), nested.id] });
      if (r.pending > 0) return "pending";
      // Composite the nested frame in this sequence's working space.
      const plan = { ...r.plan, working: ctx.seq.settings.colorSpace === "rec709" ? "rec709" as const : "rec2020" as const };
      source = { kind: "plan", plan, width: plan.width, height: plan.height };
      srcPx = [r.plan.width, r.plan.height];
      break;
    }
    default:
      return null;
  }
  if (source === "pending") return "pending";
  if (!source) return null;

  const uv = outputToLayerUv(seqW, seqH, ctx.scale, box, tf);
  if (!uv) return null; // zero scale
  const boxOut: [number, number] = [box[0] * ctx.scale, box[1] * ctx.scale];
  const fx = buildEffects(ctx, clip.effects, local, { width: boxOut[0], height: boxOut[1] }, asset ?? null, asset ? { sourceTime, srcPx, boxOut } : null);
  return {
    source,
    uv: toArray(uv),
    box: boxOut,
    rotation,
    crop: tf.crop,
    opacity: tf.opacity,
    blend: blendIndex(transformOf(clip)?.blendMode),
    effects: fx.runs,
    pad: fx.padSeq * ctx.scale,
  };
}

const toArray = (m: Mat3): Mat3 => m;

function buildEffects(
  ctx: Ctx, effects: EffectInstance[], local: Flicks, size: { width: number; height: number },
  asset: MediaAsset | null, stabInfo: { sourceTime: Flicks; srcPx: [number, number]; boxOut: [number, number] } | null,
): { runs: EffectRun[]; padSeq: number } {
  const runs: EffectRun[] = [];
  let padSeq = 0;
  for (const inst of effects) {
    if (!inst.enabled) continue;
    const impl = VIDEO_EFFECT_MAP.get(inst.type);
    if (!impl) {
      if (!AUDIO_EFFECT_MAP.has(inst.type)) ctx.onUnknownEffect?.(inst.type);
      continue;
    }
    const raw: EvaluatedParams = {};
    for (const [k, a] of Object.entries(inst.params)) raw[k] = evaluate(a, local);
    const params = withDefaults(impl.descriptor, raw);
    const pad = impl.pad?.(params) ?? 0;
    padSeq += Math.max(0, pad);
    const padOut = padSeq * ctx.scale;
    const extra: EffectExtra = { width: size.width + 2 * padOut, height: size.height + 2 * padOut, boxW: size.width, boxH: size.height };
    const aux = impl.lut?.(params) ?? null;
    if (aux?.kind === "cube") extra.lutSize = ctx.luts.cubeSize(aux.path);
    if (inst.type === "transform.stabilize" && asset && stabInfo && ctx.resolve.stabilize) {
      const s = ctx.resolve.stabilize(asset, stabInfo.sourceTime, params);
      if (s) {
        // Source px → clip-space texels.
        const k = stabInfo.boxOut[0] / Math.max(1, stabInfo.srcPx[0]);
        extra.stabilize = { dx: s.dx * k, dy: s.dy * k, angle: s.angle, scale: s.scale };
      }
    }
    const passes = impl.passes(params, ctx.scale, extra);
    if (passes.length) runs.push({ type: inst.type, passes, aux });
  }
  return { runs, padSeq };
}

/** The sequence a nested clip shows (only the chosen angle's video track for multicam), or null. */
function nestedSequence(ctx: Ctx, clip: SequenceClip): Sequence | null {
  const nested = ctx.resolve.sequence?.(clip.sequenceId);
  if (!nested) return null;
  const chain = ctx.nesting ?? [ctx.seq.id];
  if (chain.includes(nested.id) || chain.length > 8) return null; // a sequence can't contain itself
  if (clip.angle === undefined) return nested;
  const track = nested.videoTracks[clip.angle];
  return track ? { ...nested, videoTracks: [track] } : null;
}
