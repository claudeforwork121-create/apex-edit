/** Painted soft-body values: one byte per vertex (0..254 = 0..1, 255 = not painted), stored as base64. */
export const PAINT_UNSET = 255;

export function encodePaint(v: Uint8Array): string {
  let s = ""; const CH = 0x8000;
  for (let i = 0; i < v.length; i += CH) s += String.fromCharCode(...v.subarray(i, i + CH));
  return btoa(s);
}

export function decodePaint(b64: string, count?: number): Uint8Array {
  const s = atob(b64); const out = new Uint8Array(count ?? s.length).fill(PAINT_UNSET);
  for (let i = 0; i < Math.min(out.length, s.length); i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Default soft-body settings for a new soft body. */
export const SOFT_DEFAULTS = { kind: "solid", massKg: 1, stiffness: 0.3, damping: 0.2, volume: 0.8, friction: 0.6, memory: 0, jiggle: 0.2, resolution: 8 } as const;

/** Default flesh settings. */
export const FLESH_DEFAULTS = { stiffness: 0.5, jiggle: 0.35, depth: 0.03 } as const;
