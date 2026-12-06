/**
 * WebGL2 compositor (fallback when WebGPU is unavailable, e.g. many Linux
 * setups and headless CI). Executes the same frame plans with GLSL ports of
 * every shader; RGBA16F accumulators when EXT_color_buffer_float exists.
 */
import { EFFECT_SHADERS } from "../effects/video-effects";
import { TRANSITION_SHADERS } from "../effects/transitions";
import type { Compositor } from "./compositor";
import { letterbox } from "./compositor";
import type { LutStore } from "./lut-store";
import { gamutMatrix, rawFrameBytes, type EffectRun, type FramePlan, type LayerDraw, type LayerSource, type OutputSpec, type RawFormat } from "./plan";
import {
  GLSL_FULLSCREEN_VS, GLSL_LAYER_FS, GLSL_LAYER_VS, GLSL_OUTPUT_FS, GLSL_PACK_FS, LAYER_FLAG_FRAME_B, LAYER_FLAG_NO_DST,
  LAYER_FLAG_PREMULTIPLIED, LAYER_FLAG_SOLID, PACK_FORMAT_ID, glslEffect, glslTransition, lumaCoefficients, packPlanes,
} from "./shaders";

interface Target { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number; inUse: boolean; lastUsed: number; float: boolean }
interface Program { prog: WebGLProgram; uniforms: Map<string, WebGLUniformLocation | null> }

export class WebGL2Compositor implements Compositor {
  readonly kind = "webgl2" as const;
  readonly gpuName: string;
  onDeviceLost: ((reason: string) => void) | null = null;
  onNeedsRedraw: (() => void) | null = null;
  private programs = new Map<string, Program>();
  private targets: Target[] = [];
  private bitmaps = new Map<string, { tex: WebGLTexture; version: number; w: number; h: number; used: number }>();
  private luts = new Map<string, { tex: WebGLTexture; used: number }>();
  private videoTex: WebGLTexture[] = [];
  private videoTexIndex = 0;
  private zeroTex: WebGLTexture;
  private vao: WebGLVertexArrayObject;
  private floatTargets: boolean;
  private slots: Record<"program" | "offline", Target | null> = { program: null, offline: null };
  private working: "rec709" | "rec2020" = "rec709";
  private slotWorking: Record<"program" | "offline", "rec709" | "rec2020"> = { program: "rec709", offline: "rec709" };
  private disposed = false;
  /** WebGL2 has no portable GPU timer here; CPU submit time is used instead. */
  lastGpuMs = 0;
  readonly maxTextureSize: number;

