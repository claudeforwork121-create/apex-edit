/** Text clips → cached Canvas2D rasters (fill, stroke, shadow, multi-line, alignment). */
import { evaluate, type Color, type Flicks, type TextClip } from "@apex/contract";
import { LruCache } from "../core/frame-cache";

export interface TextRaster {
  canvas: OffscreenCanvas;
  key: string;
  /** Texture size (raster pixels). */
  width: number;
  height: number;
  /** Layer box in sequence pixels (texture size / raster scale). */
  boxW: number;
  boxH: number;
}

const enc = (x: number) => {
  const v = Math.max(0, Math.min(1, x));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
};
/** Linear-light Color → CSS sRGB string. */
export const cssColor = (c: Color): string =>
  `rgba(${Math.round(enc(c[0]) * 255)},${Math.round(enc(c[1]) * 255)},${Math.round(enc(c[2]) * 255)},${Math.max(0, Math.min(1, c[3]))})`;

export class TextRasterizer {
  private cache = new LruCache<string, TextRaster>(96 * 1024 * 1024);
  private measure: OffscreenCanvasRenderingContext2D | null = null;

  raster(clip: TextClip, local: Flicks, rasterScale: number): TextRaster | null {
    if (typeof OffscreenCanvas === "undefined") return null;
    const size = Math.max(1, evaluate(clip.font.size, local));
    const fill = evaluate(clip.fill, local);
    const strokeW = clip.stroke ? Math.max(0, evaluate(clip.stroke.width, local)) : 0;
    const strokeC = clip.stroke ? evaluate(clip.stroke.color, local) : null;
    const sh = clip.shadow;
    // Quantise so tiny keyframe changes don't re-raster every frame needlessly.
    const rs = Math.round(Math.max(0.05, Math.min(8, rasterScale)) * 64) / 64;
    const px = Math.round(size * rs * 2) / 2;
    const totalChars = clip.text.replace(/\r?\n/g, "").length;
    const shown = clip.reveal ? Math.max(0, Math.min(totalChars, Math.floor(evaluate(clip.reveal, local) * totalChars + 1e-6))) : totalChars;
    if (shown === 0) return null;
    const key = JSON.stringify([shown, clip.text, clip.font.family, clip.font.weight, clip.font.italic, px, fill.map((v) => Math.round(v * 1000)), strokeW && Math.round(strokeW * rs * 2) / 2, strokeC?.map((v) => Math.round(v * 1000)), sh, clip.align, rs]);
    const hit = this.cache.get(key);
    if (hit) return hit;

    const font = `${clip.font.italic ? "italic " : ""}${Math.round(clip.font.weight)} ${px}px "${clip.font.family.replace(/"/g, "")}", ${/mono|courier|consolas|menlo/i.test(clip.font.family) ? "monospace" : "sans-serif"}`;
    if (!this.measure) this.measure = new OffscreenCanvas(1, 1).getContext("2d");
    const m = this.measure;
    if (!m) return null;
    m.font = font;
    const lines = clip.text.split(/\r?\n/);
    const widths = lines.map((l) => m.measureText(l || " ").width);
    const metrics = m.measureText("Mg");
    const ascent = metrics.actualBoundingBoxAscent || px * 0.8;
    const descent = metrics.actualBoundingBoxDescent || px * 0.2;
    const lineH = px * 1.2;
    const maxW = Math.max(1, ...widths);
    const stroke = strokeW * rs;
    const shBlur = sh ? sh.blur * rs : 0;
    const shOff = sh ? [sh.offset[0] * rs, sh.offset[1] * rs] : [0, 0];
    const pad = Math.ceil(stroke + shBlur * 2 + Math.max(Math.abs(shOff[0]!), Math.abs(shOff[1]!)) + 2);
    const textH = lineH * (lines.length - 1) + ascent + descent;
    const w = Math.min(8192, Math.ceil(maxW + pad * 2));
    const h = Math.min(8192, Math.ceil(textH + pad * 2));
    const canvas = new OffscreenCanvas(w, h);
    const g = canvas.getContext("2d");
    if (!g) return null;
    g.font = font;
    g.textBaseline = "alphabetic";
    g.lineJoin = "round";
    g.miterLimit = 2;
    // Characters left to draw (typewriter reveal), counted across lines.
    const visible: string[] = [];
    { let left = shown; for (const l of lines) { visible.push(l.slice(0, Math.max(0, left))); left -= l.length; } }
    const draw = (pass: "shadow" | "stroke" | "fill") => {
      visible.forEach((line, i) => {
        const lw = widths[i]!;
        const x = clip.align === "left" ? pad : clip.align === "right" ? pad + maxW - lw : pad + (maxW - lw) / 2;
        const y = pad + ascent + i * lineH;
        if (pass === "stroke") g.strokeText(line, x, y);
        else g.fillText(line, x, y);
      });
    };
    if (sh && sh.color[3] > 0) {
      g.save();
      g.shadowColor = cssColor(sh.color);
      g.shadowBlur = shBlur;
      g.shadowOffsetX = shOff[0]!;
      g.shadowOffsetY = shOff[1]!;
      g.fillStyle = cssColor(fill);
      if (stroke > 0 && strokeC) { g.strokeStyle = cssColor(strokeC); g.lineWidth = stroke * 2; draw("stroke"); }
      draw("fill");
      g.restore();
    }
    if (stroke > 0 && strokeC) {
      g.strokeStyle = cssColor(strokeC);
      g.lineWidth = stroke * 2;
      draw("stroke");
    }
    g.fillStyle = cssColor(fill);
    draw("fill");
    const r: TextRaster = { canvas, key, width: w, height: h, boxW: w / rs, boxH: h / rs };
    this.cache.set(key, r, w * h * 4);
    return r;
  }

  clear(): void { this.cache.clear(); }
}
