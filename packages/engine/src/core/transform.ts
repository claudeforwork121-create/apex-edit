/**
 * 2D clip transforms. Every visual layer is placed with
 *   seq = centre + position + R(rotation) · S(scale) · (p − anchor)
 * where p is a point in the layer's displayed box (pixels, relative to its
 * centre). The compositor needs the inverse: output pixel → layer UV.
 */
import { evaluate, type ClipTransform, type Flicks, type Vec2 } from "@apex/contract";

/** Row-major 3x3: [a, b, c, d, e, f, 0, 0, 1] maps (x, y) → (a·x + b·y + c, d·x + e·y + f). */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export const identity = (): Mat3 => [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    o[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
  }
  return o;
}

export function invert(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  return [
    A * inv, -(b * i - c * h) * inv, (b * f - c * e) * inv,
    B * inv, (a * i - c * g) * inv, -(a * f - c * d) * inv,
    C * inv, -(a * h - b * g) * inv, (a * e - b * d) * inv,
  ];
}

export const apply = (m: Mat3, x: number, y: number): [number, number] => [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];

export const translate = (x: number, y: number): Mat3 => [1, 0, x, 0, 1, y, 0, 0, 1];
export const scale = (x: number, y: number): Mat3 => [x, 0, 0, 0, y, 0, 0, 0, 1];
/** Clockwise on screen (y down) for positive degrees. */
export const rotate = (deg: number): Mat3 => {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};

export interface EvaluatedTransform {
  position: Vec2;
  scale: Vec2;
  rotation: number;
  anchor: Vec2;
  crop: [number, number, number, number]; // left, right, top, bottom (0..1)
  opacity: number;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export function evaluateTransform(t: ClipTransform | undefined, local: Flicks): EvaluatedTransform {
  if (!t) return { position: [0, 0], scale: [1, 1], rotation: 0, anchor: [0, 0], crop: [0, 0, 0, 0], opacity: 1 };
  return {
    position: evaluate(t.position, local),
    scale: evaluate(t.scale, local),
    rotation: evaluate(t.rotation, local),
    anchor: evaluate(t.anchor, local),
    crop: [clamp01(evaluate(t.crop.left, local)), clamp01(evaluate(t.crop.right, local)), clamp01(evaluate(t.crop.top, local)), clamp01(evaluate(t.crop.bottom, local))],
    opacity: clamp01(evaluate(t.opacity, local)),
  };
}

/**
 * Layer box → sequence pixels. `box` is the displayed (fitted) size of the
 * layer at scale 1 in sequence pixels.
 */
export function layerToSequence(seqW: number, seqH: number, box: Vec2, tf: EvaluatedTransform): Mat3 {
  // UV (0..1) → box pixels centred on 0
  const uvToBox = multiply(translate(-box[0] / 2, -box[1] / 2), scale(box[0], box[1]));
  const m = multiply(
    translate(seqW / 2 + tf.position[0], seqH / 2 + tf.position[1]),
    multiply(rotate(tf.rotation), multiply(scale(tf.scale[0], tf.scale[1]), translate(-tf.anchor[0], -tf.anchor[1]))),
  );
  return multiply(m, uvToBox);
}

/** Output pixel (in an output of size seq·outScale) → layer UV; null if degenerate (scale 0). */
export function outputToLayerUv(seqW: number, seqH: number, outScale: number, box: Vec2, tf: EvaluatedTransform): Mat3 | null {
  const toSeq = multiply(scale(outScale, outScale), layerToSequence(seqW, seqH, box, tf));
  return invert(toSeq);
}

/** Fit a source of size (w, h) inside the sequence frame, preserving aspect ("scale 1" for media). */
export function fitBox(srcW: number, srcH: number, seqW: number, seqH: number): Vec2 {
  if (srcW <= 0 || srcH <= 0) return [seqW, seqH];
  const s = Math.min(seqW / srcW, seqH / srcH);
  return [srcW * s, srcH * s];
}

/** Axis-aligned bounds (sequence px) of a transformed layer, for culling. */
export function layerBounds(m: Mat3): { x0: number; y0: number; x1: number; y1: number } {
  const pts = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)];
  return {
    x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])),
    x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])),
  };
}
