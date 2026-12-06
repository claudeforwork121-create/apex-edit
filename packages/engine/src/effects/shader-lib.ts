/**
 * Shared shader helpers, written twice (WGSL for WebGPU, GLSL ES 3.0 for the
 * WebGL2 fallback) with identical names and semantics so effect bodies can be
 * ported line for line.
 *
 * Conventions: images are linear-light, premultiplied RGBA. uv (0,0) is the
 * top-left of the image. Effect bodies define `fx(uv)`; transition bodies
 * define `tx(uv)`.
 */

export const WGSL_HELPERS = /* wgsl */ `
fn unpremul(c: vec4f) -> vec4f { if (c.a <= 1e-6) { return vec4f(0.0); } return vec4f(c.rgb / c.a, c.a); }
fn premul(c: vec4f) -> vec4f { return vec4f(c.rgb * c.a, c.a); }
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn toEnc(c: vec3f) -> vec3f {
  let x = max(c, vec3f(0.0));
  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308));
}
fn toLin(c: vec3f) -> vec3f {
  let x = max(c, vec3f(0.0));
  return select(pow((x + 0.055) / 1.055, vec3f(2.4)), x / 12.92, x <= vec3f(0.04045));
}
fn hash12(p: vec2f) -> f32 {
  var q = fract(p * vec2f(0.1031, 0.1030));
  q = q + dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}
fn rgb2hsv(c: vec3f) -> vec3f {
  let K = vec4f(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  let p = mix(vec4f(c.bg, K.wz), vec4f(c.gb, K.xy), step(c.b, c.g));
  let q = mix(vec4f(p.xyw, c.r), vec4f(c.r, p.yzx), step(p.x, c.r));
  let d = q.x - min(q.w, q.y);
  let e = 1.0e-10;
  return vec3f(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
fn hsv2rgb(c: vec3f) -> vec3f {
  let K = vec4f(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3f(0.0), vec3f(1.0)), c.y);
}
fn gauss(x: f32, s: f32) -> f32 { return exp(-0.5 * x * x / max(s * s, 1e-6)); }
`;

export const GLSL_HELPERS = /* glsl */ `
vec4 unpremul(vec4 c) { if (c.a <= 1e-6) { return vec4(0.0); } return vec4(c.rgb / c.a, c.a); }
vec4 premul(vec4 c) { return vec4(c.rgb * c.a, c.a); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 toEnc(vec3 c) {
  vec3 x = max(c, vec3(0.0));
  return mix(1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, x * 12.92, vec3(lessThanEqual(x, vec3(0.0031308))));
}
vec3 toLin(vec3 c) {
  vec3 x = max(c, vec3(0.0));
  return mix(pow((x + 0.055) / 1.055, vec3(2.4)), x / 12.92, vec3(lessThanEqual(x, vec3(0.04045))));
}
float hash12(vec2 p) {
  vec2 q = fract(p * vec2(0.1031, 0.1030));
  q = q + dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}
float gauss(float x, float s) { return exp(-0.5 * x * x / max(s * s, 1e-6)); }
`;

/** Prelude for effect passes. Bindings: sampler, src, orig, lut, uniforms. */
export const WGSL_EFFECT_PRELUDE = /* wgsl */ `
struct FxU { p: array<vec4f, 16>, res: vec4f, misc: vec4f, };
@group(0) @binding(0) var smp: sampler;
@group(0) @binding(1) var srcT: texture_2d<f32>;
@group(0) @binding(2) var origT: texture_2d<f32>;
@group(0) @binding(3) var lutT: texture_2d<f32>;
@group(0) @binding(4) var<uniform> u: FxU;
fn S(uv: vec2f) -> vec4f { return textureSampleLevel(srcT, smp, uv, 0.0); }
fn O(uv: vec2f) -> vec4f { return textureSampleLevel(origT, smp, uv, 0.0); }
fn L(uv: vec2f) -> vec4f { return textureSampleLevel(lutT, smp, uv, 0.0); }
fn P(i: i32) -> vec4f { return u.p[i]; }
fn RES() -> vec2f { return u.res.xy; }
fn TEX() -> vec2f { return u.res.zw; }
fn TIME() -> f32 { return u.misc.x; }
fn SEED() -> f32 { return u.misc.y; }
fn PX() -> f32 { return u.misc.z; }
${WGSL_HELPERS}
`;

export const WGSL_FULLSCREEN_VS = /* wgsl */ `
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut;
  o.pos = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(xy.x, 1.0 - xy.y);
  return o;
}
`;

export const GLSL_EFFECT_PRELUDE = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D srcT;
uniform sampler2D origT;
uniform sampler2D lutT;
uniform vec4 u_p[16];
uniform vec4 u_res;
uniform vec4 u_misc;
in vec2 v_uv;
out vec4 outColor;
vec4 S(vec2 uv) { return textureLod(srcT, uv, 0.0); }
vec4 O(vec2 uv) { return textureLod(origT, uv, 0.0); }
vec4 L(vec2 uv) { return textureLod(lutT, uv, 0.0); }
vec4 P(int i) { return u_p[i]; }
vec2 RES() { return u_res.xy; }
vec2 TEX() { return u_res.zw; }
float TIME() { return u_misc.x; }
float SEED() { return u_misc.y; }
float PX() { return u_misc.z; }
${GLSL_HELPERS}
`;

export const GLSL_FULLSCREEN_VS = /* glsl */ `#version 300 es
out vec2 v_uv;
void main() {
  vec2 xy = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(xy * 2.0 - 1.0, 0.0, 1.0);
  v_uv = xy;
}
`;

/** Transition prelude: from (A) and to (B) images, progress, params. */
export const WGSL_TRANSITION_PRELUDE = /* wgsl */ `
struct TxU { p: array<vec4f, 4>, res: vec4f, misc: vec4f, };
@group(0) @binding(0) var smp: sampler;
@group(0) @binding(1) var aT: texture_2d<f32>;
@group(0) @binding(2) var bT: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: TxU;
fn A(uv: vec2f) -> vec4f { return textureSampleLevel(aT, smp, uv, 0.0); }
fn B(uv: vec2f) -> vec4f { return textureSampleLevel(bT, smp, uv, 0.0); }
fn PROGRESS() -> f32 { return u.misc.x; }
fn P(i: i32) -> vec4f { return u.p[i]; }
fn RES() -> vec2f { return u.res.xy; }
fn inside(uv: vec2f) -> f32 { return step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0); }
${WGSL_HELPERS}
`;

export const GLSL_TRANSITION_PRELUDE = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D aT;
uniform sampler2D bT;
uniform vec4 u_p[4];
uniform vec4 u_res;
uniform vec4 u_misc;
in vec2 v_uv;
out vec4 outColor;
vec4 A(vec2 uv) { return textureLod(aT, uv, 0.0); }
vec4 B(vec2 uv) { return textureLod(bT, uv, 0.0); }
float PROGRESS() { return u_misc.x; }
vec4 P(int i) { return u_p[i]; }
vec2 RES() { return u_res.xy; }
float inside(vec2 uv) { return step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0); }
${GLSL_HELPERS}
`;
