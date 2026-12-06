/**
 * Compositor shaders (WGSL + GLSL ES 3.0, same logic): layer draw with
 * transform/crop/AA/transfer decode/gamut/13 blend modes, output encode, and
 * export plane packing.
 */
import {
  GLSL_EFFECT_PRELUDE, GLSL_FULLSCREEN_VS, GLSL_HELPERS, GLSL_TRANSITION_PRELUDE,
  WGSL_EFFECT_PRELUDE, WGSL_FULLSCREEN_VS, WGSL_HELPERS, WGSL_TRANSITION_PRELUDE,
} from "../effects/shader-lib";

/* ------------------------------------------------------------------ */
/* Transfer functions and blending (shared helpers)                   */
/* ------------------------------------------------------------------ */

const WGSL_COLOR = /* wgsl */ `
fn pqToLin(e: vec3f) -> vec3f {
  let m1 = 0.1593017578125; let m2 = 78.84375; let c1 = 0.8359375; let c2 = 18.8515625; let c3 = 18.6875;
  let p = pow(clamp(e, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / m2));
  return pow(max(p - c1, vec3f(0.0)) / (c2 - c3 * p), vec3f(1.0 / m1)) * 100.0;
}
fn linToPq(l: vec3f) -> vec3f {
  let m1 = 0.1593017578125; let m2 = 78.84375; let c1 = 0.8359375; let c2 = 18.8515625; let c3 = 18.6875;
  let y = pow(clamp(l / 100.0, vec3f(0.0), vec3f(1.0)), vec3f(m1));
  return pow((c1 + c2 * y) / (1.0 + c3 * y), vec3f(m2));
}
fn hlgToLin(e: vec3f) -> vec3f {
  let a = 0.17883277; let b = 0.28466892; let c = 0.55991073;
  let x = clamp(e, vec3f(0.0), vec3f(1.0));
  let s = select((exp((x - c) / a) + b) / 12.0, x * x / 3.0, x <= vec3f(0.5));
  return s * 3.7737;
}
fn linToHlg(l: vec3f) -> vec3f {
  let a = 0.17883277; let b = 0.28466892; let c = 0.55991073;
  let s = clamp(l / 3.7737, vec3f(0.0), vec3f(1.0));
  return select(a * log(max(12.0 * s - b, vec3f(1e-6))) + c, sqrt(3.0 * s), s <= vec3f(1.0 / 12.0));
}
fn decodeT(c: vec3f, t: f32) -> vec3f {
  if (t < 0.5) { return c; }
  if (t < 1.5) { return toLin(c); }
  if (t < 2.5) { return pqToLin(c); }
  return hlgToLin(c);
}
fn encodeT(c: vec3f, t: f32) -> vec3f {
  if (t < 0.5) { return c; }
  if (t < 1.5) { return toEnc(c); }
  if (t < 2.5) { return linToPq(c); }
  if (t < 3.5) { return linToHlg(c); }
  return sign(c) * toEnc(abs(c));
}
fn aces(x: vec3f) -> vec3f { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0)); }
fn blendCh(m: i32, cb: vec3f, cs: vec3f) -> vec3f {
  let b = clamp(cb, vec3f(0.0), vec3f(1.0));
  let s = clamp(cs, vec3f(0.0), vec3f(1.0));
  switch (m) {
    case 1: { return cb + cs; }
    case 2: { return cb * cs; }
    case 3: { return cb + cs - cb * cs; }
    case 4: { return select(1.0 - 2.0 * (1.0 - b) * (1.0 - s), 2.0 * b * s, b <= vec3f(0.5)); }
    case 5: { return min(cb, cs); }
    case 6: { return max(cb, cs); }
    case 7: { return select(select(min(vec3f(1.0), b / max(1.0 - s, vec3f(1e-6))), vec3f(1.0), s >= vec3f(1.0)), vec3f(0.0), b <= vec3f(0.0)); }
    case 8: { return select(select(1.0 - min(vec3f(1.0), (1.0 - b) / max(s, vec3f(1e-6))), vec3f(0.0), s <= vec3f(0.0)), vec3f(1.0), b >= vec3f(1.0)); }
    case 9: { return select(1.0 - 2.0 * (1.0 - b) * (1.0 - s), 2.0 * b * s, s <= vec3f(0.5)); }
    case 10: {
      let d = select(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, b <= vec3f(0.25));
      return select(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), s <= vec3f(0.5));
    }
    case 11: { return abs(cb - cs); }
    case 12: { return cb + cs - 2.0 * cb * cs; }
    default: { return cs; }
  }
}
fn blendOver(dst: vec4f, src: vec4f, m: i32) -> vec4f {
  if (m == 0) { return src + dst * (1.0 - src.a); }
  if (src.a <= 1e-6) { return dst; }
  let cs = src.rgb / src.a;
  let cb = select(vec3f(0.0), dst.rgb / max(dst.a, 1e-6), dst.a > 1e-6);
  let mixed = (1.0 - dst.a) * cs + dst.a * blendCh(m, cb, cs);
  return vec4f(src.a * mixed + (1.0 - src.a) * dst.rgb, src.a + dst.a * (1.0 - src.a));
}
`;

