/**
 * Video effect registry: descriptors (for the UI inspector) and GPU
 * implementations as passes. Every pass shader exists in WGSL and GLSL with the
 * same body so both compositor backends render identically.
 */
import type { EffectDescriptor, ParamDescriptor, ParamValue } from "@apex/contract";

export type EvaluatedParams = Record<string, ParamValue>;

/** One GPU pass: a shader id plus 16 vec4 of uniforms. */
export interface PassRun {
  shader: string;
  p: Float32Array;
  /** Downscale factor for this pass's output (1 = full clip-space resolution). */
  scale?: number;
}

export interface LutNeed { kind: "cube"; path: string }
export interface CurvesNeed { kind: "curves"; master: string; red: string; green: string; blue: string }
/** Polygon vertices (box uv, may lie outside 0..1) packed into a Nx1 texture. */
export interface PointsNeed { kind: "points"; points: string }
export type AuxNeed = LutNeed | CurvesNeed | PointsNeed;

export interface VideoEffectImpl {
  descriptor: EffectDescriptor;
  /** Passes for these params. pxScale = clip-space texels per sequence pixel. */
  passes(p: EvaluatedParams, pxScale: number, extra: EffectExtra): PassRun[];
  /** Padding (sequence px) the effect needs around the clip (blurs, shadows). */
  pad?(p: EvaluatedParams): number;
  /** Auxiliary texture (LUT / curves). */
  lut?(p: EvaluatedParams): AuxNeed | null;
}

/** Per-frame data computed outside the shader (e.g. stabilisation transforms). */
export interface EffectExtra {
  stabilize?: { dx: number; dy: number; angle: number; scale: number } | null;
  /** Edge length N of the loaded 3D LUT (0 = none loaded yet). */
  lutSize?: number;
  width: number;
  height: number;
  /** Clip box (unpadded) in clip-space texels. */
  boxW?: number;
  boxH?: number;
}

/* ------------------------------------------------------------------ */
/* Descriptor helpers                                                 */
/* ------------------------------------------------------------------ */

const num = (key: string, label: string, def: number, min: number, max: number, extra: Partial<ParamDescriptor> = {}): ParamDescriptor =>
  ({ key, label, type: "number", default: def, min, max, animatable: true, ...extra });
const pct = (key: string, label: string, def: number, extra: Partial<ParamDescriptor> = {}): ParamDescriptor =>
  ({ key, label, type: "percent", default: def, min: 0, max: 100, unit: "%", animatable: true, ...extra });
const angle = (key: string, label: string, def: number, extra: Partial<ParamDescriptor> = {}): ParamDescriptor =>
  ({ key, label, type: "angle", default: def, min: -360, max: 360, unit: "°", animatable: true, ...extra });
const color = (key: string, label: string, def: [number, number, number, number], extra: Partial<ParamDescriptor> = {}): ParamDescriptor =>
  ({ key, label, type: "color", default: def, animatable: true, ...extra });
const bool = (key: string, label: string, def: boolean, extra: Partial<ParamDescriptor> = {}): ParamDescriptor =>
  ({ key, label, type: "boolean", default: def, animatable: false, ...extra });

/* ------------------------------------------------------------------ */
/* Packing                                                            */
/* ------------------------------------------------------------------ */

export const n = (p: EvaluatedParams, k: string, d = 0): number => {
  const v = p[k];
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return d;
};
export const c4 = (p: EvaluatedParams, k: string, d: [number, number, number, number] = [0, 0, 0, 1]): [number, number, number, number] => {
  const v = p[k];
  return Array.isArray(v) && v.length >= 3 ? [v[0]!, v[1]!, v[2]!, v.length >= 4 ? (v as number[])[3]! : 1] : d;
};
export const v2 = (p: EvaluatedParams, k: string, d: [number, number] = [0, 0]): [number, number] => {
  const v = p[k];
  return Array.isArray(v) && v.length >= 2 ? [v[0]!, v[1]!] : d;
};

/** Build a 64-float uniform block from vec4 slots. */
export function pack(...slots: (number | readonly number[])[]): Float32Array {
  const out = new Float32Array(64);
  slots.forEach((s, i) => {
    if (i >= 16) return;
    if (typeof s === "number") out[i * 4] = s;
    else for (let j = 0; j < Math.min(4, s.length); j++) out[i * 4 + j] = s[j]!;
  });
  return out;
}

const blurPasses = (radiusTexels: number): PassRun[] => radiusTexels < 0.3 ? [] : [
  { shader: "blur1d", p: pack([1, 0, radiusTexels, 0]) },
  { shader: "blur1d", p: pack([0, 1, radiusTexels, 0]) },
];

/* ------------------------------------------------------------------ */
/* Shaders (fx bodies)                                                */
/* ------------------------------------------------------------------ */

