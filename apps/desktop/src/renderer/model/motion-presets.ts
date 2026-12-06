/**
 * In/out motion presets for any visual clip (pop, slam, slide, punch-in...).
 * They add ordinary keyframes to the clip transform, merged with existing ones.
 */
import type { Animatable, Clip, ClipTransform, Flicks, Keyframe, ParamValue, Vec2 } from "@apex/contract";
import { evaluate, secondsToFlicks } from "@apex/contract";
import { newId } from "./factory";

export type MotionPreset = "pop" | "slam" | "slide-up" | "slide-left" | "slide-right" | "fade" | "punch-in" | "zoom-out";
export const MOTION_PRESETS: { id: MotionPreset; label: string; edges: ("in" | "out")[] }[] = [
  { id: "pop", label: "Pop (scale bounce)", edges: ["in", "out"] },
  { id: "slam", label: "Slam (big to small, shake)", edges: ["in"] },
  { id: "slide-up", label: "Slide up", edges: ["in", "out"] },
  { id: "slide-left", label: "Slide from left", edges: ["in", "out"] },
  { id: "slide-right", label: "Slide from right", edges: ["in", "out"] },
  { id: "fade", label: "Fade", edges: ["in", "out"] },
  { id: "punch-in", label: "Punch-in zoom (footage)", edges: ["in"] },
  { id: "zoom-out", label: "Zoom out", edges: ["in", "out"] },
];

/** Replace keys inside [a, b] with the given ones (other keys stay). */
function put<T extends ParamValue>(an: Animatable<T>, a: Flicks, b: Flicks, keys: [Flicks, T, Keyframe["interp"]?][]) {
  const base = (an.keyframes ?? []).filter((k) => k.t < a - 1 || k.t > b + 1);
  if (!an.keyframes?.length) an.value = keys[keys.length - 1]![1];
  an.keyframes = [...base, ...keys.map(([t, v, i]) => ({ id: newId(), t, v, interp: i ?? "bezier" }) as Keyframe<T>)].sort((x, y) => x.t - y.t);
}

export function applyMotion(clip: Clip, preset: MotionPreset, edge: "in" | "out", seqW: number, seqH: number): boolean {
  if (!("transform" in clip) || !clip.transform) return false;
  const tf: ClipTransform = clip.transform;
  const S = secondsToFlicks, D = clip.duration;
  const len = Math.min(D / 2, S(preset === "punch-in" ? 0.18 : preset === "slam" ? 0.24 : preset === "fade" ? 0.35 : 0.3));
  const [a, b] = edge === "in" ? [0, len] : [D - len, D];
  const restAt = edge === "in" ? b : a; // the clip's normal state at the inner edge
  const pos = evaluate(tf.position, restAt) as Vec2, sc = evaluate(tf.scale, restAt) as Vec2, op = evaluate(tf.opacity, restAt);
  const io = <T,>(outer: T, inner: T): [T, T] => (edge === "in" ? [outer, inner] : [inner, outer]);
  const mul = (v: Vec2, k: number): Vec2 => [v[0] * k, v[1] * k];
  switch (preset) {
    case "pop": {
      const [s0, s1] = io(mul(sc, 0.6), sc);
      const mid = edge === "in" ? a + len * 0.65 : a + len * 0.35;
      put(tf.scale, a, b, [[a, s0], [mid, mul(sc, 1.08)], [b, s1]]);
      const [o0, o1] = io(0, op); put(tf.opacity, a, b, [[a, o0], [a + (edge === "in" ? len * 0.4 : len * 0.6), op], [b, o1]]);
      return true;
    }
    case "slam": {
      put(tf.scale, a, b, [[a, mul(sc, 2.4), "linear"], [a + len * 0.4, mul(sc, 0.94)], [a + len * 0.7, mul(sc, 1.03)], [b, sc]]);
      const j = seqH * 0.006;
      put(tf.position, a + len * 0.4, b, [[a + len * 0.4, pos, "linear"], [a + len * 0.55, [pos[0] + j * 1.3, pos[1] - j], "linear"], [a + len * 0.7, [pos[0] - j, pos[1] + j * 0.8], "linear"], [b, pos]]);
      put(tf.opacity, a, b, [[a, 0, "linear"], [a + len * 0.2, op], [b, op]]);
      return true;
    }
    case "slide-up": case "slide-left": case "slide-right": {
      const off: Vec2 = preset === "slide-up" ? [0, seqH * 0.08] : preset === "slide-left" ? [-seqW * 0.12, 0] : [seqW * 0.12, 0];
      const [p0, p1] = io<Vec2>([pos[0] + off[0], pos[1] + off[1]], pos);
      put(tf.position, a, b, [[a, p0], [b, p1]]);
      const [o0, o1] = io(0, op); put(tf.opacity, a, b, [[a, o0], [b, o1]]);
      return true;
    }
    case "fade": { const [o0, o1] = io(0, op); put(tf.opacity, a, b, [[a, o0], [b, o1]]); return true; }
    case "punch-in": { put(tf.scale, a, b, [[a, sc, "linear"], [b, mul(sc, 1.18)]]); return true; }
    case "zoom-out": { const [s0, s1] = io(mul(sc, 1.25), sc); put(tf.scale, a, b, [[a, s0], [b, s1]]); const [o0, o1] = io(0, op); put(tf.opacity, a, b, [[a, o0], [b, o1]]); return true; }
  }
}