const GLSL_COLOR = /* glsl */ `
vec3 pqToLin(vec3 e) {
  float m1 = 0.1593017578125; float m2 = 78.84375; float c1 = 0.8359375; float c2 = 18.8515625; float c3 = 18.6875;
  vec3 p = pow(clamp(e, 0.0, 1.0), vec3(1.0 / m2));
  return pow(max(p - c1, vec3(0.0)) / (c2 - c3 * p), vec3(1.0 / m1)) * 100.0;
}
vec3 linToPq(vec3 l) {
  float m1 = 0.1593017578125; float m2 = 78.84375; float c1 = 0.8359375; float c2 = 18.8515625; float c3 = 18.6875;
  vec3 y = pow(clamp(l / 100.0, 0.0, 1.0), vec3(m1));
  return pow((c1 + c2 * y) / (1.0 + c3 * y), vec3(m2));
}
vec3 hlgToLin(vec3 e) {
  float a = 0.17883277; float b = 0.28466892; float c = 0.55991073;
  vec3 x = clamp(e, 0.0, 1.0);
  vec3 s = mix((exp((x - c) / a) + b) / 12.0, x * x / 3.0, vec3(lessThanEqual(x, vec3(0.5))));
  return s * 3.7737;
}
vec3 linToHlg(vec3 l) {
  float a = 0.17883277; float b = 0.28466892; float c = 0.55991073;
  vec3 s = clamp(l / 3.7737, 0.0, 1.0);
  return mix(a * log(max(12.0 * s - b, vec3(1e-6))) + c, sqrt(3.0 * s), vec3(lessThanEqual(s, vec3(1.0 / 12.0))));
}
vec3 decodeT(vec3 c, float t) {
  if (t < 0.5) { return c; }
  if (t < 1.5) { return toLin(c); }
  if (t < 2.5) { return pqToLin(c); }
  return hlgToLin(c);
}
vec3 encodeT(vec3 c, float t) {
  if (t < 0.5) { return c; }
  if (t < 1.5) { return toEnc(c); }
  if (t < 2.5) { return linToPq(c); }
  if (t < 3.5) { return linToHlg(c); }
  return sign(c) * toEnc(abs(c));
}
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
vec3 blendCh(int m, vec3 cb, vec3 cs) {
  vec3 b = clamp(cb, 0.0, 1.0);
  vec3 s = clamp(cs, 0.0, 1.0);
  if (m == 1) return cb + cs;
  if (m == 2) return cb * cs;
  if (m == 3) return cb + cs - cb * cs;
  if (m == 4) return mix(1.0 - 2.0 * (1.0 - b) * (1.0 - s), 2.0 * b * s, vec3(lessThanEqual(b, vec3(0.5))));
  if (m == 5) return min(cb, cs);
  if (m == 6) return max(cb, cs);
  if (m == 7) return mix(mix(min(vec3(1.0), b / max(1.0 - s, vec3(1e-6))), vec3(1.0), vec3(greaterThanEqual(s, vec3(1.0)))), vec3(0.0), vec3(lessThanEqual(b, vec3(0.0))));
  if (m == 8) return mix(mix(1.0 - min(vec3(1.0), (1.0 - b) / max(s, vec3(1e-6))), vec3(0.0), vec3(lessThanEqual(s, vec3(0.0)))), vec3(1.0), vec3(greaterThanEqual(b, vec3(1.0))));
  if (m == 9) return mix(1.0 - 2.0 * (1.0 - b) * (1.0 - s), 2.0 * b * s, vec3(lessThanEqual(s, vec3(0.5))));
  if (m == 10) {
    vec3 d = mix(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, vec3(lessThanEqual(b, vec3(0.25))));
    return mix(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), vec3(lessThanEqual(s, vec3(0.5))));
  }
  if (m == 11) return abs(cb - cs);
  if (m == 12) return cb + cs - 2.0 * cb * cs;
  return cs;
}
vec4 blendOver(vec4 dst, vec4 src, int m) {
  if (m == 0) return src + dst * (1.0 - src.a);
  if (src.a <= 1e-6) return dst;
  vec3 cs = src.rgb / src.a;
  vec3 cb = dst.a > 1e-6 ? dst.rgb / max(dst.a, 1e-6) : vec3(0.0);
  vec3 mixed = (1.0 - dst.a) * cs + dst.a * blendCh(m, cb, cs);
  return vec4(src.a * mixed + (1.0 - src.a) * dst.rgb, src.a + dst.a * (1.0 - src.a));
}
`;

