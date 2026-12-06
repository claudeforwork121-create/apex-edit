/**
 * Transition registry. Video transitions combine the outgoing (A) and incoming
 * (B) clip layers — each already transformed into output space — by progress.
 * The stub's seven come first with identical type ids.
 */
import { secondsToFlicks, type ParamDescriptor, type ParamValue, type TransitionDescriptor } from "@apex/contract";

const half = secondsToFlicks(0.5);
const one = secondsToFlicks(1);
const num = (key: string, label: string, def: number, min: number, max: number, extra: Partial<ParamDescriptor> = {}): ParamDescriptor =>
  ({ key, label, type: "number", default: def, min, max, animatable: false, ...extra });
const dir = (def: string): ParamDescriptor => ({ key: "direction", label: "Direction", type: "enum", default: def, animatable: false,
  options: [{ value: "left", label: "Left" }, { value: "right", label: "Right" }, { value: "up", label: "Up" }, { value: "down", label: "Down" }] });

export interface TransitionImpl {
  descriptor: TransitionDescriptor;
  /** Shader id (video) or null (audio crossfades are mixed by the audio engine). */
  shader: string | null;
  /** p0..p3 uniforms from params. */
  pack?: (p: Record<string, ParamValue>) => number[][];
}

const dirVec = (d: unknown): [number, number] => {
  switch (d) {
    case "right": return [1, 0];
    case "up": return [0, -1];
    case "down": return [0, 1];
    default: return [-1, 0];
  }
};
const numOf = (p: Record<string, ParamValue>, k: string, d: number) => (typeof p[k] === "number" ? (p[k] as number) : d);

