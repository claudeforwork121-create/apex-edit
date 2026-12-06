/**
 * WebGPU compositor: linear-light, premultiplied rgba16float accumulators,
 * zero-copy video via importExternalTexture, clip-space effect chains,
 * transitions, adjustment layers, and export plane packing.
 */
import { EFFECT_SHADERS } from "../effects/video-effects";
import { TRANSITION_SHADERS } from "../effects/transitions";
import type { Compositor } from "./compositor";
import { letterbox } from "./compositor";
import type { LutStore } from "./lut-store";
import { gamutMatrix, rawFrameBytes, type EffectRun, type FramePlan, type LayerDraw, type LayerSource, type OutputSpec, type RawFormat } from "./plan";
import {
  LAYER_FLAG_FRAME_B, LAYER_FLAG_NO_DST, LAYER_FLAG_PREMULTIPLIED, LAYER_FLAG_SOLID, PACK_FORMAT_ID, WGSL_LAYER_EXT, WGSL_LAYER_TEX,
  WGSL_OUTPUT, WGSL_PACK, lumaCoefficients, packPlanes, wgslEffect, wgslTransition,
} from "./shaders";

const ACC_FORMAT: GPUTextureFormat = "rgba16float";
const UNIFORM_RING = 1 << 20;
const SLOT = 512;

interface Pooled { tex: GPUTexture; w: number; h: number; inUse: boolean; lastUsed: number }

class TexturePool {
  private items: Pooled[] = [];
  constructor(private readonly device: GPUDevice) {}
  acquire(w: number, h: number): GPUTexture {
    const now = performance.now();
    for (const it of this.items) if (!it.inUse && it.w === w && it.h === h) { it.inUse = true; it.lastUsed = now; return it.tex; }
    const tex = this.device.createTexture({
      size: { width: w, height: h }, format: ACC_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    });
    this.items.push({ tex, w, h, inUse: true, lastUsed: now });
    return tex;
  }
  release(tex: GPUTexture): void { const it = this.items.find((x) => x.tex === tex); if (it) it.inUse = false; }
  trim(maxIdleMs = 5000): void {
    const now = performance.now();
    this.items = this.items.filter((it) => {
      if (!it.inUse && now - it.lastUsed > maxIdleMs) { it.tex.destroy(); return false; }
      return true;
    });
  }
  bytes(): number { return this.items.reduce((a, it) => a + it.w * it.h * 8, 0); }
  destroy(): void { for (const it of this.items) it.tex.destroy(); this.items = []; }
}

interface CachedTex { tex: GPUTexture; version: number; w: number; h: number; used: number }

export class WebGPUCompositor implements Compositor {
  readonly kind = "webgpu" as const;
  onDeviceLost: ((reason: string) => void) | null = null;
  private pool: TexturePool;
  private pipelines = new Map<string, GPURenderPipeline>();
  private sampler: GPUSampler;
  private bitmaps = new Map<string, CachedTex>();
  private luts = new Map<string, CachedTex>();
  private ring: GPUBuffer;
  private ringOffset = 0;
  private zeroTex: GPUTexture;
  private slots: Record<"program" | "offline", { tex: GPUTexture; w: number; h: number; working: "rec709" | "rec2020" } | null> = { program: null, offline: null };
  /** GPU time of the last render (submit → done), ms. */
  lastGpuMs = 0;
  readonly maxTextureSize: number;
  private bitmapCanvases = new Map<string, { canvas: OffscreenCanvas; ctx: GPUCanvasContext; format: GPUTextureFormat }>();
  private readonly canvasFormat: GPUTextureFormat;
  private presentFormat: GPUTextureFormat;
  private disposed = false;