/* ------------------------------------------------------------------ */
/* Layer draw                                                         */
/* ------------------------------------------------------------------ */

/** Uniform block layout (10 vec4 = 160 bytes). */
export const LAYER_UNIFORM_FLOATS = 40;

export const LAYER_FLAG_SOLID = 1;
export const LAYER_FLAG_FRAME_B = 2;
export const LAYER_FLAG_PREMULTIPLIED = 4;
export const LAYER_FLAG_NO_DST = 8;

const layerBodyWgsl = (sample1: string, sample2: string) => /* wgsl */ `
fn samp1(uv: vec2f) -> vec4f { ${sample1} }
fn samp2(uv: vec2f) -> vec4f { ${sample2} }
fn rotUv(lu: vec2f, r: f32) -> vec2f {
  if (r < 0.5) { return lu; }
  if (r < 1.5) { return vec2f(lu.y, 1.0 - lu.x); }
  if (r < 2.5) { return vec2f(1.0 - lu.x, 1.0 - lu.y); }
  return vec2f(1.0 - lu.y, lu.x);
}
fn srcAt(q: vec2f) -> vec4f {
  let lu = vec2f(dot(u.m0.xyz, vec3f(q, 1.0)), dot(u.m1.xyz, vec3f(q, 1.0)));
  let su = rotUv(lu, u.a.w);
  let flags = i32(u.b.x);
  var c: vec4f;
  if ((flags & 1) != 0) { c = u.color; }
  else {
    c = samp1(su);
    if ((flags & 2) != 0) { c = mix(c, samp2(su), u.b.y); }
  }
  return c;
}
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let q = in.pos.xy;
  let lu = vec2f(dot(u.m0.xyz, vec3f(q, 1.0)), dot(u.m1.xyz, vec3f(q, 1.0)));
  let du = max(length(u.m0.xy), 1e-9);
  let dv = max(length(u.m1.xy), 1e-9);
  let e = min(min((lu.x - u.crop.x) / du, (1.0 - u.crop.y - lu.x) / du), min((lu.y - u.crop.z) / dv, (1.0 - u.crop.w - lu.y) / dv));
  let cov = clamp(e + 0.5, 0.0, 1.0);
  let dst = select(textureLoad(dstT, vec2i(q), 0), vec4f(0.0), (i32(u.b.x) & 8) != 0);
  if (cov <= 0.0) { return dst; }
  // Supersample strong minification (4K source in a small preview).
  let foot = max(du * u.size.x, dv * u.size.y);
  var c: vec4f;
  if (foot > 1.5 && (i32(u.b.x) & 1) == 0) {
    c = (srcAt(q + vec2f(-0.25, -0.25)) + srcAt(q + vec2f(0.25, -0.25)) + srcAt(q + vec2f(-0.25, 0.25)) + srcAt(q + vec2f(0.25, 0.25))) * 0.25;
  } else {
    c = srcAt(q);
  }
  if ((i32(u.b.x) & 4) != 0) { c = unpremul(c); }
  var rgb = decodeT(c.rgb, u.a.z);
  rgb = vec3f(dot(u.g0.xyz, rgb), dot(u.g1.xyz, rgb), dot(u.g2.xyz, rgb));
  let src = vec4f(rgb * c.a, c.a) * (cov * u.a.x);
  return blendOver(dst, src, i32(u.a.y));
}
`;