  private constructor(private readonly gl: WebGL2RenderingContext, private readonly canvas: HTMLCanvasElement, private readonly lutStore: LutStore) {
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    this.gpuName = renderer || "WebGL2";
    this.maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
    this.floatTargets = !!gl.getExtension("EXT_color_buffer_float");
    gl.getExtension("OES_texture_float_linear");
    this.vao = gl.createVertexArray()!;
    this.zeroTex = this.makeTexture(1, 1, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); if (!this.disposed) this.onDeviceLost?.("WebGL context lost"); });
  }

  static create(canvas: HTMLCanvasElement, luts: LutStore): WebGL2Compositor | null {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: "high-performance" });
    if (!gl) return null;
    return new WebGL2Compositor(gl, canvas, luts);
  }

  /** True when accumulators are 8-bit (no EXT_color_buffer_float): expect banding. */
  get lowPrecision(): boolean { return !this.floatTargets; }

  /* ----------------------------- plumbing ----------------------------- */

  private makeTexture(w: number, h: number, float: boolean, filter = true): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private acquire(w: number, h: number, float = this.floatTargets): Target {
    const now = performance.now();
    for (const t of this.targets) if (!t.inUse && t.w === w && t.h === h && t.float === float) { t.inUse = true; t.lastUsed = now; return t; }
    const gl = this.gl;
    const tex = this.makeTexture(w, h, float);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const t: Target = { tex, fbo, w, h, inUse: true, lastUsed: now, float };
    this.targets.push(t);
    return t;
  }

  private release(t: Target | null): void { if (t) t.inUse = false; }

  private program(key: string, vs: string, fs: string): Program {
    let p = this.programs.get(key);
    if (p) return p;
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s);
        gl.deleteShader(s);
        throw new Error(`Shader ${key} failed to compile: ${log}`);
      }
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Program ${key} failed to link: ${gl.getProgramInfoLog(prog)}`);
    p = { prog, uniforms: new Map() };
    this.programs.set(key, p);
    return p;
  }

  private use(p: Program): void { this.gl.useProgram(p.prog); }
  private loc(p: Program, name: string): WebGLUniformLocation | null {
    if (!p.uniforms.has(name)) p.uniforms.set(name, this.gl.getUniformLocation(p.prog, name));
    return p.uniforms.get(name) ?? null;
  }
  private bindTex(p: Program, name: string, unit: number, tex: WebGLTexture): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.loc(p, name), unit);
  }
  private draw(target: Target | null, w: number, h: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  private clear(t: Target, c: [number, number, number, number]): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, t.w, t.h);
    gl.clearColor(c[0], c[1], c[2], c[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /* ----------------------------- sources ----------------------------- */

  private uploadVideo(frame: VideoFrame): WebGLTexture {
    const gl = this.gl;
    if (this.videoTex.length < 8) this.videoTex.push(this.makeTexture(1, 1, false));
    const tex = this.videoTex[this.videoTexIndex++ % this.videoTex.length]!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, frame as unknown as TexImageSource);
    return tex;
  }

  private bitmapTexture(src: Extract<LayerSource, { kind: "bitmap" }>): WebGLTexture {
    const hit = this.bitmaps.get(src.key);
    const w = Math.max(1, Math.round(src.width)), h = Math.max(1, Math.round(src.height));
    if (hit && hit.version === src.version && hit.w === w && hit.h === h) { hit.used = performance.now(); return hit.tex; }
    const gl = this.gl;
    const tex = hit?.tex ?? this.makeTexture(1, 1, false);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src.image as TexImageSource);
    this.bitmaps.set(src.key, { tex, version: src.version, w, h, used: performance.now() });
    return tex;
  }

  private lutTexture(run: EffectRun): WebGLTexture {
    if (!run.aux) return this.zeroTex;
    const data = this.lutStore.get(run.aux);
    if (!data) return this.zeroTex;
    const hit = this.luts.get(data.key);
    if (hit) { hit.used = performance.now(); return hit.tex; }
    const gl = this.gl;
    const tex = this.makeTexture(1, 1, false);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, data.width, data.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data.data);
    if (this.luts.size > 128) { // animated mask paths make a new texture per frame
      let oldK = "", oldT = Infinity;
      for (const [k, v] of this.luts) if (v.used < oldT) { oldT = v.used; oldK = k; }
      const v = this.luts.get(oldK); if (v) { this.gl.deleteTexture(v.tex); this.luts.delete(oldK); }
    }
    this.luts.set(data.key, { tex, used: performance.now() });
    return tex;
  }

  /* ------------------------------ layers ----------------------------- */

  private drawSource(src: LayerSource | { kind: "texture"; tex: WebGLTexture; w: number; h: number },
    m: number[], crop: number[], opacity: number, blend: number, rotation: number, dst: Target | null, out: Target): void {
    if (src.kind === "plan") {
      // Nested sequence: composite it first, then draw the result like any premultiplied texture.
      const t = this.composite(src.plan);
      this.drawSource({ kind: "texture", tex: t.tex, w: src.width, h: src.height }, m, crop, opacity, blend, rotation, dst, out);
      this.release(t);
      return;
    }
    const gl = this.gl;
    const p = this.program("layer", GLSL_LAYER_VS, GLSL_LAYER_FS);
    this.use(p);
    let flags = dst ? 0 : LAYER_FLAG_NO_DST;
    let transfer = 0, srcW = 1, srcH = 1, mix = 0;
    let color = [0, 0, 0, 0];
    let gamut = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    let tex1: WebGLTexture = this.zeroTex, tex2: WebGLTexture = this.zeroTex;
    if (src.kind === "video") {
      tex1 = this.uploadVideo(src.frame);
      tex2 = src.frameB ? this.uploadVideo(src.frameB) : tex1;
      if (src.frameB) { flags |= LAYER_FLAG_FRAME_B; mix = src.mix ?? 0; }
      transfer = src.transfer; srcW = src.width; srcH = src.height;
      gamut = gamutMatrix(src.gamut, this.working);
    } else if (src.kind === "solid") {
      flags |= LAYER_FLAG_SOLID;
      color = [src.color[0], src.color[1], src.color[2], src.color[3]];
    } else if (src.kind === "bitmap") {
      tex1 = tex2 = this.bitmapTexture(src);
      transfer = src.transfer; srcW = src.width; srcH = src.height;
      gamut = gamutMatrix(src.gamut, this.working);
      if (src.premultiplied) flags |= LAYER_FLAG_PREMULTIPLIED;
    } else {
      tex1 = tex2 = src.tex;
      srcW = src.w; srcH = src.h;
      flags |= LAYER_FLAG_PREMULTIPLIED;
    }
    this.bindTex(p, "srcT", 0, tex1);
    this.bindTex(p, "src2T", 1, tex2);
    this.bindTex(p, "dstT", 2, dst ? dst.tex : this.zeroTex);
    gl.uniform4f(this.loc(p, "u_m0"), m[0]!, m[1]!, m[2]!, 0);
    gl.uniform4f(this.loc(p, "u_m1"), m[3]!, m[4]!, m[5]!, 0);
    gl.uniform4f(this.loc(p, "u_crop"), crop[0]!, crop[1]!, crop[2]!, crop[3]!);
    gl.uniform4f(this.loc(p, "u_size"), srcW, srcH, out.w, out.h);
    gl.uniform4f(this.loc(p, "u_a"), opacity, blend, transfer, rotation / 90);
    gl.uniform4f(this.loc(p, "u_b"), flags, mix, 0, 0);
    gl.uniform4f(this.loc(p, "u_color"), color[0]!, color[1]!, color[2]!, color[3]!);
    gl.uniform4f(this.loc(p, "u_g0"), gamut[0]!, gamut[1]!, gamut[2]!, 0);
    gl.uniform4f(this.loc(p, "u_g1"), gamut[3]!, gamut[4]!, gamut[5]!, 0);
    gl.uniform4f(this.loc(p, "u_g2"), gamut[6]!, gamut[7]!, gamut[8]!, 0);
    this.draw(out, out.w, out.h);
  }

  private runEffects(input: Target, effects: EffectRun[], plan: FramePlan): Target {
    const gl = this.gl;
    let cur = input;
    for (const run of effects) {
      const orig = cur;
      const lut = this.lutTexture(run);
      let passIndex = 0;
      for (const pr of run.passes) {
        const sh = EFFECT_SHADERS[pr.shader];
        if (!sh) continue;
        const out = this.acquire(input.w, input.h);
        const p = this.program(`fx-${pr.shader}`, GLSL_FULLSCREEN_VS, glslEffect(sh.glsl));
        this.use(p);
        this.bindTex(p, "srcT", 0, cur.tex);
        this.bindTex(p, "origT", 1, orig.tex);
        this.bindTex(p, "lutT", 2, lut);
        gl.uniform4fv(this.loc(p, "u_p"), pr.p);
        gl.uniform4f(this.loc(p, "u_res"), out.w, out.h, 1 / out.w, 1 / out.h);
        gl.uniform4f(this.loc(p, "u_misc"), plan.time / 705_600_000, plan.seed, plan.scale, passIndex++);
        this.draw(out, out.w, out.h);
        if (cur !== input && cur !== orig) this.release(cur);
        cur = out;
      }
      if (orig !== input && orig !== cur) this.release(orig);
    }
    return cur;
  }

  private drawLayer(L: LayerDraw, plan: FramePlan, dst: Target | null, out: Target): void {
    if (L.effects.length === 0) {
      this.drawSource(L.source, L.uv, L.crop, L.opacity, L.blend, L.rotation, dst, out);
      return;
    }
    const pad = Math.max(0, Math.ceil(L.pad));
    const bw = Math.max(1, L.box[0]), bh = Math.max(1, L.box[1]);
    const cw = Math.min(8192, Math.max(1, Math.ceil(bw + 2 * pad))), ch = Math.min(8192, Math.max(1, Math.ceil(bh + 2 * pad)));
    const clip = this.acquire(cw, ch);
    this.drawSource(L.source, [1 / bw, 0, -pad / bw, 0, 1 / bh, -pad / bh], L.crop, 1, 0, L.rotation, null, clip);
    const fx = this.runEffects(clip, L.effects, plan);
    const sx = bw / cw, sy = bh / ch, ox = pad / cw, oy = pad / ch;
    const m = [L.uv[0] * sx, L.uv[1] * sx, L.uv[2] * sx + ox, L.uv[3] * sy, L.uv[4] * sy, L.uv[5] * sy + oy];
    this.drawSource({ kind: "texture", tex: fx.tex, w: cw, h: ch }, m, [0, 0, 0, 0], L.opacity, L.blend, 0, dst, out);
    if (fx !== clip) this.release(fx);
    this.release(clip);
  }

  private transition(shader: string, params: number[][], progress: number, a: Target, b: Target, out: Target): void {
    const gl = this.gl;
    const sh = TRANSITION_SHADERS[shader] ?? TRANSITION_SHADERS.cross!;
    const p = this.program(`tx-${shader}`, GLSL_FULLSCREEN_VS, glslTransition(sh.glsl));
    this.use(p);
    this.bindTex(p, "aT", 0, a.tex);
    this.bindTex(p, "bT", 1, b.tex);
    const u = new Float32Array(16);
    params.slice(0, 4).forEach((v, i) => u.set(v.slice(0, 4), i * 4));
    gl.uniform4fv(this.loc(p, "u_p"), u);
    gl.uniform4f(this.loc(p, "u_res"), out.w, out.h, 1 / out.w, 1 / out.h);
    gl.uniform4f(this.loc(p, "u_misc"), progress, 0, 0, 0);
    this.draw(out, out.w, out.h);
  }

  render(plan: FramePlan, slot: "program" | "offline"): void {
    if (this.disposed || this.gl.isContextLost()) return;
    const acc = this.composite(plan);
    this.release(this.slots[slot]);
    this.slots[slot] = acc;
    this.slotWorking[slot] = plan.working;
  }

  /** Composite a plan into a pooled target (the caller releases it). */
  private composite(plan: FramePlan): Target {
    const W = Math.max(1, Math.round(plan.width)), H = Math.max(1, Math.round(plan.height));
    this.working = plan.working;
    let acc = this.acquire(W, H);
    let spare = this.acquire(W, H);
    const bg = plan.background;
    this.clear(acc, [bg[0] * bg[3], bg[1] * bg[3], bg[2] * bg[3], bg[3]]);
    const identity = [1 / W, 0, 0, 0, 1 / H, 0];
    for (const item of plan.items) {
      if (item.kind === "layer") {
        this.drawLayer(item.layer, plan, acc, spare);
        [acc, spare] = [spare, acc];
      } else if (item.kind === "transition") {
        const a = this.acquire(W, H), b = this.acquire(W, H), t = this.acquire(W, H);
        if (item.from) this.drawLayer(item.from, plan, null, a); else this.clear(a, [0, 0, 0, 0]);
        this.drawLayer(item.to, plan, null, b);
        this.transition(item.shader, item.params, item.progress, a, b, t);
        this.drawSource({ kind: "texture", tex: t.tex, w: W, h: H }, identity, [0, 0, 0, 0], 1, item.blend, 0, acc, spare);
        [acc, spare] = [spare, acc];
        this.release(a); this.release(b); this.release(t);
      } else if (item.effects.length) {
        const fx = this.runEffects(acc, item.effects, plan);
        if (fx !== acc) {
          this.transition("cross", [], item.opacity, acc, fx, spare);
          [acc, spare] = [spare, acc];
          this.release(fx);
        }
      }
    }
    this.release(spare);
    return acc;
  }

  hasProgramFrame(): boolean { return !!this.slots.program; }

  private output(slot: "program" | "offline", target: Target | null, tw: number, th: number, rect: { x0: number; y0: number; x1: number; y1: number }, out: OutputSpec, alpha: boolean, flip: boolean, dither: number): void {
    const s = this.slots[slot];
    if (!s) throw new Error("Nothing rendered yet");
    const gl = this.gl;
    const p = this.program("output", GLSL_FULLSCREEN_VS, GLSL_OUTPUT_FS);
    this.use(p);
    this.bindTex(p, "accT", 0, s.tex);
    const g = gamutMatrix(this.slotWorking[slot], out.gamut);
    gl.uniform4f(this.loc(p, "u_rect"), rect.x0, rect.y0, rect.x1, rect.y1);
    gl.uniform4f(this.loc(p, "u_p"), out.transfer, out.toneMap ? 1 : 0, dither, alpha ? 1 : 0);
    gl.uniform4f(this.loc(p, "u_bg"), 0, 0, 0, 1);
    gl.uniform4f(this.loc(p, "u_g0"), g[0]!, g[1]!, g[2]!, 0);
    gl.uniform4f(this.loc(p, "u_g1"), g[3]!, g[4]!, g[5]!, 0);
    gl.uniform4f(this.loc(p, "u_g2"), g[6]!, g[7]!, g[8]!, 0);
    gl.uniform2f(this.loc(p, "u_target"), tw, th);
    gl.uniform1f(this.loc(p, "u_flip"), flip ? 1 : 0);
    this.draw(target, tw, th);
  }

  present(_cw: number, _ch: number, out: OutputSpec): void {
    const s = this.slots.program;
    if (!s || this.disposed || this.gl.isContextLost()) return;
    const tw = this.canvas.width, th = this.canvas.height;
    this.output("program", null, tw, th, letterbox(tw, th, s.w, s.h), out, false, true, 1 / 255);
  }

  private readTarget(t: Target): Uint8Array {
    const gl = this.gl;
    const px = new Uint8Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  }

  async readPixels(slot: "program" | "offline", w: number, h: number, out: OutputSpec): Promise<Uint8Array> {
    const t = this.acquire(w, h, false);
    try {
      this.output(slot, t, w, h, { x0: 0, y0: 0, x1: w, y1: h }, out, false, false, 0);
      return this.readTarget(t);
    } finally {
      this.release(t);
    }
  }

  async toBitmap(slot: "program" | "offline", w: number, h: number, out: OutputSpec, alpha = false): Promise<ImageBitmap> {
    const t = this.acquire(w, h, false);
    try {
      this.output(slot, t, w, h, { x0: 0, y0: 0, x1: w, y1: h }, out, alpha, false, 0);
      const px = this.readTarget(t);
      if (alpha) unpremultiplyInPlace(px);
      return await createImageBitmap(new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer), w, h));
    } finally {
      this.release(t);
    }
  }

  toVideoFrame(w: number, h: number, out: OutputSpec, timestampUs: number, durationUs: number, alpha = false): VideoFrame {
    const t = this.acquire(w, h, false);
    try {
      this.output("offline", t, w, h, { x0: 0, y0: 0, x1: w, y1: h }, out, alpha, false, 0);
      const px = this.readTarget(t);
      if (alpha) unpremultiplyInPlace(px);
      return new VideoFrame(px, { format: alpha ? "RGBA" : "RGBX", codedWidth: w, codedHeight: h, timestamp: timestampUs, duration: durationUs });
    } finally {
      this.release(t);
    }
  }

  async readRaw(fmt: RawFormat, w: number, h: number, out: OutputSpec, straightAlpha: boolean): Promise<Uint8Array> {
    const s = this.slots.offline;
    if (!s) throw new Error("Nothing rendered yet");
    const gl = this.gl;
    const result = new Uint8Array(rawFrameBytes(fmt, w, h));
    const planes = packPlanes(fmt, w, h);
    const [kr, kb] = lumaCoefficients(out.gamut);
    const g = gamutMatrix(this.slotWorking.offline, out.gamut);
    let offset = 0;
    const p = this.program("pack", GLSL_FULLSCREEN_VS, GLSL_PACK_FS);
    for (let i = 0; i < planes.length; i++) {
      const pw = Math.max(1, Math.round(planes[i]!.w)), ph = Math.max(1, Math.round(planes[i]!.h));
      const t = this.acquire(pw, ph, false);
      this.use(p);
      this.bindTex(p, "accT", 0, s.tex);
      gl.uniform4f(this.loc(p, "u_p0"), s.w, s.h, PACK_FORMAT_ID[fmt], i);
      gl.uniform4f(this.loc(p, "u_p1"), kr, kb, out.transfer, straightAlpha ? 1 : 0);
      gl.uniform4f(this.loc(p, "u_g0"), g[0]!, g[1]!, g[2]!, 0);
      gl.uniform4f(this.loc(p, "u_g1"), g[3]!, g[4]!, g[5]!, 0);
      gl.uniform4f(this.loc(p, "u_g2"), g[6]!, g[7]!, g[8]!, 0);
      this.draw(t, pw, ph);
      const bytes = this.readTarget(t);
      this.release(t);
      result.set(bytes.subarray(0, Math.min(bytes.length, result.length - offset)), offset);
      offset += bytes.length;
    }
    return result;
  }

  trim(): void {
    const gl = this.gl;
    const now = performance.now();
    this.targets = this.targets.filter((t) => {
      if (!t.inUse && now - t.lastUsed > 5000 && t !== this.slots.program && t !== this.slots.offline) {
        gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); return false;
      }
      return true;
    });
    for (const [k, v] of this.bitmaps) if (now - v.used > 10_000) { gl.deleteTexture(v.tex); this.bitmaps.delete(k); }
    for (const [k, v] of this.luts) if (now - v.used > 60_000) { gl.deleteTexture(v.tex); this.luts.delete(k); }
  }

  memoryMB(): number {
    let bytes = 0;
    for (const t of this.targets) bytes += t.w * t.h * (t.float ? 8 : 4);
    for (const v of this.bitmaps.values()) bytes += v.w * v.h * 4;
    return Math.round(bytes / (1024 * 1024));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    for (const t of this.targets) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); }
    for (const v of this.bitmaps.values()) gl.deleteTexture(v.tex);
    for (const v of this.luts.values()) gl.deleteTexture(v.tex);
    for (const t of this.videoTex) gl.deleteTexture(t);
    for (const p of this.programs.values()) gl.deleteProgram(p.prog);
    this.targets = [];
  }
}

function unpremultiplyInPlace(px: Uint8Array): void {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3]!;
    if (a > 0 && a < 255) {
      px[i] = Math.min(255, Math.round((px[i]! * 255) / a));
      px[i + 1] = Math.min(255, Math.round((px[i + 1]! * 255) / a));
      px[i + 2] = Math.min(255, Math.round((px[i + 2]! * 255) / a));
    }
  }
}