export const TRANSITIONS: TransitionImpl[] = [
  { descriptor: { type: "dissolve.cross", label: "Cross Dissolve", category: "Dissolve", appliesTo: ["video"], defaultDuration: half, params: [] }, shader: "cross" },
  { descriptor: { type: "dissolve.dip-black", label: "Dip to Black", category: "Dissolve", appliesTo: ["video"], defaultDuration: half, params: [] }, shader: "dip", pack: () => [[0, 0, 0, 1]] },
  { descriptor: { type: "dissolve.dip-white", label: "Dip to White", category: "Dissolve", appliesTo: ["video"], defaultDuration: half, params: [] }, shader: "dip", pack: () => [[1, 1, 1, 1]] },
  {
    descriptor: { type: "wipe.linear", label: "Linear Wipe", category: "Wipe", appliesTo: ["video"], defaultDuration: half, params: [
      num("angle", "Angle", 0, -180, 180, { unit: "°" }), num("feather", "Feather", 10, 0, 100),
    ] },
    shader: "wipe",
    pack: (p) => { const a = (numOf(p, "angle", 0) * Math.PI) / 180; return [[Math.cos(a), Math.sin(a), numOf(p, "feather", 10) / 100, 0]]; },
  },
  { descriptor: { type: "slide.push", label: "Push", category: "Slide", appliesTo: ["video"], defaultDuration: half, params: [dir("left")] }, shader: "push", pack: (p) => [[...dirVec(p.direction), 0, 0]] },
  { descriptor: { type: "zoom.cross", label: "Cross Zoom", category: "Zoom", appliesTo: ["video"], defaultDuration: half, params: [num("strength", "Strength", 40, 0, 100)] }, shader: "crosszoom", pack: (p) => [[numOf(p, "strength", 40) / 100, 0, 0, 0]] },
  { descriptor: { type: "audio.crossfade", label: "Constant Power", category: "Audio", appliesTo: ["audio"], defaultDuration: half, params: [] }, shader: null },

  { descriptor: { type: "audio.crossfade-linear", label: "Constant Gain", category: "Audio", appliesTo: ["audio"], defaultDuration: half, params: [] }, shader: null },
  { descriptor: { type: "dissolve.additive", label: "Additive Dissolve", category: "Dissolve", appliesTo: ["video"], defaultDuration: half, params: [] }, shader: "additive" },
  { descriptor: { type: "dissolve.film", label: "Film Dissolve", category: "Dissolve", appliesTo: ["video"], defaultDuration: half, params: [] }, shader: "film" },
  {
    descriptor: { type: "wipe.radial", label: "Clock Wipe", category: "Wipe", appliesTo: ["video"], defaultDuration: half, params: [num("startAngle", "Start angle", -90, -180, 180, { unit: "°" }), num("feather", "Feather", 5, 0, 100)] },
    shader: "clock",
    pack: (p) => [[(numOf(p, "startAngle", -90) * Math.PI) / 180, numOf(p, "feather", 5) / 100, 0, 0]],
  },
  {
    descriptor: { type: "wipe.iris", label: "Iris Round", category: "Wipe", appliesTo: ["video"], defaultDuration: half, params: [
      { key: "center", label: "Center", type: "vec2", default: [0.5, 0.5], animatable: false }, num("feather", "Feather", 5, 0, 100),
    ] },
    shader: "iris",
    pack: (p) => { const c = Array.isArray(p.center) ? (p.center as number[]) : [0.5, 0.5]; return [[c[0] ?? 0.5, c[1] ?? 0.5, numOf(p, "feather", 5) / 100, 0]]; },
  },
  { descriptor: { type: "slide.slide", label: "Slide", category: "Slide", appliesTo: ["video"], defaultDuration: half, params: [dir("left")] }, shader: "slide", pack: (p) => [[...dirVec(p.direction), 0, 0]] },
  { descriptor: { type: "zoom.in", label: "Zoom In", category: "Zoom", appliesTo: ["video"], defaultDuration: half, params: [] }, shader: "zoomin" },
  { descriptor: { type: "light.flash", label: "Flash", category: "Light", appliesTo: ["video"], defaultDuration: half, params: [num("intensity", "Intensity", 100, 0, 400, { unit: "%" })] }, shader: "flash", pack: (p) => [[numOf(p, "intensity", 100) / 100 * 3, 0, 0, 0]] },
  {
    descriptor: { type: "3d.flip", label: "Flip", category: "3D", appliesTo: ["video"], defaultDuration: one, params: [
      { key: "axis", label: "Axis", type: "enum", default: "y", animatable: false, options: [{ value: "y", label: "Horizontal" }, { value: "x", label: "Vertical" }] },
    ] },
    shader: "flip",
    pack: (p) => [[p.axis === "x" ? 1 : 0, 0, 0, 0]],
  },
  { descriptor: { type: "3d.cube", label: "Cube Spin", category: "3D", appliesTo: ["video"], defaultDuration: one, params: [dir("left")] }, shader: "cube", pack: (p) => [[...dirVec(p.direction), 0, 0]] },
];

export const TRANSITION_MAP = new Map(TRANSITIONS.map((t) => [t.descriptor.type, t]));