const WGSL_LAYER_HEAD = (srcType: string) => /* wgsl */ `
struct LayerU { m0: vec4f, m1: vec4f, crop: vec4f, size: vec4f, a: vec4f, b: vec4f, color: vec4f, g0: vec4f, g1: vec4f, g2: vec4f, };
@group(0) @binding(0) var smp: sampler;
@group(0) @binding(1) var srcT: ${srcType};
@group(0) @binding(2) var src2T: ${srcType};
@group(0) @binding(3) var dstT: texture_2d<f32>;
@group(0) @binding(4) var<uniform> u: LayerU;
${WGSL_HELPERS}
${WGSL_COLOR}
${WGSL_FULLSCREEN_VS}
`;

export const WGSL_LAYER_TEX = WGSL_LAYER_HEAD("texture_2d<f32>") + layerBodyWgsl(
  "return textureSampleLevel(srcT, smp, uv, 0.0);",
  "return textureSampleLevel(src2T, smp, uv, 0.0);",
);
export const WGSL_LAYER_EXT = WGSL_LAYER_HEAD("texture_external") + layerBodyWgsl(
  "return textureSampleBaseClampToEdge(srcT, smp, clamp(uv, vec2f(0.0), vec2f(1.0)));",
  "return textureSampleBaseClampToEdge(src2T, smp, clamp(uv, vec2f(0.0), vec2f(1.0)));",
);

