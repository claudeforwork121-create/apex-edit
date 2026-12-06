/**
 * Frame plans: a backend-neutral description of one composited frame. The plan
 * builder (render/plan-builder.ts) turns the timeline into this; the WebGPU and
 * WebGL2 compositors execute it.
 */
import type { BlendMode, Color, Flicks } from "@apex/contract";
import type { Mat3 } from "../core/transform";
import type { AuxNeed, PassRun } from "../effects/video-effects";

export const BLEND_MODES: BlendMode[] = [
  "normal", "add", "multiply", "screen", "overlay", "darken", "lighten",
  "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion",
];
export const blendIndex = (m: BlendMode | undefined): number => Math.max(0, BLEND_MODES.indexOf(m ?? "normal"));

/**
 * Transfer function of a source's samples: 0 linear, 1 sRGB/Rec.709 display, 2 PQ, 3 HLG.
 * 4 is output only: extended-range sRGB for an HDR canvas (1.0 = SDR white, brighter values pass through).
 */
export type Transfer = 0 | 1 | 2 | 3 | 4;
export const TRANSFER_LINEAR: Transfer = 0;
export const TRANSFER_SRGB: Transfer = 1;
export const TRANSFER_PQ: Transfer = 2;
export const TRANSFER_HLG: Transfer = 3;
export const TRANSFER_EXTENDED_SRGB: Transfer = 4;

export type Gamut = "rec709" | "rec2020";

/** Anything the GPU can upload as an image. */
export type BitmapLike = ImageBitmap | OffscreenCanvas | HTMLCanvasElement | HTMLImageElement | ImageData;

export type LayerSource =
  | {
      kind: "video";
      frame: VideoFrame;
      /** Second frame + mix for frame-blended speed changes. */
      frameB?: VideoFrame;
      mix?: number;
      width: number;
      height: number;
      transfer: Transfer;
      gamut: Gamut;
    }
  | {
      kind: "bitmap";
      image: BitmapLike;
      width: number;
      height: number;
      transfer: Transfer;
      gamut: Gamut;
      /** Cache identity: the backend re-uploads when key or version changes. */
      key: string;
      version: number;
      premultiplied?: boolean;
    }
  | { kind: "solid"; color: Color }
  /** A nested sequence: composited into a texture first (premultiplied, working space). */
  | { kind: "plan"; plan: FramePlan; width: number; height: number };

export interface EffectRun {
  type: string;
  passes: PassRun[];
  aux: AuxNeed | null;
}

export interface LayerDraw {
  source: LayerSource;
  /** Output pixel → layer UV (0..1 over the displayed box, before crop). */
  uv: Mat3;
  /** Displayed box size in output pixels (scale 1, unrotated); sizes clip-space textures. */
  box: [number, number];
  /** Source rotation to undo when sampling (clockwise degrees: 0/90/180/270). */
  rotation: number;
  crop: [number, number, number, number];
  opacity: number;
  blend: number;
  effects: EffectRun[];
  /** Padding (output px) effects need around the box. */
  pad: number;
}

export type PlanItem =
  | { kind: "layer"; layer: LayerDraw }
  | {
      kind: "transition";
      shader: string;
      params: number[][];
      progress: number;
      from: LayerDraw | null;
      to: LayerDraw;
      blend: number;
    }
  | { kind: "adjustment"; effects: EffectRun[]; opacity: number };

export interface FramePlan {
  /** Output size in pixels. */
  width: number;
  height: number;
  /** Output pixels per sequence pixel. */
  scale: number;
  background: Color;
  working: Gamut;
  items: PlanItem[];
  time: Flicks;
  /** Seed for temporal noise (film grain). */
  seed: number;
}

/** Output encoding for present / export. */
export interface OutputSpec {
  transfer: Transfer;
  gamut: Gamut;
  /** Simple highlight roll-off when an HDR working space is shown on SDR. */
  toneMap: boolean;
}

export const SDR_OUTPUT: OutputSpec = { transfer: TRANSFER_SRGB, gamut: "rec709", toneMap: false };

/** Row-major 3x3 linear-light gamut conversion. */
export function gamutMatrix(from: Gamut, to: Gamut): number[] {
  if (from === to) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (from === "rec709" && to === "rec2020") {
    return [0.6274, 0.3293, 0.0433, 0.0691, 0.9195, 0.0114, 0.0164, 0.0880, 0.8956];
  }
  return [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187];
}

/** Raw readback formats for export (see ffmpeg-args rawInputFormatFor). */
export type RawFormat = "nv12" | "p010le" | "yuv422p10le" | "rgba64le" | "rgba";

export function rawFrameBytes(fmt: RawFormat, w: number, h: number): number {
  switch (fmt) {
    case "nv12": return w * h * 1.5;
    case "p010le": return w * h * 3;
    case "yuv422p10le": return w * h * 4;
    case "rgba64le": return w * h * 8;
    case "rgba": return w * h * 4;
  }
}