  private constructor(
    private readonly device: GPUDevice,
    private readonly context: GPUCanvasContext,
    readonly gpuName: string,
    private readonly luts_: LutStore,
  ) {
    this.canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    this.presentFormat = this.canvasFormat;
    this.maxTextureSize = device.limits.maxTextureDimension2D;
    this.context.configure({ device, format: this.canvasFormat, alphaMode: "opaque" });
    this.pool = new TexturePool(device);
    this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.ring = device.createBuffer({ size: UNIFORM_RING, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.zeroTex = device.createTexture({ size: { width: 1, height: 1 }, format: ACC_FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    let reported = 0;
    device.addEventListener("uncapturederror", (ev) => {
      if (reported++ < 3) console.warn(`[engine] WebGPU validation error: ${(ev as GPUUncapturedErrorEvent).error.message}`);
    });
    device.lost.then((info) => { if (!this.disposed) this.onDeviceLost?.(info.message || info.reason || "device lost"); }).catch(() => undefined);
  }

  static async create(canvas: HTMLCanvasElement, luts: LutStore): Promise<WebGPUCompositor | null> {
    if (typeof navigator === "undefined" || !("gpu" in navigator) || !navigator.gpu) return null;
    let adapter: GPUAdapter | null = null;
    try {
      adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    } catch {
      return null;
    }
    if (!adapter) return null;
    const limits: Record<string, number> = {};
    // Allow 8K exports when the adapter can.
    if (adapter.limits.maxTextureDimension2D >= 16384) limits.maxTextureDimension2D = 16384;
    let device: GPUDevice;
    try {
      device = await adapter.requestDevice({ requiredLimits: limits });
    } catch {
      return null;
    }
    const ctx = canvas.getContext("webgpu");
    if (!ctx) { device.destroy(); return null; }
    const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info;
    const name = info ? [info.description, info.vendor && info.architecture ? `${info.vendor} ${info.architecture}` : info.vendor].find((s) => s && s.trim()) ?? "WebGPU adapter" : "WebGPU adapter";
    return new WebGPUCompositor(device, ctx, name, luts);
  }

  /* ---------------------------- pipelines ---------------------------- */

  private pipeline(key: string, code: string, format: GPUTextureFormat): GPURenderPipeline {
    const k = `${key}|${format}`;
    let p = this.pipelines.get(k);
    if (!p) {
      const module = this.device.createShaderModule({ code, label: key });
      p = this.device.createRenderPipeline({
        layout: "auto",
        label: key,
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format }] },
        primitive: { topology: "triangle-list" },
      });
      this.pipelines.set(k, p);
    }
    return p;
  }

  private uniform(data: Float32Array): GPUBufferBinding {
    if (this.ringOffset + SLOT > UNIFORM_RING) this.ringOffset = 0;
    const offset = this.ringOffset;
    this.device.queue.writeBuffer(this.ring, offset, data.buffer, data.byteOffset, data.byteLength);
    this.ringOffset += Math.ceil(data.byteLength / 256) * 256;
    return { buffer: this.ring, offset, size: data.byteLength };
  }

  private pass(enc: GPUCommandEncoder, target: GPUTextureView, pipe: GPURenderPipeline, entries: GPUBindGroupEntry[], clear?: GPUColor): void {
    const bind = this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: target, loadOp: clear ? "clear" : "load", clearValue: clear ?? { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }] });
    rp.setPipeline(pipe);
    rp.setBindGroup(0, bind);
    rp.draw(3);
    rp.end();
  }

  private clearTex(enc: GPUCommandEncoder, tex: GPUTexture, c: GPUColor): void {
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: "clear", clearValue: c, storeOp: "store" }] });
    rp.end();
  }

  /* ----------------------------- sources ----------------------------- */

  private bitmapTexture(src: Extract<LayerSource, { kind: "bitmap" }>): GPUTexture {
    const hit = this.bitmaps.get(src.key);
    const w = Math.max(1, Math.round(src.width)), h = Math.max(1, Math.round(src.height));
    if (hit && hit.version === src.version && hit.w === w && hit.h === h) { hit.used = performance.now(); return hit.tex; }
    hit?.tex.destroy();
    const tex = this.device.createTexture({
      size: { width: w, height: h }, format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (typeof ImageData !== "undefined" && src.image instanceof ImageData) {
      this.device.queue.writeTexture({ texture: tex }, src.image.data, { bytesPerRow: src.image.width * 4 }, { width: w, height: h });
    } else {
      this.device.queue.copyExternalImageToTexture({ source: src.image as GPUCopyExternalImageSource }, { texture: tex, premultipliedAlpha: !!src.premultiplied }, { width: w, height: h });
    }
    this.bitmaps.set(src.key, { tex, version: src.version, w, h, used: performance.now() });
    return tex;
  }

  private lutTexture(run: EffectRun): GPUTexture {
    if (!run.aux) return this.zeroTex;
    const data = this.luts_.get(run.aux);
    if (!data) return this.zeroTex;
    const hit = this.luts.get(data.key);
    if (hit) { hit.used = performance.now(); return hit.tex; }
    const tex = this.device.createTexture({ size: { width: data.width, height: data.height }, format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.device.queue.writeTexture({ texture: tex }, data.data as Uint8Array<ArrayBuffer>, { bytesPerRow: data.width * 4 }, { width: data.width, height: data.height });
    if (this.luts.size > 128) { // animated mask paths make a new texture per frame
      let oldK = "", oldT = Infinity;
      for (const [k, v] of this.luts) if (v.used < oldT) { oldT = v.used; oldK = k; }
      const v = this.luts.get(oldK); if (v) { v.tex.destroy(); this.luts.delete(oldK); }
    }
    this.luts.set(data.key, { tex, version: 0, w: data.width, h: data.height, used: performance.now() });
    return tex;
  }

  /* ------------------------------ layers ----------------------------- */

  private layerUniform(m: number[], crop: number[], srcW: number, srcH: number, opacity: number, blend: number, transfer: number, rotation: number, flags: number, mix: number, color: number[], gamut: number[]): Float32Array {
    const u = new Float32Array(40);
    u.set([m[0]!, m[1]!, m[2]!, 0, m[3]!, m[4]!, m[5]!, 0], 0);
    u.set(crop, 8);
    u.set([srcW, srcH, 0, 0], 12);
    u.set([opacity, blend, transfer, rotation / 90], 16);
    u.set([flags, mix, 0, 0], 20);
    u.set(color, 24);
    u.set([gamut[0]!, gamut[1]!, gamut[2]!, 0, gamut[3]!, gamut[4]!, gamut[5]!, 0, gamut[6]!, gamut[7]!, gamut[8]!, 0], 28);
    return u;
  }

  /** Draw `src` (with matrix m) blended over dst into out. dst may be null (transparent). */
  private drawSource(enc: GPUCommandEncoder, src: LayerSource | { kind: "texture"; tex: GPUTexture; w: number; h: number },
    m: number[], crop: number[], opacity: number, blend: number, rotation: number, working: "rec709" | "rec2020",
    dst: GPUTexture | null, out: GPUTexture): void {
    if (src.kind === "plan") {
      // Nested sequence: composite it first, then draw the result like any premultiplied texture.
      const tex = this.composite(enc, src.plan);
      this.drawSource(enc, { kind: "texture", tex, w: src.width, h: src.height }, m, crop, opacity, blend, rotation, working, dst, out);
      this.pool.release(tex);
      return;
    }
    let flags = dst ? 0 : LAYER_FLAG_NO_DST;
    let transfer = 0, srcW = 1, srcH = 1, mix = 0;
    let color = [0, 0, 0, 0];
    let gamut = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: this.sampler }];
    let pipe: GPURenderPipeline;
    if (src.kind === "video" && this.videoMode !== "copy" && this.videoMode !== "canvas") {
      pipe = this.pipeline("layer-ext", WGSL_LAYER_EXT, ACC_FORMAT);
      const probe = this.videoMode === "unverified";
      if (probe) { this.videoMode = "probing"; this.device.pushErrorScope("validation"); }
      const ext = this.device.importExternalTexture({ source: src.frame });
      const ext2 = src.frameB ? this.device.importExternalTexture({ source: src.frameB }) : ext;
      if (probe) {
        void this.device.popErrorScope().then((err) => {
          if (err) {
            console.warn(`[engine] zero-copy video import failed (${err.message.split("\n")[0]}); uploading frames through a canvas`);
            this.videoMode = "canvas";
            this.onNeedsRedraw?.();
          } else this.videoMode = "external";
        }).catch(() => undefined);
      }
      entries.push({ binding: 1, resource: ext }, { binding: 2, resource: ext2 });
      if (src.frameB) { flags |= LAYER_FLAG_FRAME_B; mix = src.mix ?? 0; }
      transfer = src.transfer; srcW = src.width; srcH = src.height;
      gamut = gamutMatrix(src.gamut, working);
    } else if (src.kind === "video") {
      // Fallback: copy the frame(s) into regular textures.
      pipe = this.pipeline("layer-tex", WGSL_LAYER_TEX, ACC_FORMAT);
      const a = this.copyVideo(src.frame, 0).createView();
      const b = src.frameB ? this.copyVideo(src.frameB, 1).createView() : a;
      entries.push({ binding: 1, resource: a }, { binding: 2, resource: b });
      if (src.frameB) { flags |= LAYER_FLAG_FRAME_B; mix = src.mix ?? 0; }
      transfer = src.transfer; srcW = src.width; srcH = src.height;
      gamut = gamutMatrix(src.gamut, working);
    } else {
      pipe = this.pipeline("layer-tex", WGSL_LAYER_TEX, ACC_FORMAT);
      let tex: GPUTexture;
      if (src.kind === "solid") {
        tex = this.zeroTex;
        flags |= LAYER_FLAG_SOLID;
        color = [src.color[0], src.color[1], src.color[2], src.color[3]];
      } else if (src.kind === "bitmap") {
        tex = this.bitmapTexture(src);
        transfer = src.transfer; srcW = src.width; srcH = src.height;
        gamut = gamutMatrix(src.gamut, working);
        if (src.premultiplied) flags |= LAYER_FLAG_PREMULTIPLIED;
      } else {
        tex = src.tex;
        srcW = src.w; srcH = src.h;
        flags |= LAYER_FLAG_PREMULTIPLIED;
      }
      const view = tex.createView();
      entries.push({ binding: 1, resource: view }, { binding: 2, resource: view });
    }
    entries.push({ binding: 3, resource: (dst ?? this.zeroTex).createView() });
    entries.push({ binding: 4, resource: this.uniform(this.layerUniform(m, crop, srcW, srcH, opacity, blend, transfer, rotation, flags, mix, color, gamut)) });
    this.pass(enc, out.createView(), pipe, entries);
  }

  private videoMode: "unverified" | "probing" | "external" | "copy" | "canvas" =
    ((globalThis as { __apexVideoUpload?: string }).__apexVideoUpload as "copy" | "canvas" | undefined) ?? "unverified";
  private frameCanvas: OffscreenCanvas | null = null;
  private frameCtx: OffscreenCanvasRenderingContext2D | null = null;
  private videoCopies: (GPUTexture | null)[] = [];
  private videoCopyIndex = 0;
  /** The backend changed strategy and the last frame should be re-rendered. */
  onNeedsRedraw: (() => void) | null = null;

  private copyVideo(frame: VideoFrame, _slot: number): GPUTexture {
    const w = Math.max(1, frame.displayWidth), h = Math.max(1, frame.displayHeight);
    // A small ring so several video layers in one frame don't overwrite each other.
    const i = this.videoCopyIndex = (this.videoCopyIndex + 1) % 8;
    let tex = this.videoCopies[i] ?? null;
    if (!tex || tex.width !== w || tex.height !== h) {
      tex?.destroy();
      tex = this.device.createTexture({ size: { width: w, height: h }, format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
      this.videoCopies[i] = tex;
    }
    if (this.videoMode === "canvas") {
      // Last resort: rasterise through a 2D canvas (CPU-side copy, always works).
      if (!this.frameCanvas || this.frameCanvas.width !== w || this.frameCanvas.height !== h) {
        this.frameCanvas = new OffscreenCanvas(w, h);
        this.frameCtx = this.frameCanvas.getContext("2d");
      }
      this.frameCtx?.drawImage(frame, 0, 0, w, h);
      this.device.queue.copyExternalImageToTexture({ source: this.frameCanvas }, { texture: tex }, { width: w, height: h });
      return tex;
    }
    this.device.queue.copyExternalImageToTexture({ source: frame }, { texture: tex }, { width: w, height: h });
    return tex;
  }

  private runEffects(enc: GPUCommandEncoder, input: GPUTexture, w: number, h: number, effects: EffectRun[], plan: FramePlan): GPUTexture {
    let cur = input;
    for (const run of effects) {
      const orig = cur;
      const lut = this.lutTexture(run);
      let passIndex = 0;
      for (const p of run.passes) {
        const sh = EFFECT_SHADERS[p.shader];
        if (!sh) continue;
        const out = this.pool.acquire(w, h);
        const pipe = this.pipeline(`fx-${p.shader}`, wgslEffect(sh.wgsl), ACC_FORMAT);
        const u = new Float32Array(72);
        u.set(p.p, 0);
        u.set([w, h, 1 / w, 1 / h], 64);
        u.set([plan.time / 705_600_000, plan.seed, plan.scale, passIndex++], 68);
        this.pass(enc, out.createView(), pipe, [
          { binding: 0, resource: this.sampler },
          { binding: 1, resource: cur.createView() },
          { binding: 2, resource: orig.createView() },
          { binding: 3, resource: lut.createView() },
          { binding: 4, resource: this.uniform(u) },
        ]);
        if (cur !== input && cur !== orig) this.pool.release(cur);
        cur = out;
      }
      if (orig !== input && orig !== cur) this.pool.release(orig);
    }
    return cur;
  }

  /** Draw one clip layer over `dst` into `out`. */
  private drawLayer(enc: GPUCommandEncoder, L: LayerDraw, plan: FramePlan, dst: GPUTexture | null, out: GPUTexture): void {
    if (L.effects.length === 0) {
      this.drawSource(enc, L.source, L.uv, L.crop, L.opacity, L.blend, L.rotation, plan.working, dst, out);
      return;
    }
    const pad = Math.max(0, Math.ceil(L.pad));
    const bw = Math.max(1, L.box[0]), bh = Math.max(1, L.box[1]);
    const cw = Math.min(8192, Math.max(1, Math.ceil(bw + 2 * pad))), ch = Math.min(8192, Math.max(1, Math.ceil(bh + 2 * pad)));
    const clip = this.pool.acquire(cw, ch);
    // Clip space: texel → layer uv.
    const toLayer = [1 / bw, 0, -pad / bw, 0, 1 / bh, -pad / bh];
    this.drawSource(enc, L.source, toLayer, L.crop, 1, 0, L.rotation, plan.working, null, clip);
    const fx = this.runEffects(enc, clip, cw, ch, L.effects, plan);
    // Output px → padded clip uv.
    const sx = bw / cw, sy = bh / ch, ox = pad / cw, oy = pad / ch;
    const m = [L.uv[0] * sx, L.uv[1] * sx, L.uv[2] * sx + ox, L.uv[3] * sy, L.uv[4] * sy, L.uv[5] * sy + oy];
    this.drawSource(enc, { kind: "texture", tex: fx, w: cw, h: ch }, m, [0, 0, 0, 0], L.opacity, L.blend, 0, plan.working, dst, out);
    if (fx !== clip) this.pool.release(fx);
    this.pool.release(clip);
  }

  private transition(enc: GPUCommandEncoder, shader: string, params: number[][], progress: number, a: GPUTexture, b: GPUTexture, out: GPUTexture, w: number, h: number): void {
    const sh = TRANSITION_SHADERS[shader] ?? TRANSITION_SHADERS.cross!;
    const pipe = this.pipeline(`tx-${shader}`, wgslTransition(sh.wgsl), ACC_FORMAT);
    const u = new Float32Array(24);
    params.slice(0, 4).forEach((p, i) => u.set(p.slice(0, 4), i * 4));
    u.set([w, h, 1 / w, 1 / h], 16);
    u.set([progress, 0, 0, 0], 20);
    this.pass(enc, out.createView(), pipe, [
      { binding: 0, resource: this.sampler },
      { binding: 1, resource: a.createView() },
      { binding: 2, resource: b.createView() },
      { binding: 3, resource: this.uniform(u) },
    ]);
  }

  render(plan: FramePlan, slot: "program" | "offline"): void {
    if (this.disposed) return;
    const W = Math.max(1, Math.round(plan.width)), H = Math.max(1, Math.round(plan.height));
    const enc = this.device.createCommandEncoder();
    const acc = this.composite(enc, plan);
    this.device.queue.submit([enc.finish()]);
    const t0 = performance.now();
    this.device.queue.onSubmittedWorkDone().then(() => { this.lastGpuMs = performance.now() - t0; }).catch(() => undefined);
    const prev = this.slots[slot];
    if (prev) this.pool.release(prev.tex);
    this.slots[slot] = { tex: acc, w: W, h: H, working: plan.working };
    this.ringOffset = 0;
  }

  /** Composite a plan into a pooled texture (the caller releases it). */
  private composite(enc: GPUCommandEncoder, plan: FramePlan): GPUTexture {
    const W = Math.max(1, Math.round(plan.width)), H = Math.max(1, Math.round(plan.height));
    let acc = this.pool.acquire(W, H);
    let spare = this.pool.acquire(W, H);
    const bg = plan.background;
    this.clearTex(enc, acc, { r: bg[0] * bg[3], g: bg[1] * bg[3], b: bg[2] * bg[3], a: bg[3] });
    const identity = [1 / W, 0, 0, 0, 1 / H, 0];
    for (const item of plan.items) {
      if (item.kind === "layer") {
        this.drawLayer(enc, item.layer, plan, acc, spare);
        [acc, spare] = [spare, acc];
      } else if (item.kind === "transition") {
        const a = this.pool.acquire(W, H), b = this.pool.acquire(W, H), t = this.pool.acquire(W, H);
        if (item.from) this.drawLayer(enc, item.from, plan, null, a); else this.clearTex(enc, a, { r: 0, g: 0, b: 0, a: 0 });
        this.drawLayer(enc, item.to, plan, null, b);
        this.transition(enc, item.shader, item.params, item.progress, a, b, t, W, H);
        this.drawSource(enc, { kind: "texture", tex: t, w: W, h: H }, identity, [0, 0, 0, 0], 1, item.blend, 0, plan.working, acc, spare);
        [acc, spare] = [spare, acc];
        this.pool.release(a); this.pool.release(b); this.pool.release(t);
      } else if (item.effects.length) {
        const fx = this.runEffects(enc, acc, W, H, item.effects, plan);
        if (fx !== acc) {
          this.transition(enc, "cross", [], item.opacity, acc, fx, spare, W, H);
          [acc, spare] = [spare, acc];
          this.pool.release(fx);
        }
      }
    }
    this.pool.release(spare);
    return acc;
  }

  hasProgramFrame(): boolean { return !!this.slots.program; }

  private outputUniform(rect: { x0: number; y0: number; x1: number; y1: number }, out: OutputSpec, working: "rec709" | "rec2020", alpha: boolean, dither: number): Float32Array {
    const g = gamutMatrix(working, out.gamut);
    const u = new Float32Array(24);
    u.set([rect.x0, rect.y0, rect.x1, rect.y1], 0);
    u.set([out.transfer, out.toneMap ? 1 : 0, dither, alpha ? 1 : 0], 4);
    u.set([0, 0, 0, 1], 8);
    u.set([g[0]!, g[1]!, g[2]!, 0, g[3]!, g[4]!, g[5]!, 0, g[6]!, g[7]!, g[8]!, 0], 12);
    return u;
  }

  setHdrOutput(on: boolean): boolean {
    if (this.disposed) return false;
    if (on) {
      try {
        this.context.configure({ device: this.device, format: "rgba16float", colorSpace: "srgb", toneMapping: { mode: "extended" }, alphaMode: "opaque" } as GPUCanvasConfiguration);
        const cfg = (this.context as GPUCanvasContext & { getConfiguration?: () => { toneMapping?: { mode?: string } } | null }).getConfiguration?.();
        // Browsers without HDR canvases ignore toneMapping; treat that as no HDR.
        if (cfg && cfg.toneMapping?.mode === "extended") { this.presentFormat = "rgba16float"; return true; }
      } catch { /* fall back to SDR */ }
    }
    this.context.configure({ device: this.device, format: this.canvasFormat, alphaMode: "opaque" });
    this.presentFormat = this.canvasFormat;
    return false;
  }

  present(canvasWidth: number, canvasHeight: number, out: OutputSpec): void {
    const s = this.slots.program;
    if (!s || this.disposed) return;
    const target = this.context.getCurrentTexture();
    const rect = letterbox(target.width, target.height, s.w, s.h);
    const enc = this.device.createCommandEncoder();
    const pipe = this.pipeline("output", WGSL_OUTPUT, this.presentFormat);
    this.pass(enc, target.createView(), pipe, [
      { binding: 0, resource: this.sampler },
      { binding: 1, resource: s.tex.createView() },
      { binding: 2, resource: this.uniform(this.outputUniform(rect, out, s.working, false, 1 / 255)) },
    ]);
    this.device.queue.submit([enc.finish()]);
    void canvasWidth; void canvasHeight;
  }

  private renderOutputTo(slot: "program" | "offline", target: GPUTexture, format: GPUTextureFormat, out: OutputSpec, alpha: boolean): void {
    const s = this.slots[slot];
    if (!s) throw new Error("Nothing rendered yet");
    const enc = this.device.createCommandEncoder();
    const pipe = this.pipeline("output", WGSL_OUTPUT, format);
    this.pass(enc, target.createView(), pipe, [
      { binding: 0, resource: this.sampler },
      { binding: 1, resource: s.tex.createView() },
      { binding: 2, resource: this.uniform(this.outputUniform({ x0: 0, y0: 0, x1: target.width, y1: target.height }, out, s.working, alpha, 0)) },
    ]);
    this.device.queue.submit([enc.finish()]);
  }

  private async readTexture(tex: GPUTexture, w: number, h: number): Promise<Uint8Array> {
    const bpr = Math.ceil((w * 4) / 256) * 256;
    const buf = this.device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, { width: w, height: h });
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) out.set(src.subarray(y * bpr, y * bpr + w * 4), y * w * 4);
    buf.unmap();
    buf.destroy();
    return out;
  }

  async readPixels(slot: "program" | "offline", w: number, h: number, out: OutputSpec): Promise<Uint8Array> {
    const tex = this.device.createTexture({ size: { width: w, height: h }, format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    try {
      this.renderOutputTo(slot, tex, "rgba8unorm", out, false);
      return await this.readTexture(tex, w, h);
    } finally {
      tex.destroy();
    }
  }

  private offscreen(w: number, h: number): { canvas: OffscreenCanvas; ctx: GPUCanvasContext; format: GPUTextureFormat } {
    const key = `${w}x${h}`;
    let c = this.bitmapCanvases.get(key);
    if (!c) {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("webgpu") as GPUCanvasContext | null;
      if (!ctx) throw new Error("OffscreenCanvas WebGPU context unavailable");
      const format: GPUTextureFormat = "rgba8unorm";
      ctx.configure({ device: this.device, format, alphaMode: "premultiplied", usage: GPUTextureUsage.RENDER_ATTACHMENT });
      c = { canvas, ctx, format };
      if (this.bitmapCanvases.size > 6) {
        const first = this.bitmapCanvases.keys().next().value as string;
        this.bitmapCanvases.delete(first);
      }
      this.bitmapCanvases.set(key, c);
    }
    return c;
  }

  async toBitmap(slot: "program" | "offline", w: number, h: number, out: OutputSpec, alpha = false): Promise<ImageBitmap> {
    // Read back through a buffer: transferToImageBitmap on a WebGPU OffscreenCanvas
    // returned blank frames on some drivers (seen with SwiftShader).
    const px = await this.readPixels(slot, w, h, out);
    if (!alpha) for (let i = 3; i < px.length; i += 4) px[i] = 255;
    return createImageBitmap(new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer, px.byteOffset, px.byteLength), w, h));
  }

  toVideoFrame(w: number, h: number, out: OutputSpec, timestampUs: number, durationUs: number, alpha = false): VideoFrame {
    const c = this.offscreen(w, h);
    this.renderOutputTo("offline", c.ctx.getCurrentTexture(), c.format, out, alpha);
    return new VideoFrame(c.canvas, { timestamp: timestampUs, duration: durationUs, alpha: alpha ? "keep" : "discard" });
  }

  async readRaw(fmt: RawFormat, w: number, h: number, out: OutputSpec, straightAlpha: boolean): Promise<Uint8Array> {
    const s = this.slots.offline;
    if (!s) throw new Error("Nothing rendered yet");
    const planes = packPlanes(fmt, w, h);
    const result = new Uint8Array(rawFrameBytes(fmt, w, h));
    const [kr, kb] = lumaCoefficients(out.gamut);
    const g = gamutMatrix(s.working, out.gamut);
    let offset = 0;
    for (let i = 0; i < planes.length; i++) {
      const pw = Math.max(1, Math.round(planes[i]!.w)), ph = Math.max(1, Math.round(planes[i]!.h));
      const tex = this.device.createTexture({ size: { width: pw, height: ph }, format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const enc = this.device.createCommandEncoder();
      const pipe = this.pipeline("pack", WGSL_PACK, "rgba8unorm");
      const u = new Float32Array(20);
      u.set([s.w, s.h, PACK_FORMAT_ID[fmt], i], 0);
      u.set([kr, kb, out.transfer, straightAlpha ? 1 : 0], 4);
      u.set([g[0]!, g[1]!, g[2]!, 0, g[3]!, g[4]!, g[5]!, 0, g[6]!, g[7]!, g[8]!, 0], 8);
      const bind = this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: s.tex.createView() },
        { binding: 1, resource: this.uniform(u) },
      ] });
      const rp = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }] });
      rp.setPipeline(pipe);
      rp.setBindGroup(0, bind);
      rp.draw(3);
      rp.end();
      this.device.queue.submit([enc.finish()]);
      const bytes = await this.readTexture(tex, pw, ph);
      tex.destroy();
      result.set(bytes.subarray(0, Math.min(bytes.length, result.length - offset)), offset);
      offset += bytes.length;
    }
    return result;
  }

  trim(): void {
    this.pool.trim();
    const now = performance.now();
    for (const [k, v] of this.bitmaps) if (now - v.used > 10_000) { v.tex.destroy(); this.bitmaps.delete(k); }
    for (const [k, v] of this.luts) if (now - v.used > 60_000) { v.tex.destroy(); this.luts.delete(k); }
  }

  memoryMB(): number {
    let bytes = this.pool.bytes();
    for (const v of this.bitmaps.values()) bytes += v.w * v.h * 4;
    return Math.round(bytes / (1024 * 1024));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pool.destroy();
    for (const v of this.bitmaps.values()) v.tex.destroy();
    for (const t of this.videoCopies) t?.destroy();
    for (const v of this.luts.values()) v.tex.destroy();
    this.ring.destroy();
    this.zeroTex.destroy();
    try { this.context.unconfigure(); } catch { /* ignore */ }
    this.device.destroy();
  }
}