export const GLSL_LAYER_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D srcT;
uniform sampler2D src2T;
uniform sampler2D dstT;
uniform vec4 u_m0, u_m1, u_crop, u_size, u_a, u_b, u_color, u_g0, u_g1, u_g2;
out vec4 outColor;
${GLSL_HELPERS}
${GLSL_COLOR}
vec2 rotUv(vec2 lu, float r) {
  if (r < 0.5) return lu;
  if (r < 1.5) return vec2(lu.y, 1.0 - lu.x);
  if (r < 2.5) return vec2(1.0 - lu.x, 1.0 - lu.y);
  return vec2(1.0 - lu.y, lu.x);
}
vec4 srcAt(vec2 q) {
  vec2 lu = vec2(dot(u_m0.xyz, vec3(q, 1.0)), dot(u_m1.xyz, vec3(q, 1.0)));
  vec2 su = rotUv(lu, u_a.w);
  int flags = int(u_b.x);
  vec4 c;
  if ((flags & 1) != 0) { c = u_color; }
  else {
    c = textureLod(srcT, su, 0.0);
    if ((flags & 2) != 0) { c = mix(c, textureLod(src2T, su, 0.0), u_b.y); }
  }
  return c;
}
void main() {
  vec2 q = gl_FragCoord.xy;
  vec2 lu = vec2(dot(u_m0.xyz, vec3(q, 1.0)), dot(u_m1.xyz, vec3(q, 1.0)));
  float du = max(length(u_m0.xy), 1e-9);
  float dv = max(length(u_m1.xy), 1e-9);
  float e = min(min((lu.x - u_crop.x) / du, (1.0 - u_crop.y - lu.x) / du), min((lu.y - u_crop.z) / dv, (1.0 - u_crop.w - lu.y) / dv));
  float cov = clamp(e + 0.5, 0.0, 1.0);
  vec4 dst = (int(u_b.x) & 8) != 0 ? vec4(0.0) : texelFetch(dstT, ivec2(q), 0);
  if (cov <= 0.0) { outColor = dst; return; }
  float foot = max(du * u_size.x, dv * u_size.y);
  vec4 c;
  if (foot > 1.5 && (int(u_b.x) & 1) == 0) {
    c = (srcAt(q + vec2(-0.25, -0.25)) + srcAt(q + vec2(0.25, -0.25)) + srcAt(q + vec2(-0.25, 0.25)) + srcAt(q + vec2(0.25, 0.25))) * 0.25;
  } else {
    c = srcAt(q);
  }
  if ((int(u_b.x) & 4) != 0) { c = unpremul(c); }
  vec3 rgb = decodeT(c.rgb, u_a.z);
  rgb = vec3(dot(u_g0.xyz, rgb), dot(u_g1.xyz, rgb), dot(u_g2.xyz, rgb));
  vec4 src = vec4(rgb * c.a, c.a) * (cov * u_a.x);
  outColor = blendOver(dst, src, int(u_a.y));
}
`;

export const GLSL_LAYER_VS = /* glsl */ `#version 300 es
void main() {
  vec2 xy = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(xy * 2.0 - 1.0, 0.0, 1.0);
}
`;

/* ------------------------------------------------------------------ */
/* Output (present / scopes / bitmaps)                                */
/* ------------------------------------------------------------------ */

/** rect = frame placement in target px (x0,y0,x1,y1); p = (transfer, toneMap, dither, flipY); bg = letterbox colour. */
export const WGSL_OUTPUT = /* wgsl */ `
struct OutU { rect: vec4f, p: vec4f, bg: vec4f, g0: vec4f, g1: vec4f, g2: vec4f, };
@group(0) @binding(0) var smp: sampler;
@group(0) @binding(1) var accT: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: OutU;
${WGSL_HELPERS}
${WGSL_COLOR}
${WGSL_FULLSCREEN_VS}
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let q = in.pos.xy;
  if (q.x < u.rect.x || q.y < u.rect.y || q.x >= u.rect.z || q.y >= u.rect.w) { return u.bg; }
  let uv = (q - u.rect.xy) / (u.rect.zw - u.rect.xy);
  let c = textureSampleLevel(accT, smp, uv, 0.0);
  var rgb = select(vec3f(0.0), c.rgb / c.a, c.a > 1e-6);
  rgb = vec3f(dot(u.g0.xyz, rgb), dot(u.g1.xyz, rgb), dot(u.g2.xyz, rgb));
  if (u.p.y > 0.5) { rgb = aces(rgb); }
  var e = encodeT(rgb, u.p.x);
  if (u.p.z > 0.0) { e = e + (hash12(q) - 0.5) * u.p.z; }
  // Extended-range output (HDR canvas) keeps values above SDR white; everything else clamps.
  let hi = select(1.0, 64.0, u.p.x > 3.5);
  let lo = select(0.0, -1.0, u.p.x > 3.5);
  return vec4f(clamp(e, vec3f(lo), vec3f(hi)) * select(1.0, c.a, u.p.w > 0.5), select(1.0, c.a, u.p.w > 0.5));
}
`;

export const GLSL_OUTPUT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D accT;
uniform vec4 u_rect, u_p, u_bg, u_g0, u_g1, u_g2;
uniform vec2 u_target;
uniform float u_flip;
out vec4 outColor;
${GLSL_HELPERS}
${GLSL_COLOR}
void main() {
  vec2 q = vec2(gl_FragCoord.x, u_flip > 0.5 ? u_target.y - gl_FragCoord.y : gl_FragCoord.y);
  if (q.x < u_rect.x || q.y < u_rect.y || q.x >= u_rect.z || q.y >= u_rect.w) { outColor = u_bg; return; }
  vec2 uv = (q - u_rect.xy) / (u_rect.zw - u_rect.xy);
  vec4 c = textureLod(accT, uv, 0.0);
  vec3 rgb = c.a > 1e-6 ? c.rgb / c.a : vec3(0.0);
  rgb = vec3(dot(u_g0.xyz, rgb), dot(u_g1.xyz, rgb), dot(u_g2.xyz, rgb));
  if (u_p.y > 0.5) { rgb = aces(rgb); }
  vec3 e = encodeT(rgb, u_p.x);
  if (u_p.z > 0.0) { e = e + (hash12(q) - 0.5) * u_p.z; }
  float a = u_p.w > 0.5 ? c.a : 1.0;
  outColor = vec4(clamp(e, u_p.x > 3.5 ? -1.0 : 0.0, u_p.x > 3.5 ? 64.0 : 1.0) * a, a);
}
`;

/* ------------------------------------------------------------------ */
/* Export plane packing into RGBA8 texels                             */
/* ------------------------------------------------------------------ */

