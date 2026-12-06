/** Backend-neutral compositor interface (WebGPU primary, WebGL2 fallback). */
import type { FramePlan, OutputSpec, RawFormat } from "./plan";

export interface PresentRect { x0: number; y0: number; x1: number; y1: number }

export interface Compositor {
  readonly kind: "webgpu" | "webgl2";
  readonly gpuName: string;
  /** Largest texture edge the device supports (caps preview/export size). */
  readonly maxTextureSize: number;
  /** GPU time of the most recent render, ms (0 when the backend can't measure it). */
  readonly lastGpuMs: number;
  /** Composite a plan into an internal frame buffer; returns a handle valid until the next render with the same slot. */
  render(plan: FramePlan, slot: "program" | "offline"): void;
  /** Show the last "program" frame on the program canvas (letterboxed). */
  present(canvasWidth: number, canvasHeight: number, out: OutputSpec): void;
  /** Re-present without re-rendering (canvas resize, UI redraw). */
  hasProgramFrame(): boolean;
  /** Display-referred RGBA8 of the last frame in a slot, scaled to w×h. */
  readPixels(slot: "program" | "offline", w: number, h: number, out: OutputSpec): Promise<Uint8Array>;
  /** Last frame in a slot as an ImageBitmap of size w×h. */
  toBitmap(slot: "program" | "offline", w: number, h: number, out: OutputSpec, alpha?: boolean): Promise<ImageBitmap>;
  /** Export: last offline frame as a WebCodecs VideoFrame (RGBA, display referred). */
  toVideoFrame(w: number, h: number, out: OutputSpec, timestampUs: number, durationUs: number, alpha?: boolean): VideoFrame;
  /** Export: last offline frame packed into raw planes. */
  readRaw(fmt: RawFormat, w: number, h: number, out: OutputSpec, straightAlpha: boolean): Promise<Uint8Array>;
  /** Drop cached textures for sources that are gone. */
  trim(): void;
  /** Rough GPU memory held by caches (MB). */
  memoryMB(): number;
  /**
   * Switch the program canvas to an extended-range (HDR) surface, or back to SDR. Returns whether
   * the HDR surface is active; backends or browsers without HDR canvases return false.
   */
  setHdrOutput?(on: boolean): boolean;
  onDeviceLost: ((reason: string) => void) | null;
  /** Set by the engine: re-render the current frame (backend switched strategy). */
  onNeedsRedraw: (() => void) | null;
  dispose(): void;
}

/** Fit a frame of aspect w/h into a canvas, centred. */
export function letterbox(canvasW: number, canvasH: number, frameW: number, frameH: number): PresentRect {
  if (frameW <= 0 || frameH <= 0 || canvasW <= 0 || canvasH <= 0) return { x0: 0, y0: 0, x1: canvasW, y1: canvasH };
  const s = Math.min(canvasW / frameW, canvasH / frameH);
  const w = frameW * s, h = frameH * s;
  const x0 = Math.round((canvasW - w) / 2), y0 = Math.round((canvasH - h) / 2);
  return { x0, y0, x1: x0 + Math.round(w), y1: y0 + Math.round(h) };
}