export const EFFECT_SHADERS: Record<string, { wgsl: string; glsl: string }> = {
  gradmap: {
    // p0=(amount, invert, gain, gamma), p1/p2/p3 = shadow/mid/highlight colours (linear rgb)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  var l = clamp(toEnc(vec3f(luma(c.rgb))).x * P(0).z, 0.0, 1.0);
  l = pow(l, max(P(0).w, 0.01));
  if (P(0).y > 0.5) { l = 1.0 - l; }
  let lo = mix(P(1).rgb, P(2).rgb, smoothstep(0.0, 0.5, l));
  let o = mix(lo, P(3).rgb, smoothstep(0.5, 1.0, l));
  return premul(vec4f(mix(c.rgb, o, P(0).x), c.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  float l = clamp(toEnc(vec3(luma(c.rgb))).x * P(0).z, 0.0, 1.0);
  l = pow(l, max(P(0).w, 0.01));
  if (P(0).y > 0.5) { l = 1.0 - l; }
  vec3 lo = mix(P(1).rgb, P(2).rgb, smoothstep(0.0, 0.5, l));
  vec3 o = mix(lo, P(3).rgb, smoothstep(0.5, 1.0, l));
  return premul(vec4(mix(c.rgb, o, P(0).x), c.a));
}`,
  },
  scanlines: {
    // p0=(intensity, spacing texels, roll speed (spacings/s), flicker)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = S(uv);
  let sp = max(P(0).y, 1.0);
  let y = uv.y * RES().y / sp + TIME() * P(0).z;
  let line = 0.5 + 0.5 * cos(y * 6.2831853);
  let fl = 1.0 - P(0).w * hash12(vec2f(floor(TIME() * 30.0), SEED()));
  let k = (1.0 - P(0).x * line) * fl;
  return vec4f(c.rgb * k, c.a);
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = S(uv);
  float sp = max(P(0).y, 1.0);
  float y = uv.y * RES().y / sp + TIME() * P(0).z;
  float line = 0.5 + 0.5 * cos(y * 6.2831853);
  float fl = 1.0 - P(0).w * hash12(vec2(floor(TIME() * 30.0), SEED()));
  float k = (1.0 - P(0).x * line) * fl;
  return vec4(c.rgb * k, c.a);
}`,
  },
  mask: {
    // p0=(shape 0 rect/1 ellipse/2 path, feather px, expansion px, invert), p1=(cx, cy, w, h) box uv,
    // p2=(rotation rad, roundness 0..1, opacity 0..1, nPoints), p3=(boxW, boxH) texels. Path vertices in lut.
    wgsl: `fn maskPt(i: i32, n: i32) -> vec2f {
  let t = L(vec2f((f32(i) + 0.5) / f32(n), 0.5));
  return vec2f(t.r * 255.0 * 256.0 + t.g * 255.0, t.b * 255.0 * 256.0 + t.a * 255.0) / 65535.0 * 3.0 - 1.0;
}
fn fx(uv: vec2f) -> vec4f {
  let c = S(uv);
  let box = max(P(3).xy, vec2f(1.0));
  let p = uv * RES() - (RES() - box) * 0.5;
  var d = 0.0;
  if (P(0).x < 1.5) {
    let ctr = P(1).xy * box;
    let half = max(P(1).zw * box * 0.5, vec2f(0.5));
    let cs = cos(-P(2).x); let sn = sin(-P(2).x);
    let q0 = p - ctr;
    let q = vec2f(q0.x * cs - q0.y * sn, q0.x * sn + q0.y * cs);
    if (P(0).x < 0.5) {
      let r = P(2).y * min(half.x, half.y);
      let k = abs(q) - half + vec2f(r);
      d = length(max(k, vec2f(0.0))) + min(max(k.x, k.y), 0.0) - r;
    } else {
      let k = q / half;
      d = (length(k) - 1.0) * min(half.x, half.y);
    }
  } else {
    let n = i32(P(2).w);
    if (n < 3) { return c; }
    var v0 = maskPt(0, n) * box;
    var dd = dot(p - v0, p - v0);
    var s = 1.0;
    var j = n - 1;
    for (var i = 0; i < n; i = i + 1) {
      let vi = maskPt(i, n) * box; let vj = maskPt(j, n) * box;
      let e = vj - vi; let w = p - vi;
      let b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-6), 0.0, 1.0);
      dd = min(dd, dot(b, b));
      let c1 = p.y >= vi.y; let c2 = p.y < vj.y; let c3 = e.x * w.y > e.y * w.x;
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) { s = -s; }
      j = i;
    }
    d = s * sqrt(dd);
  }
  d = d - P(0).z;
  let f = max(P(0).y, 1.0);
  var m = 1.0 - smoothstep(-f * 0.5, f * 0.5, d);
  if (P(0).w > 0.5) { m = 1.0 - m; }
  m = mix(1.0, m, P(2).z);
  return c * m;
}`,
    glsl: `vec2 maskPt(int i, int n) {
  vec4 t = L(vec2((float(i) + 0.5) / float(n), 0.5));
  return vec2(t.r * 255.0 * 256.0 + t.g * 255.0, t.b * 255.0 * 256.0 + t.a * 255.0) / 65535.0 * 3.0 - 1.0;
}
vec4 fx(vec2 uv) {
  vec4 c = S(uv);
  vec2 box = max(P(3).xy, vec2(1.0));
  vec2 p = uv * RES() - (RES() - box) * 0.5;
  float d = 0.0;
  if (P(0).x < 1.5) {
    vec2 ctr = P(1).xy * box;
    vec2 hf = max(P(1).zw * box * 0.5, vec2(0.5));
    float cs = cos(-P(2).x); float sn = sin(-P(2).x);
    vec2 q0 = p - ctr;
    vec2 q = vec2(q0.x * cs - q0.y * sn, q0.x * sn + q0.y * cs);
    if (P(0).x < 0.5) {
      float r = P(2).y * min(hf.x, hf.y);
      vec2 k = abs(q) - hf + vec2(r);
      d = length(max(k, vec2(0.0))) + min(max(k.x, k.y), 0.0) - r;
    } else {
      vec2 k = q / hf;
      d = (length(k) - 1.0) * min(hf.x, hf.y);
    }
  } else {
    int n = int(P(2).w);
    if (n < 3) { return c; }
    vec2 v0 = maskPt(0, n) * box;
    float dd = dot(p - v0, p - v0);
    float s = 1.0;
    int j = n - 1;
    for (int i = 0; i < n; i++) {
      vec2 vi = maskPt(i, n) * box; vec2 vj = maskPt(j, n) * box;
      vec2 e = vj - vi; vec2 w = p - vi;
      vec2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-6), 0.0, 1.0);
      dd = min(dd, dot(b, b));
      bool c1 = p.y >= vi.y; bool c2 = p.y < vj.y; bool c3 = e.x * w.y > e.y * w.x;
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) { s = -s; }
      j = i;
    }
    d = s * sqrt(dd);
  }
  d = d - P(0).z;
  float f = max(P(0).y, 1.0);
  float m = 1.0 - smoothstep(-f * 0.5, f * 0.5, d);
  if (P(0).w > 0.5) { m = 1.0 - m; }
  m = mix(1.0, m, P(2).z);
  return c * m;
}`,
  },
  copy: {
    wgsl: `fn fx(uv: vec2f) -> vec4f { return S(uv); }`,
    glsl: `vec4 fx(vec2 uv) { return S(uv); }`,
  },
  basic: {
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  var rgb = c.rgb * exp2(P(0).x);
  let t = P(4).x / 100.0; let ti = P(5).x / 100.0;
  rgb = rgb * vec3f(1.0 + 0.25 * t, 1.0 - 0.2 * ti, 1.0 - 0.25 * t);
  let lp = toEnc(vec3f(luma(rgb))).x;
  let ws = 1.0 - smoothstep(0.0, 0.55, lp);
  let wh = smoothstep(0.45, 1.0, lp);
  rgb = rgb * (1.0 + P(3).x / 100.0 * ws) * (1.0 + 0.6 * P(2).x / 100.0 * wh);
  let k = 1.0 + P(1).x / 100.0;
  rgb = select(rgb, 0.18 * pow(max(rgb, vec3f(1e-6)) / 0.18, vec3f(k)), rgb > vec3f(0.0));
  let l = luma(rgb);
  rgb = mix(vec3f(l), rgb, P(6).x / 100.0);
  return premul(vec4f(max(rgb, vec3f(0.0)), c.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  vec3 rgb = c.rgb * exp2(P(0).x);
  float t = P(4).x / 100.0; float ti = P(5).x / 100.0;
  rgb = rgb * vec3(1.0 + 0.25 * t, 1.0 - 0.2 * ti, 1.0 - 0.25 * t);
  float lp = toEnc(vec3(luma(rgb))).x;
  float ws = 1.0 - smoothstep(0.0, 0.55, lp);
  float wh = smoothstep(0.45, 1.0, lp);
  rgb = rgb * (1.0 + P(3).x / 100.0 * ws) * (1.0 + 0.6 * P(2).x / 100.0 * wh);
  float k = 1.0 + P(1).x / 100.0;
  rgb = mix(rgb, 0.18 * pow(max(rgb, vec3(1e-6)) / 0.18, vec3(k)), vec3(greaterThan(rgb, vec3(0.0))));
  float l = luma(rgb);
  rgb = mix(vec3(l), rgb, P(6).x / 100.0);
  return premul(vec4(max(rgb, vec3(0.0)), c.a));
}`,
  },
  lgg: {
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  var e = toEnc(c.rgb);
  e = e * (1.0 + P(2).rgb) + P(0).rgb * (1.0 - clamp(e, vec3f(0.0), vec3f(1.0)));
  e = pow(max(e, vec3f(0.0)), 1.0 / max(1.0 + P(1).rgb, vec3f(0.05)));
  return premul(vec4f(toLin(e), c.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  vec3 e = toEnc(c.rgb);
  e = e * (1.0 + P(2).rgb) + P(0).rgb * (1.0 - clamp(e, 0.0, 1.0));
  e = pow(max(e, vec3(0.0)), 1.0 / max(1.0 + P(1).rgb, vec3(0.05)));
  return premul(vec4(toLin(e), c.a));
}`,
  },
  lut3d: {
    // p0 = (N, intensity, hasLut, 0). LUT packed as (N*N) x N: x = r + b*N, y = g.
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  if (P(0).z < 0.5) { return S(uv); }
  let N = P(0).x;
  let e = clamp(toEnc(c.rgb), vec3f(0.0), vec3f(1.0));
  let bf = e.b * (N - 1.0);
  let b0 = floor(bf); let b1 = min(b0 + 1.0, N - 1.0); let f = bf - b0;
  let x = e.r * (N - 1.0) + 0.5; let y = (e.g * (N - 1.0) + 0.5) / N;
  let s0 = L(vec2f((x + b0 * N) / (N * N), y)).rgb;
  let s1 = L(vec2f((x + b1 * N) / (N * N), y)).rgb;
  let o = toLin(mix(s0, s1, f));
  return premul(vec4f(mix(c.rgb, o, P(0).y / 100.0), c.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  if (P(0).z < 0.5) { return S(uv); }
  float N = P(0).x;
  vec3 e = clamp(toEnc(c.rgb), 0.0, 1.0);
  float bf = e.b * (N - 1.0);
  float b0 = floor(bf); float b1 = min(b0 + 1.0, N - 1.0); float f = bf - b0;
  float x = e.r * (N - 1.0) + 0.5; float y = (e.g * (N - 1.0) + 0.5) / N;
  vec3 s0 = L(vec2((x + b0 * N) / (N * N), y)).rgb;
  vec3 s1 = L(vec2((x + b1 * N) / (N * N), y)).rgb;
  vec3 o = toLin(mix(s0, s1, f));
  return premul(vec4(mix(c.rgb, o, P(0).y / 100.0), c.a));
}`,
  },
  curves: {
    // 256x1 LUT; rgb channels already include the master curve.
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  let e = clamp(toEnc(c.rgb), vec3f(0.0), vec3f(1.0)) * (255.0 / 256.0) + 0.5 / 256.0;
  let o = vec3f(L(vec2f(e.r, 0.5)).r, L(vec2f(e.g, 0.5)).g, L(vec2f(e.b, 0.5)).b);
  return premul(vec4f(toLin(o), c.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  vec3 e = clamp(toEnc(c.rgb), 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
  vec3 o = vec3(L(vec2(e.r, 0.5)).r, L(vec2(e.g, 0.5)).g, L(vec2(e.b, 0.5)).b);
  return premul(vec4(toLin(o), c.a));
}`,
  },
  hslq: {
    // p0=(hueCenter°, hueWidth°, softness 0..1, showMask), p1=(satLo, satHi, lumLo, lumHi) 0..1, p2=(hueShift°, satGain, lumGain, 0)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  let e = clamp(toEnc(c.rgb), vec3f(0.0), vec3f(1.0));
  let h = rgb2hsv(e);
  let soft = max(P(0).z, 0.001);
  let dh = abs(fract(h.x - P(0).x / 360.0 + 0.5) - 0.5) * 360.0;
  let mh = 1.0 - smoothstep(P(0).y * 0.5, P(0).y * 0.5 + soft * 90.0, dh);
  let ms = smoothstep(P(1).x - soft * 0.5, P(1).x, h.y) * (1.0 - smoothstep(P(1).y, P(1).y + soft * 0.5, h.y));
  let lv = luma(e);
  let ml = smoothstep(P(1).z - soft * 0.5, P(1).z, lv) * (1.0 - smoothstep(P(1).w, P(1).w + soft * 0.5, lv));
  let m = mh * ms * ml;
  if (P(0).w > 0.5) { return vec4f(vec3f(m), 1.0) * c.a; }
  var hh = h;
  hh.x = fract(hh.x + P(2).x / 360.0);
  hh.y = clamp(hh.y * P(2).y, 0.0, 1.0);
  hh.z = max(hh.z + P(2).z, 0.0);
  let o = mix(e, hsv2rgb(hh), m);
  return premul(vec4f(toLin(o), c.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  vec3 e = clamp(toEnc(c.rgb), 0.0, 1.0);
  vec3 h = rgb2hsv(e);
  float soft = max(P(0).z, 0.001);
  float dh = abs(fract(h.x - P(0).x / 360.0 + 0.5) - 0.5) * 360.0;
  float mh = 1.0 - smoothstep(P(0).y * 0.5, P(0).y * 0.5 + soft * 90.0, dh);
  float ms = smoothstep(P(1).x - soft * 0.5, P(1).x, h.y) * (1.0 - smoothstep(P(1).y, P(1).y + soft * 0.5, h.y));
  float lv = luma(e);
  float ml = smoothstep(P(1).z - soft * 0.5, P(1).z, lv) * (1.0 - smoothstep(P(1).w, P(1).w + soft * 0.5, lv));
  float m = mh * ms * ml;
  if (P(0).w > 0.5) { return vec4(vec3(m), 1.0) * c.a; }
  vec3 hh = h;
  hh.x = fract(hh.x + P(2).x / 360.0);
  hh.y = clamp(hh.y * P(2).y, 0.0, 1.0);
  hh.z = max(hh.z + P(2).z, 0.0);
  vec3 o = mix(e, hsv2rgb(hh), m);
  return premul(vec4(toLin(o), c.a));
}`,
  },
  wheels: {
    // p0..p2 = shadow/mid/highlight colour offsets (rgb, signed), p3 = (lumS, lumM, lumH, sat)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  var e = toEnc(c.rgb);
  let l = clamp(luma(e), 0.0, 1.0);
  let ws = (1.0 - l) * (1.0 - l); let wh = l * l; let wm = max(0.0, 1.0 - ws - wh);
  e = e + P(0).rgb * ws + P(1).rgb * wm + P(2).rgb * wh;
  e = e + P(3).x * ws + P(3).y * wm + P(3).z * wh;
  let ll = luma(e);
  e = mix(vec3f(ll), e, P(3).w);
  return premul(vec4f(toLin(e), c.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  vec3 e = toEnc(c.rgb);
  float l = clamp(luma(e), 0.0, 1.0);
  float ws = (1.0 - l) * (1.0 - l); float wh = l * l; float wm = max(0.0, 1.0 - ws - wh);
  e = e + P(0).rgb * ws + P(1).rgb * wm + P(2).rgb * wh;
  e = e + P(3).x * ws + P(3).y * wm + P(3).z * wh;
  float ll = luma(e);
  e = mix(vec3(ll), e, P(3).w);
  return premul(vec4(toLin(e), c.a));
}`,
  },
  blur1d: {
    // p0 = (dirX, dirY, radius texels). 33 taps, stride grows for large radii.
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let r = max(P(0).z, 0.001);
  let stride = max(1.0, r / 16.0);
  let sigma = max(r / 2.5, 0.5);
  let d = P(0).xy * TEX();
  var acc = vec4f(0.0); var wsum = 0.0;
  for (var i = -16; i <= 16; i = i + 1) {
    let x = f32(i) * stride;
    if (abs(x) > r * 1.25 + 0.5) { continue; }
    let w = gauss(x, sigma);
    acc = acc + S(uv + d * x) * w; wsum = wsum + w;
  }
  return acc / max(wsum, 1e-6);
}`,
    glsl: `vec4 fx(vec2 uv) {
  float r = max(P(0).z, 0.001);
  float stride = max(1.0, r / 16.0);
  float sigma = max(r / 2.5, 0.5);
  vec2 d = P(0).xy * TEX();
  vec4 acc = vec4(0.0); float wsum = 0.0;
  for (int i = -16; i <= 16; i++) {
    float x = float(i) * stride;
    if (abs(x) > r * 1.25 + 0.5) { continue; }
    float w = gauss(x, sigma);
    acc += S(uv + d * x) * w; wsum += w;
  }
  return acc / max(wsum, 1e-6);
}`,
  },
  sharpenCombine: {
    wgsl: `fn fx(uv: vec2f) -> vec4f { let o = O(uv); let b = S(uv); return max(o + (o - b) * P(0).x, vec4f(0.0)); }`,
    glsl: `vec4 fx(vec2 uv) { vec4 o = O(uv); vec4 b = S(uv); return max(o + (o - b) * P(0).x, vec4(0.0)); }`,
  },
  chroma: {
    // p0 = key colour (linear), p1 = (tolerance, softness, spill) 0..1
    wgsl: `fn cbcr(e: vec3f) -> vec2f { return vec2f(-0.1146 * e.r - 0.3854 * e.g + 0.5 * e.b, 0.5 * e.r - 0.4542 * e.g - 0.0458 * e.b); }
fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  var e = clamp(toEnc(c.rgb), vec3f(0.0), vec3f(1.0));
  let k = clamp(toEnc(P(0).rgb), vec3f(0.0), vec3f(1.0));
  let d = distance(cbcr(e), cbcr(k));
  let tol = P(1).x * 0.45; let soft = max(P(1).y * 0.45, 0.002);
  let a = smoothstep(tol, tol + soft, d);
  if (k.g >= k.r && k.g >= k.b) { e.g = mix(e.g, min(e.g, max(e.r, e.b)), P(1).z); }
  else if (k.b >= k.r) { e.b = mix(e.b, min(e.b, max(e.r, e.g)), P(1).z); }
  else { e.r = mix(e.r, min(e.r, max(e.g, e.b)), P(1).z); }
  return premul(vec4f(toLin(e), c.a * a));
}`,
    glsl: `vec2 cbcr(vec3 e) { return vec2(-0.1146 * e.r - 0.3854 * e.g + 0.5 * e.b, 0.5 * e.r - 0.4542 * e.g - 0.0458 * e.b); }
vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  vec3 e = clamp(toEnc(c.rgb), 0.0, 1.0);
  vec3 k = clamp(toEnc(P(0).rgb), 0.0, 1.0);
  float d = distance(cbcr(e), cbcr(k));
  float tol = P(1).x * 0.45; float soft = max(P(1).y * 0.45, 0.002);
  float a = smoothstep(tol, tol + soft, d);
  if (k.g >= k.r && k.g >= k.b) { e.g = mix(e.g, min(e.g, max(e.r, e.b)), P(1).z); }
  else if (k.b >= k.r) { e.b = mix(e.b, min(e.b, max(e.r, e.g)), P(1).z); }
  else { e.r = mix(e.r, min(e.r, max(e.g, e.b)), P(1).z); }
  return premul(vec4(toLin(e), c.a * a));
}`,
  },
  lumakey: {
    // p0 = (threshold, softness, invert)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = S(uv);
  let l = toEnc(vec3f(luma(unpremul(c).rgb))).x;
  var a = smoothstep(P(0).x - P(0).y * 0.5, P(0).x + P(0).y * 0.5 + 1e-4, l);
  if (P(0).z > 0.5) { a = 1.0 - a; }
  return c * a;
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = S(uv);
  float l = toEnc(vec3(luma(unpremul(c).rgb))).x;
  float a = smoothstep(P(0).x - P(0).y * 0.5, P(0).x + P(0).y * 0.5 + 1e-4, l);
  if (P(0).z > 0.5) { a = 1.0 - a; }
  return c * a;
}`,
  },
  vignette: {
    // p0 = (amount 0..1, feather 0..1, roundness)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = S(uv);
  let asp = RES().x / RES().y;
  let p = (uv - 0.5) * vec2f(mix(1.0, asp, P(0).z), 1.0);
  let d = length(p) / length(vec2f(mix(1.0, asp, P(0).z), 1.0) * 0.5);
  let inner = 1.0 - max(P(0).y, 0.01);
  let v = 1.0 - P(0).x * smoothstep(inner * 0.8, 1.0, d);
  return vec4f(c.rgb * v, c.a);
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = S(uv);
  float asp = RES().x / RES().y;
  vec2 p = (uv - 0.5) * vec2(mix(1.0, asp, P(0).z), 1.0);
  float d = length(p) / length(vec2(mix(1.0, asp, P(0).z), 1.0) * 0.5);
  float inner = 1.0 - max(P(0).y, 0.01);
  float v = 1.0 - P(0).x * smoothstep(inner * 0.8, 1.0, d);
  return vec4(c.rgb * v, c.a);
}`,
  },
  grain: {
    // p0 = (amount 0..1, size px)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = unpremul(S(uv));
  let cell = floor(uv * RES() / max(P(0).y * PX(), 0.5));
  let n1 = hash12(cell + SEED() * 17.0);
  let n2 = hash12(cell * 1.37 + SEED() * 3.1);
  let g = sqrt(-2.0 * log(max(n1, 1e-4))) * cos(6.2831853 * n2);
  var e = toEnc(c.rgb);
  e = e + g * P(0).x * 0.08 * (1.0 - 0.5 * e);
  return premul(vec4f(toLin(e), c.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = unpremul(S(uv));
  vec2 cell = floor(uv * RES() / max(P(0).y * PX(), 0.5));
  float n1 = hash12(cell + SEED() * 17.0);
  float n2 = hash12(cell * 1.37 + SEED() * 3.1);
  float g = sqrt(-2.0 * log(max(n1, 1e-4))) * cos(6.2831853 * n2);
  vec3 e = toEnc(c.rgb);
  e = e + g * P(0).x * 0.08 * (1.0 - 0.5 * e);
  return premul(vec4(toLin(e), c.a));
}`,
  },
  dirblur: {
    // p0 = (dirX, dirY, length texels)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let d = P(0).xy * P(0).z * TEX();
  var acc = vec4f(0.0);
  for (var i = 0; i < 32; i = i + 1) { acc = acc + S(uv + d * (f32(i) / 31.0 - 0.5)); }
  return acc / 32.0;
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec2 d = P(0).xy * P(0).z * TEX();
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 32; i++) { acc += S(uv + d * (float(i) / 31.0 - 0.5)); }
  return acc / 32.0;
}`,
  },
  radblur: {
    // p0 = (centerU, centerV, amount 0..1)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = P(0).xy;
  var acc = vec4f(0.0);
  for (var i = 0; i < 32; i = i + 1) {
    let s = 1.0 - P(0).z * 0.35 * f32(i) / 31.0;
    acc = acc + S(c + (uv - c) * s);
  }
  return acc / 32.0;
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec2 c = P(0).xy;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 32; i++) {
    float s = 1.0 - P(0).z * 0.35 * float(i) / 31.0;
    acc += S(c + (uv - c) * s);
  }
  return acc / 32.0;
}`,
  },
  bright: {
    // p0 = (threshold, knee)
    wgsl: `fn fx(uv: vec2f) -> vec4f { let c = S(uv); let l = luma(unpremul(c).rgb); return c * smoothstep(P(0).x, P(0).x + max(P(0).y, 1e-3), l); }`,
    glsl: `vec4 fx(vec2 uv) { vec4 c = S(uv); float l = luma(unpremul(c).rgb); return c * smoothstep(P(0).x, P(0).x + max(P(0).y, 1e-3), l); }`,
  },
  glowCombine: {
    // p0 = (intensity), p1 = tint
    wgsl: `fn fx(uv: vec2f) -> vec4f { let g = S(uv); let o = O(uv); return vec4f(o.rgb + g.rgb * P(1).rgb * P(0).x, max(o.a, min(1.0, g.a * P(0).x))); }`,
    glsl: `vec4 fx(vec2 uv) { vec4 g = S(uv); vec4 o = O(uv); return vec4(o.rgb + g.rgb * P(1).rgb * P(0).x, max(o.a, min(1.0, g.a * P(0).x))); }`,
  },
  chromab: {
    // p0 = (amount in uv units)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let d = uv - 0.5;
  let r = S(0.5 + d * (1.0 + P(0).x));
  let g = S(uv);
  let b = S(0.5 + d * (1.0 - P(0).x));
  return vec4f(r.r, g.g, b.b, max(max(r.a, g.a), b.a));
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec2 d = uv - 0.5;
  vec4 r = S(0.5 + d * (1.0 + P(0).x));
  vec4 g = S(uv);
  vec4 b = S(0.5 + d * (1.0 - P(0).x));
  return vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));
}`,
  },
  lens: {
    // p0 = (k1, k2, zoom)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let asp = RES().x / RES().y;
  let p = (uv - 0.5) * vec2f(asp, 1.0);
  let r2 = dot(p, p);
  let f = 1.0 + P(0).x * r2 + P(0).y * r2 * r2;
  let q = 0.5 + p * f / max(P(0).z, 0.05) / vec2f(asp, 1.0);
  let inb = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  return S(q) * inb;
}`,
    glsl: `vec4 fx(vec2 uv) {
  float asp = RES().x / RES().y;
  vec2 p = (uv - 0.5) * vec2(asp, 1.0);
  float r2 = dot(p, p);
  float f = 1.0 + P(0).x * r2 + P(0).y * r2 * r2;
  vec2 q = 0.5 + p * f / max(P(0).z, 0.05) / vec2(asp, 1.0);
  float inb = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  return S(q) * inb;
}`,
  },
  shadowMake: {
    // p0 = (offsetU, offsetV, opacity), p1 = colour
    wgsl: `fn fx(uv: vec2f) -> vec4f { let a = S(uv - P(0).xy).a * P(0).z; return vec4f(P(1).rgb * a, a); }`,
    glsl: `vec4 fx(vec2 uv) { float a = S(uv - P(0).xy).a * P(0).z; return vec4(P(1).rgb * a, a); }`,
  },
  over: {
    // original over current (shadow behind the clip)
    wgsl: `fn fx(uv: vec2f) -> vec4f { let o = O(uv); return o + S(uv) * (1.0 - o.a); }`,
    glsl: `vec4 fx(vec2 uv) { vec4 o = O(uv); return o + S(uv) * (1.0 - o.a); }`,
  },
  warp: {
    // p0 = (m00, m01, m02), p1 = (m10, m11, m12): uv' = M * (uv, 1) in pixel space
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let px = uv * RES();
  let q = vec2f(dot(P(0).xyz, vec3f(px, 1.0)), dot(P(1).xyz, vec3f(px, 1.0))) / RES();
  let inb = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  return S(q) * inb;
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec2 px = uv * RES();
  vec2 q = vec2(dot(P(0).xyz, vec3(px, 1.0)), dot(P(1).xyz, vec3(px, 1.0))) / RES();
  float inb = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  return S(q) * inb;
}`,
  },
  bilateral: {
    // p0 = (rangeSigma, spatialRadius texels)
    wgsl: `fn fx(uv: vec2f) -> vec4f {
  let c = S(uv);
  let ce = toEnc(unpremul(c).rgb);
  let rs = max(P(0).x, 1e-3);
  let st = max(P(0).y / 2.0, 0.5);
  var acc = vec4f(0.0); var wsum = 0.0;
  for (var y = -2; y <= 2; y = y + 1) {
    for (var x = -2; x <= 2; x = x + 1) {
      let o = vec2f(f32(x), f32(y)) * st;
      let s = S(uv + o * TEX());
      let de = toEnc(unpremul(s).rgb) - ce;
      let w = gauss(length(o), st * 1.5) * exp(-dot(de, de) / (2.0 * rs * rs));
      acc = acc + s * w; wsum = wsum + w;
    }
  }
  return acc / max(wsum, 1e-6);
}`,
    glsl: `vec4 fx(vec2 uv) {
  vec4 c = S(uv);
  vec3 ce = toEnc(unpremul(c).rgb);
  float rs = max(P(0).x, 1e-3);
  float st = max(P(0).y / 2.0, 0.5);
  vec4 acc = vec4(0.0); float wsum = 0.0;
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      vec2 o = vec2(float(x), float(y)) * st;
      vec4 s = S(uv + o * TEX());
      vec3 de = toEnc(unpremul(s).rgb) - ce;
      float w = gauss(length(o), st * 1.5) * exp(-dot(de, de) / (2.0 * rs * rs));
      acc += s * w; wsum += w;
    }
  }
  return acc / max(wsum, 1e-6);
}`,
  },
  bw: {
    // p0 = (amount)
    wgsl: `fn fx(uv: vec2f) -> vec4f { let c = S(uv); return vec4f(mix(c.rgb, vec3f(luma(c.rgb)), P(0).x), c.a); }`,
    glsl: `vec4 fx(vec2 uv) { vec4 c = S(uv); return vec4(mix(c.rgb, vec3(luma(c.rgb)), P(0).x), c.a); }`,
  },
  invert: {
    wgsl: `fn fx(uv: vec2f) -> vec4f { let c = unpremul(S(uv)); let e = 1.0 - clamp(toEnc(c.rgb), vec3f(0.0), vec3f(1.0)); return premul(vec4f(mix(c.rgb, toLin(e), P(0).x), c.a)); }`,
    glsl: `vec4 fx(vec2 uv) { vec4 c = unpremul(S(uv)); vec3 e = 1.0 - clamp(toEnc(c.rgb), 0.0, 1.0); return premul(vec4(mix(c.rgb, toLin(e), P(0).x), c.a)); }`,
  },
  posterize: {
    wgsl: `fn fx(uv: vec2f) -> vec4f { let c = unpremul(S(uv)); let lv = max(P(0).x, 2.0) - 1.0; let e = floor(clamp(toEnc(c.rgb), vec3f(0.0), vec3f(1.0)) * lv + 0.5) / lv; return premul(vec4f(toLin(e), c.a)); }`,
    glsl: `vec4 fx(vec2 uv) { vec4 c = unpremul(S(uv)); float lv = max(P(0).x, 2.0) - 1.0; vec3 e = floor(clamp(toEnc(c.rgb), 0.0, 1.0) * lv + 0.5) / lv; return premul(vec4(toLin(e), c.a)); }`,
  },
};

/* ------------------------------------------------------------------ */
/* Registry                                                           */
/* ------------------------------------------------------------------ */

const rad = (deg: number) => (deg * Math.PI) / 180;

export const VIDEO_EFFECTS: VideoEffectImpl[] = [
  {
    descriptor: { type: "color.basic", label: "Basic Correction", category: "Color", appliesTo: ["video"], description: "Exposure, contrast, tone and white balance in linear light.", params: [
      num("exposure", "Exposure", 0, -5, 5, { step: 0.01, unit: "EV", group: "Tone" }),
      num("contrast", "Contrast", 0, -100, 100, { group: "Tone" }),
      num("highlights", "Highlights", 0, -100, 100, { group: "Tone" }),
      num("shadows", "Shadows", 0, -100, 100, { group: "Tone" }),
      num("temperature", "Temperature", 0, -100, 100, { group: "White balance" }),
      num("tint", "Tint", 0, -100, 100, { group: "White balance" }),
      num("saturation", "Saturation", 100, 0, 200, { unit: "%", group: "Color" }),
    ] },
    passes: (p) => [{ shader: "basic", p: pack(n(p, "exposure"), n(p, "contrast"), n(p, "highlights"), n(p, "shadows"), n(p, "temperature"), n(p, "tint"), n(p, "saturation", 100)) }],
  },
  {
    descriptor: { type: "color.lift-gamma-gain", label: "Lift / Gamma / Gain", category: "Color", appliesTo: ["video"], params: [
      color("lift", "Lift", [0, 0, 0, 1]), color("gamma", "Gamma", [0, 0, 0, 1]), color("gain", "Gain", [0, 0, 0, 1]),
    ] },
    passes: (p) => [{ shader: "lgg", p: pack(c4(p, "lift").slice(0, 3), c4(p, "gamma").slice(0, 3), c4(p, "gain").slice(0, 3)) }],
  },
  {
    descriptor: { type: "color.lut", label: "LUT", category: "Color", appliesTo: ["video"], description: "Apply a .cube 3D LUT (Rec.709 display referred).", params: [
      { key: "path", label: "LUT file (.cube)", type: "string", default: "", animatable: false },
      num("intensity", "Intensity", 100, 0, 100, { unit: "%" }),
    ] },
    passes: (p, _px, x) => [{ shader: "lut3d", p: pack([x.lutSize ?? 0, n(p, "intensity", 100), (x.lutSize ?? 0) > 1 ? 1 : 0, 0]) }],
    lut: (p) => (typeof p.path === "string" && p.path ? { kind: "cube", path: p.path } : null),
  },
  {
    descriptor: { type: "color.curves", label: "Curves", category: "Color", appliesTo: ["video"], description: "Points are \"x,y;x,y;…\" in 0..1 (display referred).", params: [
      { key: "master", label: "Master", type: "curve", default: "0,0;1,1", animatable: false },
      { key: "red", label: "Red", type: "curve", default: "0,0;1,1", animatable: false },
      { key: "green", label: "Green", type: "curve", default: "0,0;1,1", animatable: false },
      { key: "blue", label: "Blue", type: "curve", default: "0,0;1,1", animatable: false },
    ] },
    passes: () => [{ shader: "curves", p: pack() }],
    lut: (p) => ({ kind: "curves", master: String(p.master ?? "0,0;1,1"), red: String(p.red ?? "0,0;1,1"), green: String(p.green ?? "0,0;1,1"), blue: String(p.blue ?? "0,0;1,1") }),
  },
  {
    descriptor: { type: "color.hsl-qualifier", label: "HSL Qualifier", category: "Color", appliesTo: ["video"], description: "Isolate a hue/saturation/luminance range and correct it.", params: [
      angle("hueCenter", "Hue center", 120, { min: 0, max: 360, group: "Qualify" }),
      num("hueWidth", "Hue width", 60, 0, 360, { unit: "°", group: "Qualify" }),
      pct("satLow", "Saturation low", 10, { group: "Qualify" }), pct("satHigh", "Saturation high", 100, { group: "Qualify" }),
      pct("lumLow", "Luminance low", 0, { group: "Qualify" }), pct("lumHigh", "Luminance high", 100, { group: "Qualify" }),
      pct("softness", "Softness", 20, { group: "Qualify" }),
      bool("showMask", "Show mask", false, { group: "Qualify" }),
      angle("hueShift", "Hue shift", 0, { min: -180, max: 180, group: "Correct" }),
      num("satGain", "Saturation", 100, 0, 300, { unit: "%", group: "Correct" }),
      num("lumGain", "Luminance", 0, -100, 100, { group: "Correct" }),
    ] },
    passes: (p) => [{ shader: "hslq", p: pack(
      [n(p, "hueCenter", 120), n(p, "hueWidth", 60), n(p, "softness", 20) / 100, n(p, "showMask")],
      [n(p, "satLow", 10) / 100, n(p, "satHigh", 100) / 100, n(p, "lumLow") / 100, n(p, "lumHigh", 100) / 100],
      [n(p, "hueShift"), n(p, "satGain", 100) / 100, n(p, "lumGain") / 100, 0],
    ) }],
  },
  {
    descriptor: { type: "color.wheels", label: "Color Wheels", category: "Color", appliesTo: ["video"], description: "Push shadows, midtones and highlights toward a colour.", params: [
      color("shadows", "Shadows", [0, 0, 0, 1], { group: "Shadows" }), num("shadowsLum", "Shadows level", 0, -100, 100, { group: "Shadows" }),
      color("midtones", "Midtones", [0, 0, 0, 1], { group: "Midtones" }), num("midtonesLum", "Midtones level", 0, -100, 100, { group: "Midtones" }),
      color("highlights", "Highlights", [0, 0, 0, 1], { group: "Highlights" }), num("highlightsLum", "Highlights level", 0, -100, 100, { group: "Highlights" }),
      num("saturation", "Saturation", 100, 0, 200, { unit: "%" }),
    ] },
    passes: (p) => {
      // Colour picks become signed offsets: chroma (colour minus its grey) drives the push.
      const off = (k: string) => { const [r, g, b] = c4(p, k); const l = 0.2126 * r + 0.7152 * g + 0.0722 * b; return [(r - l) * 0.5, (g - l) * 0.5, (b - l) * 0.5]; };
      return [{ shader: "wheels", p: pack(off("shadows"), off("midtones"), off("highlights"),
        [n(p, "shadowsLum") / 200, n(p, "midtonesLum") / 200, n(p, "highlightsLum") / 200, n(p, "saturation", 100) / 100]) }];
    },
  },
  {
    descriptor: { type: "blur.gaussian", label: "Gaussian Blur", category: "Blur & Sharpen", appliesTo: ["video"], params: [num("radius", "Radius", 10, 0, 500, { softMax: 100, unit: "px" })] },
    passes: (p, px) => blurPasses(n(p, "radius", 10) * px),
    pad: (p) => n(p, "radius", 10) * 1.5,
  },
  {
    descriptor: { type: "blur.sharpen", label: "Sharpen", category: "Blur & Sharpen", appliesTo: ["video"], params: [num("amount", "Amount", 50, 0, 500), num("radius", "Radius", 1.5, 0.5, 10, { step: 0.1, unit: "px", animatable: true })] },
    passes: (p, px) => {
      const blur = blurPasses(Math.max(0.6, n(p, "radius", 1.5) * px));
      return blur.length ? [...blur, { shader: "sharpenCombine", p: pack(n(p, "amount", 50) / 100) }] : [];
    },
  },
  {
    descriptor: { type: "blur.directional", label: "Directional Blur", category: "Blur & Sharpen", appliesTo: ["video"], params: [angle("angle", "Direction", 0), num("length", "Length", 20, 0, 500, { softMax: 200, unit: "px" })] },
    passes: (p, px) => n(p, "length", 20) <= 0 ? [] : [{ shader: "dirblur", p: pack([Math.cos(rad(n(p, "angle"))), Math.sin(rad(n(p, "angle"))), n(p, "length", 20) * px, 0]) }],
    pad: (p) => n(p, "length", 20) / 2,
  },
  {
    descriptor: { type: "blur.radial", label: "Radial (Zoom) Blur", category: "Blur & Sharpen", appliesTo: ["video"], params: [
      { key: "center", label: "Center", type: "vec2", default: [0, 0], unit: "px", animatable: true }, pct("amount", "Amount", 25),
    ] },
    passes: (p, px, x) => {
      const [cx, cy] = v2(p, "center");
      return n(p, "amount", 25) <= 0 ? [] : [{ shader: "radblur", p: pack([0.5 + (cx * px) / Math.max(1, x.width), 0.5 + (cy * px) / Math.max(1, x.height), n(p, "amount", 25) / 100, 0]) }];
    },
  },
  {
    descriptor: { type: "key.chroma", label: "Chroma Key", category: "Keying", appliesTo: ["video"], params: [
      { key: "keyColor", label: "Key color", type: "color", default: [0, 1, 0, 1], animatable: false },
      num("tolerance", "Tolerance", 30, 0, 100), num("softness", "Softness", 10, 0, 100), num("spill", "Spill suppression", 50, 0, 100),
    ] },
    passes: (p) => [{ shader: "chroma", p: pack(c4(p, "keyColor", [0, 1, 0, 1]), [n(p, "tolerance", 30) / 100, n(p, "softness", 10) / 100, n(p, "spill", 50) / 100, 0]) }],
  },
  {
    descriptor: { type: "key.luma", label: "Luma Key", category: "Keying", appliesTo: ["video"], params: [pct("threshold", "Threshold", 10), pct("softness", "Softness", 10), bool("invert", "Invert", false)] },
    passes: (p) => [{ shader: "lumakey", p: pack([n(p, "threshold", 10) / 100, n(p, "softness", 10) / 100, n(p, "invert"), 0]) }],
  },
  {
    descriptor: { type: "stylize.vignette", label: "Vignette", category: "Stylize", appliesTo: ["video"], params: [num("amount", "Amount", 30, 0, 100), num("feather", "Feather", 50, 0, 100), pct("roundness", "Roundness", 0)] },
    passes: (p) => [{ shader: "vignette", p: pack([n(p, "amount", 30) / 100, n(p, "feather", 50) / 100, n(p, "roundness") / 100, 0]) }],
  },
  {
    descriptor: { type: "stylize.film-grain", label: "Film Grain", category: "Stylize", appliesTo: ["video"], params: [num("amount", "Amount", 20, 0, 100), num("size", "Size", 1, 0.5, 4, { step: 0.1 })] },
    passes: (p) => [{ shader: "grain", p: pack([n(p, "amount", 20) / 100, n(p, "size", 1), 0, 0]) }],
  },
  {
    descriptor: { type: "stylize.glow", label: "Glow", category: "Stylize", appliesTo: ["video"], params: [
      pct("threshold", "Threshold", 70), num("radius", "Radius", 30, 0, 300, { softMax: 120, unit: "px" }), num("intensity", "Intensity", 100, 0, 400, { unit: "%" }), color("tint", "Tint", [1, 1, 1, 1]),
    ] },
    passes: (p, px) => {
      const blur = blurPasses(n(p, "radius", 30) * px);
      return [{ shader: "bright", p: pack([n(p, "threshold", 70) / 100, 0.1, 0, 0]) }, ...blur, { shader: "glowCombine", p: pack(n(p, "intensity", 100) / 100, c4(p, "tint", [1, 1, 1, 1])) }];
    },
    pad: (p) => n(p, "radius", 30) * 1.5,
  },
  {
    descriptor: { type: "stylize.chromatic-aberration", label: "Chromatic Aberration", category: "Stylize", appliesTo: ["video"], params: [num("amount", "Amount", 4, 0, 50, { step: 0.1, unit: "px" })] },
    passes: (p, px, x) => [{ shader: "chromab", p: pack((n(p, "amount", 4) * px) / Math.max(1, Math.min(x.width, x.height) / 2)) }],
  },
  {
    descriptor: { type: "distort.lens", label: "Lens Distortion", category: "Distort", appliesTo: ["video"], params: [
      num("curvature", "Curvature", 0, -100, 100), num("fine", "Fine curvature", 0, -100, 100), num("zoom", "Zoom", 100, 50, 200, { unit: "%" }),
    ] },
    passes: (p) => [{ shader: "lens", p: pack([n(p, "curvature") / 100 * 0.6, n(p, "fine") / 100 * 0.3, n(p, "zoom", 100) / 100, 0]) }],
  },
  {
    descriptor: { type: "stylize.drop-shadow", label: "Drop Shadow", category: "Stylize", appliesTo: ["video"], params: [
      color("color", "Color", [0, 0, 0, 1]), pct("opacity", "Opacity", 60), angle("angle", "Angle", 135),
      num("distance", "Distance", 12, 0, 500, { softMax: 100, unit: "px" }), num("softness", "Softness", 16, 0, 300, { softMax: 100, unit: "px" }),
    ] },
    passes: (p, px, x) => {
      const a = rad(n(p, "angle", 135)), d = n(p, "distance", 12) * px;
      const off = [(Math.cos(a) * d) / Math.max(1, x.width), (Math.sin(a) * d) / Math.max(1, x.height)];
      return [{ shader: "shadowMake", p: pack([off[0]!, off[1]!, n(p, "opacity", 60) / 100, 0], c4(p, "color")) }, ...blurPasses(n(p, "softness", 16) * px), { shader: "over", p: pack() }];
    },
    pad: (p) => n(p, "distance", 12) + n(p, "softness", 16) * 1.5,
  },
  {
    descriptor: { type: "transform.stabilize", label: "Warp Stabilizer", category: "Transform", appliesTo: ["video"], description: "Analyses camera shake with FFmpeg vid.stab, then smooths it on the GPU.", params: [
      num("smoothing", "Smoothing", 30, 1, 200, { unit: "frames", animatable: false }),
      num("zoom", "Crop zoom", 105, 100, 150, { unit: "%", animatable: true }),
      num("shakiness", "Analysis shakiness", 5, 1, 10, { animatable: false, group: "Analysis" }),
      num("accuracy", "Analysis accuracy", 15, 1, 15, { animatable: false, group: "Analysis" }),
    ] },
    passes: (p, _px, x) => {
      const s = x.stabilize;
      const zoom = n(p, "zoom", 105) / 100;
      // Correction: inverse of the shake, scaled to hide borders. Pixel-space affine (output → source).
      const cx = x.width / 2, cy = x.height / 2;
      const ang = s ? -s.angle : 0, sc = 1 / (zoom * (s ? s.scale : 1));
      const cos = Math.cos(ang) * sc, sin = Math.sin(ang) * sc;
      const dx = s ? s.dx : 0, dy = s ? s.dy : 0;
      return [{ shader: "warp", p: pack([cos, -sin, cx - cos * cx + sin * cy + dx], [sin, cos, cy - sin * cx - cos * cy + dy]) }];
    },
  },
  {
    descriptor: { type: "utility.denoise", label: "Noise Reduction", category: "Utility", appliesTo: ["video"], description: "Edge-preserving bilateral filter.", params: [pct("strength", "Strength", 40), num("radius", "Radius", 2, 1, 8, { step: 0.5, unit: "px" })] },
    passes: (p, px) => n(p, "strength", 40) <= 0 ? [] : [{ shader: "bilateral", p: pack([0.02 + (n(p, "strength", 40) / 100) * 0.2, n(p, "radius", 2) * px, 0, 0]) }],
  },
  {
    descriptor: { type: "color.black-white", label: "Black & White", category: "Color", appliesTo: ["video"], params: [pct("amount", "Amount", 100)] },
    passes: (p) => [{ shader: "bw", p: pack(n(p, "amount", 100) / 100) }],
  },
  {
    descriptor: { type: "color.invert", label: "Invert", category: "Color", appliesTo: ["video"], params: [pct("amount", "Amount", 100)] },
    passes: (p) => [{ shader: "invert", p: pack(n(p, "amount", 100) / 100) }],
  },
  {
    descriptor: { type: "stylize.posterize", label: "Posterize", category: "Stylize", appliesTo: ["video"], params: [num("levels", "Levels", 6, 2, 64, { step: 1 })] },
    passes: (p) => [{ shader: "posterize", p: pack(Math.round(n(p, "levels", 6))) }],
  },
  {
    descriptor: { type: "color.gradient-map", label: "Gradient Map", category: "Color", appliesTo: ["video"], description: "Maps brightness to a three-colour ramp: night vision phosphor, thermal, duotones.", params: [
      pct("amount", "Amount", 100),
      color("shadows", "Shadows", [0, 0, 0, 1]),
      color("midtones", "Midtones", [0.18, 0.18, 0.18, 1]),
      color("highlights", "Highlights", [1, 1, 1, 1]),
      num("gain", "Gain", 100, 10, 400, { unit: "%" }),
      num("gamma", "Gamma", 1, 0.2, 3, { step: 0.01 }),
      bool("invert", "Invert (black-hot)", false),
    ] },
    passes: (p) => [{ shader: "gradmap", p: pack(
      [n(p, "amount", 100) / 100, p.invert ? 1 : 0, n(p, "gain", 100) / 100, n(p, "gamma", 1)],
      c4(p, "shadows", [0, 0, 0, 1]), c4(p, "midtones", [0.18, 0.18, 0.18, 1]), c4(p, "highlights", [1, 1, 1, 1]),
    ) }],
  },
  {
    descriptor: { type: "stylize.scanlines", label: "Scan Lines", category: "Stylize", appliesTo: ["video"], description: "Monitor / thermal sight scan lines with optional roll and flicker.", params: [
      pct("intensity", "Intensity", 25), num("spacing", "Spacing", 3, 1, 40, { step: 0.5, unit: "px" }), num("roll", "Roll speed", 0, -20, 20, { step: 0.1 }), pct("flicker", "Flicker", 0),
    ] },
    passes: (p, px) => [{ shader: "scanlines", p: pack([n(p, "intensity", 25) / 100, n(p, "spacing", 3) * px, n(p, "roll"), n(p, "flicker") / 100]) }],
  },
  {
    descriptor: { type: "utility.mask", label: "Mask", category: "Utility", appliesTo: ["video"], description: "Shows only part of the clip. Stack several masks to intersect them; invert one to cut a hole.", params: [
      { key: "shape", label: "Shape", type: "enum", default: "ellipse", animatable: false, options: [{ value: "rectangle", label: "Rectangle" }, { value: "ellipse", label: "Ellipse" }, { value: "path", label: "Pen path" }] },
      { key: "center", label: "Center", type: "vec2", default: [0.5, 0.5], animatable: true, step: 0.001 },
      { key: "size", label: "Size", type: "vec2", default: [0.5, 0.5], animatable: true, step: 0.001 },
      angle("rotation", "Rotation", 0),
      pct("roundness", "Roundness", 0),
      { key: "path", label: "Path", type: "string", default: "0.3,0.3;0.7,0.3;0.7,0.7;0.3,0.7", animatable: true },
      bool("smooth", "Smooth path", true),
      num("feather", "Feather", 20, 0, 1000, { softMax: 200, unit: "px" }),
      num("expansion", "Expansion", 0, -2000, 2000, { softMin: -200, softMax: 200, unit: "px" }),
      pct("opacity", "Mask opacity", 100),
      bool("invert", "Invert", false),
    ] },
    passes: (p, px, x) => {
      const shape = p.shape === "rectangle" ? 0 : p.shape === "path" ? 2 : 1;
      const pts = shape === 2 ? maskPolygon(String(p.path ?? ""), p.smooth !== false) : [];
      const c = v2(p, "center", [0.5, 0.5]), s = v2(p, "size", [0.5, 0.5]);
      return [{ shader: "mask", p: pack(
        [shape, n(p, "feather", 20) * px, n(p, "expansion") * px, p.invert ? 1 : 0],
        [c[0], c[1], s[0], s[1]],
        [n(p, "rotation") * Math.PI / 180, n(p, "roundness") / 100, n(p, "opacity", 100) / 100, pts.length / 2],
        [x.boxW ?? x.width, x.boxH ?? x.height, 0, 0],
      ) }];
    },
    lut: (p) => p.shape === "path" ? { kind: "points", points: maskPolygon(String(p.path ?? ""), p.smooth !== false).map((v) => v.toFixed(5)).join(",") } : null,
  },
];

export const VIDEO_EFFECT_MAP = new Map(VIDEO_EFFECTS.map((e) => [e.descriptor.type, e]));

/** Fill missing params with descriptor defaults (UI may omit untouched params). */
export function withDefaults(desc: EffectDescriptor, values: EvaluatedParams): EvaluatedParams {
  const out: EvaluatedParams = {};
  for (const pd of desc.params) out[pd.key] = values[pd.key] ?? pd.default;
  return out;
}

/* ------------------------------------------------------------------ */
/* Curves                                                             */
/* ------------------------------------------------------------------ */

/** "x,y;x,y" → sorted, clamped points (always includes endpoints). */
export function parseCurve(s: string): [number, number][] {
  const pts: [number, number][] = [];
  for (const part of String(s).split(";")) {
    const [x, y] = part.split(",").map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push([Math.min(1, Math.max(0, x!)), Math.min(1, Math.max(0, y!))]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  if (!pts.length || pts[0]![0] > 0) pts.unshift([0, pts[0]?.[1] ?? 0]);
  if (pts[pts.length - 1]![0] < 1) pts.push([1, pts[pts.length - 1]![1]]);
  return pts;
}

/** Monotone cubic (Fritsch–Carlson) evaluation at 256 points. */
export function sampleCurve(points: [number, number][], n = 256): Float32Array {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const k = xs.length;
  const d: number[] = [];
  for (let i = 0; i < k - 1; i++) d.push((ys[i + 1]! - ys[i]!) / Math.max(1e-6, xs[i + 1]! - xs[i]!));
  const m: number[] = new Array(k).fill(0);
  m[0] = d[0] ?? 0;
  m[k - 1] = d[k - 2] ?? 0;
  for (let i = 1; i < k - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2;
  for (let i = 0; i < k - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i]! / d[i]!, b = m[i + 1]! / d[i]!;
    const s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]!; m[i + 1] = t * b * d[i]!; }
  }
  const out = new Float32Array(n);
  let seg = 0;
  for (let j = 0; j < n; j++) {
    const x = j / (n - 1);
    while (seg < k - 2 && x > xs[seg + 1]!) seg++;
    const x0 = xs[seg]!, x1 = xs[seg + 1] ?? x0 + 1, h = Math.max(1e-6, x1 - x0);
    const t = Math.min(1, Math.max(0, (x - x0) / h));
    const t2 = t * t, t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * ys[seg]! + (t3 - 2 * t2 + t) * h * m[seg]! + (-2 * t3 + 3 * t2) * (ys[seg + 1] ?? ys[seg]!) + (t3 - t2) * h * (m[seg + 1] ?? 0);
    out[j] = Math.min(1, Math.max(0, y));
  }
  return out;
}

/** 256x1 RGBA8 curves LUT with master folded into each channel. */
export function curvesLut(need: CurvesNeed): Uint8Array {
  const master = sampleCurve(parseCurve(need.master));
  const ch = [sampleCurve(parseCurve(need.red)), sampleCurve(parseCurve(need.green)), sampleCurve(parseCurve(need.blue))];
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const m = master[i]!;
    for (let c = 0; c < 3; c++) {
      const idx = Math.min(255, Math.round(m * 255));
      out[i * 4 + c] = Math.round(ch[c]![idx]! * 255);
    }
    out[i * 4 + 3] = 255;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* .cube LUTs                                                         */
/* ------------------------------------------------------------------ */

export interface CubeLut { size: number; data: Float32Array; title?: string }

/** Parse an Adobe/Resolve .cube 3D LUT (red varies fastest). */
export function parseCube(text: string): CubeLut {
  let size = 0;
  let title: string | undefined;
  let domainMin = [0, 0, 0], domainMax = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const up = line.toUpperCase();
    if (up.startsWith("TITLE")) { title = line.slice(5).trim().replace(/^"|"$/g, ""); continue; }
    if (up.startsWith("LUT_3D_SIZE")) { size = Number(line.split(/\s+/)[1]); continue; }
    if (up.startsWith("LUT_1D_SIZE")) throw new Error("1D .cube LUTs are not supported; use a 3D LUT");
    if (up.startsWith("DOMAIN_MIN")) { domainMin = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (up.startsWith("DOMAIN_MAX")) { domainMax = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (/^[A-Z_]+/.test(up)) continue;
    const parts = line.split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.every(Number.isFinite)) values.push(parts[0]!, parts[1]!, parts[2]!);
  }
  if (size < 2 || size > 129) throw new Error("Invalid LUT_3D_SIZE");
  if (values.length !== size * size * size * 3) throw new Error(`LUT has ${values.length / 3} entries, expected ${size ** 3}`);
  const data = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const c = i % 3;
    const lo = domainMin[c] ?? 0, hi = domainMax[c] ?? 1;
    data[i] = (values[i]! - lo) / Math.max(1e-6, hi - lo);
  }
  return { size, data, title };
}

/** Pack a cube LUT into (N*N) x N RGBA8: x = r + b*N, y = g. */
export function packCube(lut: CubeLut): { width: number; height: number; data: Uint8Array } {
  const N = lut.size;
  const out = new Uint8Array(N * N * N * 4);
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const src = ((b * N + g) * N + r) * 3;
    const x = r + b * N, y = g;
    const dst = (y * N * N + x) * 4;
    out[dst] = Math.round(Math.min(1, Math.max(0, lut.data[src]!)) * 255);
    out[dst + 1] = Math.round(Math.min(1, Math.max(0, lut.data[src + 1]!)) * 255);
    out[dst + 2] = Math.round(Math.min(1, Math.max(0, lut.data[src + 2]!)) * 255);
    out[dst + 3] = 255;
  }
  return { width: N * N, height: N, data: out };
}


/** Parses "x,y;x,y;..." (box uv). */
export function parseMaskPath(path: string): [number, number][] {
  const out: [number, number][] = [];
  for (const part of path.split(";")) {
    const [a, b] = part.split(",").map(Number);
    if (Number.isFinite(a) && Number.isFinite(b)) out.push([a!, b!]);
  }
  return out;
}

export const MASK_MAX_POINTS = 256;

/** Flattens a mask path into polygon vertices [x0,y0,x1,y1,...]; smooth = closed Catmull-Rom through the points. */
export function maskPolygon(path: string, smooth: boolean): number[] {
  const pts = parseMaskPath(path).slice(0, smooth ? 128 : MASK_MAX_POINTS);
  if (pts.length < 3) return [];
  if (!smooth) return pts.flat();
  const n = pts.length, per = Math.max(1, Math.min(16, Math.floor(MASK_MAX_POINTS / n)));
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n]!, p1 = pts[i]!, p2 = pts[(i + 1) % n]!, p3 = pts[(i + 2) % n]!;
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t;
      for (let a = 0; a < 2; a++) {
        out.push(0.5 * (2 * p1[a]! + (-p0[a]! + p2[a]!) * t + (2 * p0[a]! - 5 * p1[a]! + 4 * p2[a]! - p3[a]!) * t2 + (-p0[a]! + 3 * p1[a]! - 3 * p2[a]! + p3[a]!) * t3));
      }
    }
  }
  return out;
}

/** Nx1 RGBA8 texture: each vertex as 16-bit x (RG) and y (BA), mapped from [-1, 2]. */
export function packPoints(flat: number[]): { width: number; data: Uint8Array } {
  const n = Math.max(1, flat.length / 2), data = new Uint8Array(n * 4);
  for (let i = 0; i < flat.length / 2; i++) {
    for (let a = 0; a < 2; a++) {
      const q = Math.round(Math.min(1, Math.max(0, (flat[i * 2 + a]! + 1) / 3)) * 65535);
      data[i * 4 + a * 2] = q >> 8; data[i * 4 + a * 2 + 1] = q & 255;
    }
  }
  return { width: n, data };
}