export const TRANSITION_SHADERS: Record<string, { wgsl: string; glsl: string }> = {
  cross: {
    wgsl: `fn tx(uv: vec2f) -> vec4f { return mix(A(uv), B(uv), PROGRESS()); }`,
    glsl: `vec4 tx(vec2 uv) { return mix(A(uv), B(uv), PROGRESS()); }`,
  },
  additive: {
    wgsl: `fn tx(uv: vec2f) -> vec4f { let p = PROGRESS(); return A(uv) * min(1.0, 2.0 - 2.0 * p) + B(uv) * min(1.0, 2.0 * p); }`,
    glsl: `vec4 tx(vec2 uv) { float p = PROGRESS(); return A(uv) * min(1.0, 2.0 - 2.0 * p) + B(uv) * min(1.0, 2.0 * p); }`,
  },
  film: {
    // Dissolve in display-referred space (like film/log dissolves look).
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let a = unpremul(A(uv)); let b = unpremul(B(uv)); let p = PROGRESS();
  let rgb = toLin(mix(toEnc(a.rgb), toEnc(b.rgb), p));
  return premul(vec4f(rgb, mix(a.a, b.a, p)));
}`,
    glsl: `vec4 tx(vec2 uv) {
  vec4 a = unpremul(A(uv)); vec4 b = unpremul(B(uv)); float p = PROGRESS();
  vec3 rgb = toLin(mix(toEnc(a.rgb), toEnc(b.rgb), p));
  return premul(vec4(rgb, mix(a.a, b.a, p)));
}`,
  },
  dip: {
    wgsl: `fn tx(uv: vec2f) -> vec4f { let p = PROGRESS(); let c = P(0); if (p < 0.5) { return mix(A(uv), c, p * 2.0); } return mix(c, B(uv), (p - 0.5) * 2.0); }`,
    glsl: `vec4 tx(vec2 uv) { float p = PROGRESS(); vec4 c = P(0); if (p < 0.5) { return mix(A(uv), c, p * 2.0); } return mix(c, B(uv), (p - 0.5) * 2.0); }`,
  },
  wipe: {
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let d = P(0).xy; let f = max(P(0).z, 0.001);
  let s = dot(uv - 0.5, d) / (abs(d.x) * 0.5 + abs(d.y) * 0.5) * 0.5 + 0.5;
  let e = PROGRESS() * (1.0 + f) - f * 0.5;
  let m = 1.0 - smoothstep(e - f * 0.5, e + f * 0.5, s);
  return mix(A(uv), B(uv), m);
}`,
    glsl: `vec4 tx(vec2 uv) {
  vec2 d = P(0).xy; float f = max(P(0).z, 0.001);
  float s = dot(uv - 0.5, d) / (abs(d.x) * 0.5 + abs(d.y) * 0.5) * 0.5 + 0.5;
  float e = PROGRESS() * (1.0 + f) - f * 0.5;
  float m = 1.0 - smoothstep(e - f * 0.5, e + f * 0.5, s);
  return mix(A(uv), B(uv), m);
}`,
  },
  clock: {
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let asp = RES().x / RES().y;
  let p = (uv - 0.5) * vec2f(asp, 1.0);
  let a = fract((atan2(p.y, p.x) - P(0).x) / 6.2831853 + 1.0);
  let f = max(P(0).y, 0.001);
  let m = 1.0 - smoothstep(PROGRESS() * (1.0 + f) - f, PROGRESS() * (1.0 + f), a);
  return mix(A(uv), B(uv), m);
}`,
    glsl: `vec4 tx(vec2 uv) {
  float asp = RES().x / RES().y;
  vec2 p = (uv - 0.5) * vec2(asp, 1.0);
  float a = fract((atan(p.y, p.x) - P(0).x) / 6.2831853 + 1.0);
  float f = max(P(0).y, 0.001);
  float m = 1.0 - smoothstep(PROGRESS() * (1.0 + f) - f, PROGRESS() * (1.0 + f), a);
  return mix(A(uv), B(uv), m);
}`,
  },
  iris: {
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let asp = RES().x / RES().y;
  let c = P(0).xy; let f = max(P(0).z, 0.001);
  let d = length((uv - c) * vec2f(asp, 1.0));
  let maxd = length(vec2f(max(c.x, 1.0 - c.x) * asp, max(c.y, 1.0 - c.y)));
  let r = PROGRESS() * (maxd + f);
  let m = 1.0 - smoothstep(r - f, r, d);
  return mix(A(uv), B(uv), m);
}`,
    glsl: `vec4 tx(vec2 uv) {
  float asp = RES().x / RES().y;
  vec2 c = P(0).xy; float f = max(P(0).z, 0.001);
  float d = length((uv - c) * vec2(asp, 1.0));
  float maxd = length(vec2(max(c.x, 1.0 - c.x) * asp, max(c.y, 1.0 - c.y)));
  float r = PROGRESS() * (maxd + f);
  float m = 1.0 - smoothstep(r - f, r, d);
  return mix(A(uv), B(uv), m);
}`,
  },
  push: {
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let d = P(0).xy; let p = PROGRESS();
  let ua = uv - d * p; let ub = uv - d * (p - 1.0);
  return A(ua) * inside(ua) + B(ub) * inside(ub);
}`,
    glsl: `vec4 tx(vec2 uv) {
  vec2 d = P(0).xy; float p = PROGRESS();
  vec2 ua = uv - d * p; vec2 ub = uv - d * (p - 1.0);
  return A(ua) * inside(ua) + B(ub) * inside(ub);
}`,
  },
  slide: {
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let d = P(0).xy; let ub = uv - d * (PROGRESS() - 1.0);
  let b = B(ub) * inside(ub);
  return b + A(uv) * (1.0 - b.a);
}`,
    glsl: `vec4 tx(vec2 uv) {
  vec2 d = P(0).xy; vec2 ub = uv - d * (PROGRESS() - 1.0);
  vec4 b = B(ub) * inside(ub);
  return b + A(uv) * (1.0 - b.a);
}`,
  },
  crosszoom: {
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let p = PROGRESS(); let s = P(0).x;
  let amt = sin(p * 3.14159265) * s;
  var a = vec4f(0.0); var b = vec4f(0.0);
  for (var i = 0; i < 12; i = i + 1) {
    let k = 1.0 - amt * f32(i) / 12.0 * 0.5;
    let ua = 0.5 + (uv - 0.5) * k / (1.0 + p * s);
    let ub = 0.5 + (uv - 0.5) * k * (1.0 + (1.0 - p) * s);
    a = a + A(ua); b = b + B(ub);
  }
  return mix(a, b, smoothstep(0.35, 0.65, p)) / 12.0;
}`,
    glsl: `vec4 tx(vec2 uv) {
  float p = PROGRESS(); float s = P(0).x;
  float amt = sin(p * 3.14159265) * s;
  vec4 a = vec4(0.0); vec4 b = vec4(0.0);
  for (int i = 0; i < 12; i++) {
    float k = 1.0 - amt * float(i) / 12.0 * 0.5;
    vec2 ua = 0.5 + (uv - 0.5) * k / (1.0 + p * s);
    vec2 ub = 0.5 + (uv - 0.5) * k * (1.0 + (1.0 - p) * s);
    a += A(ua); b += B(ub);
  }
  return mix(a, b, smoothstep(0.35, 0.65, p)) / 12.0;
}`,
  },
  zoomin: {
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let p = PROGRESS();
  let ub = 0.5 + (uv - 0.5) / max(p, 0.001);
  let b = B(ub) * inside(ub);
  return b + A(uv) * (1.0 - b.a);
}`,
    glsl: `vec4 tx(vec2 uv) {
  float p = PROGRESS();
  vec2 ub = 0.5 + (uv - 0.5) / max(p, 0.001);
  vec4 b = B(ub) * inside(ub);
  return b + A(uv) * (1.0 - b.a);
}`,
  },
  flash: {
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let p = PROGRESS(); let w = P(0).x * pow(1.0 - abs(p * 2.0 - 1.0), 2.0);
  let c = mix(A(uv), B(uv), smoothstep(0.4, 0.6, p));
  return vec4f(c.rgb + vec3f(w) * c.a, c.a);
}`,
    glsl: `vec4 tx(vec2 uv) {
  float p = PROGRESS(); float w = P(0).x * pow(1.0 - abs(p * 2.0 - 1.0), 2.0);
  vec4 c = mix(A(uv), B(uv), smoothstep(0.4, 0.6, p));
  return vec4(c.rgb + vec3(w) * c.a, c.a);
}`,
  },
  flip: {
    // Card flip with perspective; axis 0 = around Y, 1 = around X.
    wgsl: `fn tx(uv: vec2f) -> vec4f {
  let p = PROGRESS();
  let ax = P(0).x;
  let ang = select(p, p - 1.0, p >= 0.5) * 3.14159265;
  var q = uv * 2.0 - 1.0;
  if (ax > 0.5) { q = q.yx; }
  let dist = 2.5;
  let den = cos(ang) - q.x * sin(ang) / dist;
  let xp = q.x / den;
  let yp = q.y * (1.0 + xp * sin(ang) / dist);
  var s = vec2f(xp, yp);
  if (ax > 0.5) { s = s.yx; }
  let t = s * 0.5 + 0.5;
  let ok = inside(t) * step(0.0001, den);
  if (p < 0.5) { return A(t) * ok; }
  return B(t) * ok;
}`,
    glsl: `vec4 tx(vec2 uv) {
  float p = PROGRESS();
  float ax = P(0).x;
  float ang = (p >= 0.5 ? p - 1.0 : p) * 3.14159265;
  vec2 q = uv * 2.0 - 1.0;
  if (ax > 0.5) { q = q.yx; }
  float dist = 2.5;
  float den = cos(ang) - q.x * sin(ang) / dist;
  float xp = q.x / den;
  float yp = q.y * (1.0 + xp * sin(ang) / dist);
  vec2 s = vec2(xp, yp);
  if (ax > 0.5) { s = s.yx; }
  vec2 t = s * 0.5 + 0.5;
  float ok = inside(t) * step(0.0001, den);
  if (p < 0.5) { return A(t) * ok; }
  return B(t) * ok;
}`,
  },
  cube: {
    // Two faces of a cube rotating 90°; direction picks the axis/sign.
    wgsl: `fn face(q: vec2f, ang: f32) -> vec3f {
  let dist = 3.0;
  let den = cos(ang) - q.x * sin(ang) / dist;
  let xp = q.x / den;
  let yp = q.y * (1.0 + xp * sin(ang) / dist);
  return vec3f(xp, yp, den);
}
fn tx(uv: vec2f) -> vec4f {
  let p = PROGRESS();
  let d = P(0).xy;
  var q = uv * 2.0 - 1.0;
  let vertical = abs(d.y) > 0.5;
  if (vertical) { q = q.yx; }
  let sgn = select(1.0, -1.0, d.x + d.y < 0.0);
  let fa = face(q, -sgn * p * 1.5707963);
  let fb = face(q, sgn * (1.0 - p) * 1.5707963);
  var ta = fa.xy * 0.5 + 0.5; var tb = fb.xy * 0.5 + 0.5;
  if (vertical) { ta = ta.yx; tb = tb.yx; }
  let a = A(ta) * inside(ta) * step(0.0001, fa.z);
  let b = B(tb) * inside(tb) * step(0.0001, fb.z);
  return b + a * (1.0 - b.a);
}`,
    glsl: `vec3 face(vec2 q, float ang) {
  float dist = 3.0;
  float den = cos(ang) - q.x * sin(ang) / dist;
  float xp = q.x / den;
  float yp = q.y * (1.0 + xp * sin(ang) / dist);
  return vec3(xp, yp, den);
}
vec4 tx(vec2 uv) {
  float p = PROGRESS();
  vec2 d = P(0).xy;
  vec2 q = uv * 2.0 - 1.0;
  bool vertical = abs(d.y) > 0.5;
  if (vertical) { q = q.yx; }
  float sgn = (d.x + d.y < 0.0) ? -1.0 : 1.0;
  vec3 fa = face(q, -sgn * p * 1.5707963);
  vec3 fb = face(q, sgn * (1.0 - p) * 1.5707963);
  vec2 ta = fa.xy * 0.5 + 0.5; vec2 tb = fb.xy * 0.5 + 0.5;
  if (vertical) { ta = ta.yx; tb = tb.yx; }
  vec4 a = A(ta) * inside(ta) * step(0.0001, fa.z);
  vec4 b = B(tb) * inside(tb) * step(0.0001, fb.z);
  return b + a * (1.0 - b.a);
}`,
  },
};

/** Audio crossfade gains for progress p: [outgoing, incoming]. */
export function crossfadeGains(type: string, p: number): [number, number] {
  const t = Math.min(1, Math.max(0, p));
  if (type === "audio.crossfade-linear") return [1 - t, t];
  return [Math.cos((t * Math.PI) / 2), Math.sin((t * Math.PI) / 2)];
}