/**
 * p0 = (srcW, srcH, format, plane), p1 = (Kr, Kb, transfer, straightAlpha), g0..g2 gamut.
 * format: 0 nv12, 1 p010le, 2 yuv422p10le, 3 rgba64le, 4 rgba
 */
const PACK_COMMON = `
  // Encoded display-referred RGB (+ straight alpha) of source pixel p.
`;

export const WGSL_PACK = /* wgsl */ `
struct PackU { p0: vec4f, p1: vec4f, g0: vec4f, g1: vec4f, g2: vec4f, };
@group(0) @binding(0) var accT: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u: PackU;
${WGSL_HELPERS}
${WGSL_COLOR}
${WGSL_FULLSCREEN_VS}
fn rgbAt(p: vec2i) -> vec4f {${PACK_COMMON}
  let s = vec2i(i32(u.p0.x) - 1, i32(u.p0.y) - 1);
  let c = textureLoad(accT, clamp(p, vec2i(0), s), 0);
  var rgb = select(vec3f(0.0), c.rgb / c.a, c.a > 1e-6);
  rgb = vec3f(dot(u.g0.xyz, rgb), dot(u.g1.xyz, rgb), dot(u.g2.xyz, rgb));
  return vec4f(clamp(encodeT(rgb, u.p1.z), vec3f(0.0), vec3f(1.0)), c.a);
}
fn yOf(c: vec3f) -> f32 { return u.p1.x * c.r + (1.0 - u.p1.x - u.p1.y) * c.g + u.p1.y * c.b; }
fn uvOf(c: vec3f) -> vec2f { let y = yOf(c); return vec2f((c.b - y) / (2.0 * (1.0 - u.p1.y)), (c.r - y) / (2.0 * (1.0 - u.p1.x))); }
fn q8(v: f32) -> f32 { return round(clamp(v, 0.0, 255.0)) / 255.0; }
fn lohi(v: f32) -> vec2f { let x = u32(round(clamp(v, 0.0, 65535.0))); return vec2f(f32(x & 255u), f32(x >> 8u)) / 255.0; }
fn y8(c: vec3f) -> f32 { return q8(16.0 + 219.0 * yOf(c)); }
fn c8(v: f32) -> f32 { return q8(128.0 + 224.0 * v); }
fn y10(c: vec3f) -> f32 { return round(64.0 + 876.0 * yOf(c)); }
fn c10(v: f32) -> f32 { return round(512.0 + 896.0 * v); }
fn chroma420(cx: i32, cy: i32) -> vec2f {
  let a = rgbAt(vec2i(2 * cx, 2 * cy)).rgb; let b = rgbAt(vec2i(2 * cx + 1, 2 * cy)).rgb;
  let c = rgbAt(vec2i(2 * cx, 2 * cy + 1)).rgb; let d = rgbAt(vec2i(2 * cx + 1, 2 * cy + 1)).rgb;
  return uvOf((a + b + c + d) * 0.25);
}
fn chroma422(cx: i32, y: i32) -> vec2f {
  return uvOf((rgbAt(vec2i(2 * cx, y)).rgb + rgbAt(vec2i(2 * cx + 1, y)).rgb) * 0.5);
}
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let t = vec2i(in.pos.xy);
  let fmt = i32(u.p0.z); let plane = i32(u.p0.w);
  if (fmt == 0) {
    if (plane == 0) { return vec4f(y8(rgbAt(vec2i(4 * t.x, t.y)).rgb), y8(rgbAt(vec2i(4 * t.x + 1, t.y)).rgb), y8(rgbAt(vec2i(4 * t.x + 2, t.y)).rgb), y8(rgbAt(vec2i(4 * t.x + 3, t.y)).rgb)); }
    let a = chroma420(2 * t.x, t.y); let b = chroma420(2 * t.x + 1, t.y);
    return vec4f(c8(a.x), c8(a.y), c8(b.x), c8(b.y));
  }
  if (fmt == 1) {
    if (plane == 0) { return vec4f(lohi(y10(rgbAt(vec2i(2 * t.x, t.y)).rgb) * 64.0), lohi(y10(rgbAt(vec2i(2 * t.x + 1, t.y)).rgb) * 64.0)); }
    let a = chroma420(t.x, t.y);
    return vec4f(lohi(c10(a.x) * 64.0), lohi(c10(a.y) * 64.0));
  }
  if (fmt == 2) {
    if (plane == 0) { return vec4f(lohi(y10(rgbAt(vec2i(2 * t.x, t.y)).rgb)), lohi(y10(rgbAt(vec2i(2 * t.x + 1, t.y)).rgb))); }
    let a = chroma422(2 * t.x, t.y); let b = chroma422(2 * t.x + 1, t.y);
    if (plane == 1) { return vec4f(lohi(c10(a.x)), lohi(c10(b.x))); }
    return vec4f(lohi(c10(a.y)), lohi(c10(b.y)));
  }
  if (fmt == 3) {
    let c = rgbAt(vec2i(t.x / 2, t.y));
    if ((t.x & 1) == 0) { return vec4f(lohi(c.r * 65535.0), lohi(c.g * 65535.0)); }
    return vec4f(lohi(c.b * 65535.0), lohi(c.a * 65535.0));
  }
  let c = rgbAt(t);
  return vec4f(c.rgb, c.a);
}
`;

export const GLSL_PACK_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D accT;
uniform vec4 u_p0, u_p1, u_g0, u_g1, u_g2;
out vec4 outColor;
${GLSL_HELPERS}
${GLSL_COLOR}
vec4 rgbAt(ivec2 p) {
  ivec2 s = ivec2(int(u_p0.x) - 1, int(u_p0.y) - 1);
  vec4 c = texelFetch(accT, clamp(p, ivec2(0), s), 0);
  vec3 rgb = c.a > 1e-6 ? c.rgb / c.a : vec3(0.0);
  rgb = vec3(dot(u_g0.xyz, rgb), dot(u_g1.xyz, rgb), dot(u_g2.xyz, rgb));
  return vec4(clamp(encodeT(rgb, u_p1.z), 0.0, 1.0), c.a);
}
float yOf(vec3 c) { return u_p1.x * c.r + (1.0 - u_p1.x - u_p1.y) * c.g + u_p1.y * c.b; }
vec2 uvOf(vec3 c) { float y = yOf(c); return vec2((c.b - y) / (2.0 * (1.0 - u_p1.y)), (c.r - y) / (2.0 * (1.0 - u_p1.x))); }
float q8(float v) { return floor(clamp(v, 0.0, 255.0) + 0.5) / 255.0; }
vec2 lohi(float v) { uint x = uint(floor(clamp(v, 0.0, 65535.0) + 0.5)); return vec2(float(x & 255u), float(x >> 8u)) / 255.0; }
float y8(vec3 c) { return q8(16.0 + 219.0 * yOf(c)); }
float c8(float v) { return q8(128.0 + 224.0 * v); }
float y10(vec3 c) { return floor(64.0 + 876.0 * yOf(c) + 0.5); }
float c10(float v) { return floor(512.0 + 896.0 * v + 0.5); }
vec2 chroma420(int cx, int cy) {
  vec3 a = rgbAt(ivec2(2 * cx, 2 * cy)).rgb; vec3 b = rgbAt(ivec2(2 * cx + 1, 2 * cy)).rgb;
  vec3 c = rgbAt(ivec2(2 * cx, 2 * cy + 1)).rgb; vec3 d = rgbAt(ivec2(2 * cx + 1, 2 * cy + 1)).rgb;
  return uvOf((a + b + c + d) * 0.25);
}
vec2 chroma422(int cx, int y) { return uvOf((rgbAt(ivec2(2 * cx, y)).rgb + rgbAt(ivec2(2 * cx + 1, y)).rgb) * 0.5); }
void main() {
  ivec2 t = ivec2(gl_FragCoord.xy);
  int fmt = int(u_p0.z); int plane = int(u_p0.w);
  if (fmt == 0) {
    if (plane == 0) { outColor = vec4(y8(rgbAt(ivec2(4 * t.x, t.y)).rgb), y8(rgbAt(ivec2(4 * t.x + 1, t.y)).rgb), y8(rgbAt(ivec2(4 * t.x + 2, t.y)).rgb), y8(rgbAt(ivec2(4 * t.x + 3, t.y)).rgb)); return; }
    vec2 a = chroma420(2 * t.x, t.y); vec2 b = chroma420(2 * t.x + 1, t.y);
    outColor = vec4(c8(a.x), c8(a.y), c8(b.x), c8(b.y)); return;
  }
  if (fmt == 1) {
    if (plane == 0) { outColor = vec4(lohi(y10(rgbAt(ivec2(2 * t.x, t.y)).rgb) * 64.0), lohi(y10(rgbAt(ivec2(2 * t.x + 1, t.y)).rgb) * 64.0)); return; }
    vec2 a = chroma420(t.x, t.y);
    outColor = vec4(lohi(c10(a.x) * 64.0), lohi(c10(a.y) * 64.0)); return;
  }
  if (fmt == 2) {
    if (plane == 0) { outColor = vec4(lohi(y10(rgbAt(ivec2(2 * t.x, t.y)).rgb)), lohi(y10(rgbAt(ivec2(2 * t.x + 1, t.y)).rgb))); return; }
    vec2 a = chroma422(2 * t.x, t.y); vec2 b = chroma422(2 * t.x + 1, t.y);
    if (plane == 1) { outColor = vec4(lohi(c10(a.x)), lohi(c10(b.x))); return; }
    outColor = vec4(lohi(c10(a.y)), lohi(c10(b.y))); return;
  }
  if (fmt == 3) {
    vec4 c = rgbAt(ivec2(t.x / 2, t.y));
    if ((t.x & 1) == 0) { outColor = vec4(lohi(c.r * 65535.0), lohi(c.g * 65535.0)); return; }
    outColor = vec4(lohi(c.b * 65535.0), lohi(c.a * 65535.0)); return;
  }
  vec4 c = rgbAt(t);
  outColor = vec4(c.rgb, c.a);
}
`;

/** Packed plane sizes (RGBA8 texels) for each raw format. */
export function packPlanes(fmt: "nv12" | "p010le" | "yuv422p10le" | "rgba64le" | "rgba", w: number, h: number): { w: number; h: number }[] {
  switch (fmt) {
    case "nv12": return [{ w: w / 4, h }, { w: w / 4, h: h / 2 }];
    case "p010le": return [{ w: w / 2, h }, { w: w / 2, h: h / 2 }];
    case "yuv422p10le": return [{ w: w / 2, h }, { w: w / 4, h }, { w: w / 4, h }];
    case "rgba64le": return [{ w: w * 2, h }];
    case "rgba": return [{ w, h }];
  }
}

export const PACK_FORMAT_ID = { nv12: 0, p010le: 1, yuv422p10le: 2, rgba64le: 3, rgba: 4 } as const;

/** Luma coefficients (Kr, Kb). */
export const lumaCoefficients = (gamut: "rec709" | "rec2020"): [number, number] => (gamut === "rec2020" ? [0.2627, 0.0593] : [0.2126, 0.0722]);

/* ------------------------------------------------------------------ */
/* Program assembly                                                   */
/* ------------------------------------------------------------------ */

export const wgslEffect = (body: string) => `${WGSL_EFFECT_PRELUDE}\n${WGSL_FULLSCREEN_VS}\n${body}\n@fragment fn fs(in: VOut) -> @location(0) vec4f {\n  // Keep every binding in the auto layout even when the effect body ignores it.\n  _ = textureDimensions(origT); _ = textureDimensions(lutT); _ = smp; _ = u.res;\n  return fx(in.uv);\n}\n`;
export const glslEffect = (body: string) => `${GLSL_EFFECT_PRELUDE}\n${body}\nvoid main() { outColor = fx(v_uv); }\n`;
export const wgslTransition = (body: string) => `${WGSL_TRANSITION_PRELUDE}\n${WGSL_FULLSCREEN_VS}\n${body}\n@fragment fn fs(in: VOut) -> @location(0) vec4f {\n  _ = textureDimensions(aT); _ = textureDimensions(bT); _ = smp; _ = u;\n  return tx(in.uv);\n}\n`;
export const glslTransition = (body: string) => `${GLSL_TRANSITION_PRELUDE}\n${body}\nvoid main() { outColor = tx(v_uv); }\n`;
export { GLSL_FULLSCREEN_VS };
