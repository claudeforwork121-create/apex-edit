/**
 * Video scopes from a downscaled read-back of the program frame (display-
 * referred Rec.709 R'G'B'): luma waveform, RGB parade, vectorscope, histogram.
 * The accumulation is pure (unit-tested); drawing produces ImageBitmaps.
 */
export type ScopeKind = "waveform" | "vectorscope" | "histogram" | "parade";

const KR = 0.2126, KB = 0.0722, KG = 1 - KR - KB;

export interface ScopeData {
  /** waveform: W x 256 luma counts (row 0 = 100%). */
  waveform?: Uint32Array;
  /** parade: 3 x (W x 256) counts, R then G then B. */
  parade?: Uint32Array;
  /** vectorscope: 256 x 256 counts (centre = neutral). */
  vector?: Uint32Array;
  /** histogram: 4 x 256 bins: R, G, B, luma. */
  histogram?: Uint32Array;
  width: number;
}

export function accumulateScopes(px: Uint8Array, w: number, h: number, kinds: readonly ScopeKind[]): ScopeData {
  const want = new Set(kinds);
  const out: ScopeData = { width: w };
  const wf = want.has("waveform") ? new Uint32Array(w * 256) : null;
  const pa = want.has("parade") ? new Uint32Array(3 * w * 256) : null;
  const vs = want.has("vectorscope") ? new Uint32Array(256 * 256) : null;
  const hi = want.has("histogram") ? new Uint32Array(4 * 256) : null;
  const plane = w * 256;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = px[i]!, g = px[i + 1]!, b = px[i + 2]!;
      const yl = KR * r + KG * g + KB * b; // 0..255
      const yi = Math.min(255, Math.max(0, Math.round(yl)));
      if (wf) wf[(255 - yi) * w + x]!++;
      if (pa) {
        pa[(255 - r) * w + x]!++;
        pa[plane + (255 - g) * w + x]!++;
        pa[2 * plane + (255 - b) * w + x]!++;
      }
      if (vs) {
        // Cb/Cr in -0.5..0.5 → 0..255 (Cr up, Cb right).
        const cb = (b - yl) / (2 * (1 - KB) * 255);
        const cr = (r - yl) / (2 * (1 - KR) * 255);
        const vx = Math.min(255, Math.max(0, Math.round(128 + cb * 255)));
        const vy = Math.min(255, Math.max(0, Math.round(128 - cr * 255)));
        vs[vy * 256 + vx]!++;
      }
      if (hi) {
        hi[r]!++;
        hi[256 + g]!++;
        hi[512 + b]!++;
        hi[768 + yi]!++;
      }
    }
  }
  if (wf) out.waveform = wf;
  if (pa) out.parade = pa;
  if (vs) out.vector = vs;
  if (hi) out.histogram = hi;
  return out;
}

/** Map counts to 0..1 brightness with a soft log curve (normalised per image). */
function intensity(counts: Uint32Array, scaleFor: number): (n: number) => number {
  let max = 0;
  for (let i = 0; i < counts.length; i++) if (counts[i]! > max) max = counts[i]!;
  const ref = Math.max(1, Math.min(max, scaleFor));
  const k = 1 / Math.log1p(ref);
  return (n) => (n <= 0 ? 0 : Math.min(1, Math.log1p(n) * k));
}

function canvas(w: number, h: number): { c: OffscreenCanvas; g: OffscreenCanvasRenderingContext2D } {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d")!;
  return { c, g };
}

function graticuleLines(g: OffscreenCanvasRenderingContext2D, w: number, h: number): void {
  g.strokeStyle = "rgba(255,255,255,0.14)";
  g.lineWidth = 1;
  g.fillStyle = "rgba(255,255,255,0.35)";
  g.font = "10px sans-serif";
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = Math.round((1 - pct / 100) * (h - 1)) + 0.5;
    g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
    g.fillText(String(pct), 2, Math.max(9, y - 2));
  }
}

function traceImage(counts: Uint32Array, w: number, rgb: [number, number, number], density: number): ImageData {
  const img = new ImageData(w, 256);
  const f = intensity(counts, density);
  for (let i = 0; i < w * 256; i++) {
    const v = f(counts[i]!);
    if (v <= 0) continue;
    const o = i * 4;
    img.data[o] = rgb[0] * v; img.data[o + 1] = rgb[1] * v; img.data[o + 2] = rgb[2] * v; img.data[o + 3] = 255 * Math.min(1, v * 1.4);
  }
  return img;
}

export function drawScopes(d: ScopeData, h: number): Record<string, ImageBitmap> {
  const res: Record<string, ImageBitmap> = {};
  const w = d.width;
  const density = Math.max(4, h / 6);
  if (d.waveform) {
    const { c, g } = canvas(w, 256);
    g.fillStyle = "#0b0d10"; g.fillRect(0, 0, w, 256);
    const tmp = canvas(w, 256);
    tmp.g.putImageData(traceImage(d.waveform, w, [140, 255, 160], density), 0, 0);
    g.drawImage(tmp.c, 0, 0);
    graticuleLines(g, w, 256);
    res.waveform = c.transferToImageBitmap();
  }
  if (d.parade) {
    const pw = w, total = pw * 3;
    const { c, g } = canvas(total, 256);
    g.fillStyle = "#0b0d10"; g.fillRect(0, 0, total, 256);
    const colors: [number, number, number][] = [[255, 90, 90], [90, 255, 120], [100, 150, 255]];
    for (let k = 0; k < 3; k++) {
      const sub = d.parade.subarray(k * pw * 256, (k + 1) * pw * 256);
      const tmp = canvas(pw, 256);
      tmp.g.putImageData(traceImage(sub, pw, colors[k]!, density), 0, 0);
      g.drawImage(tmp.c, k * pw, 0);
    }
    graticuleLines(g, total, 256);
    g.strokeStyle = "rgba(255,255,255,0.25)";
    for (const x of [pw, 2 * pw]) { g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, 256); g.stroke(); }
    res.parade = c.transferToImageBitmap();
  }
  if (d.vector) {
    const { c, g } = canvas(256, 256);
    g.fillStyle = "#0b0d10"; g.fillRect(0, 0, 256, 256);
    const img = new ImageData(256, 256);
    const f = intensity(d.vector, density * 4);
    for (let i = 0; i < 256 * 256; i++) {
      const v = f(d.vector[i]!);
      if (v <= 0) continue;
      const x = (i % 256) - 128, y = 128 - Math.floor(i / 256);
      // Tint by hue position so colour casts read at a glance.
      const ang = Math.atan2(y, x);
      const o = i * 4;
      img.data[o] = 150 + 105 * Math.max(0, Math.cos(ang - 1.9));
      img.data[o + 1] = 200;
      img.data[o + 2] = 150 + 105 * Math.max(0, Math.cos(ang + 1.2));
      img.data[o + 3] = 255 * Math.min(1, v * 1.5);
    }
    const tmp = canvas(256, 256);
    tmp.g.putImageData(img, 0, 0);
    g.drawImage(tmp.c, 0, 0);
    // Graticule: 75% and 100% saturation rings, primary/secondary targets, skin-tone line.
    g.strokeStyle = "rgba(255,255,255,0.18)";
    for (const rr of [0.75, 1]) { g.beginPath(); g.arc(128, 128, rr * 110, 0, Math.PI * 2); g.stroke(); }
    g.beginPath(); g.moveTo(0, 128.5); g.lineTo(256, 128.5); g.moveTo(128.5, 0); g.lineTo(128.5, 256); g.stroke();
    const targets: [string, number, number, number][] = [["R", 1, 0, 0], ["Mg", 1, 0, 1], ["B", 0, 0, 1], ["Cy", 0, 1, 1], ["G", 0, 1, 0], ["Yl", 1, 1, 0]];
    g.fillStyle = "rgba(255,255,255,0.45)";
    g.font = "9px sans-serif";
    for (const [name, r, gg, b] of targets) {
      const yl = KR * r + KG * gg + KB * b;
      const cb = (b - yl) / (2 * (1 - KB)), cr = (r - yl) / (2 * (1 - KR));
      const x = 128 + cb * 255 * 0.75, y = 128 - cr * 255 * 0.75;
      g.strokeRect(x - 4, y - 4, 8, 8);
      g.fillText(name, x + 6, y + 3);
    }
    // Skin tone line (~123°).
    g.strokeStyle = "rgba(255,200,150,0.35)";
    const a = (123 * Math.PI) / 180;
    g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.cos(a) * 120, 128 - Math.sin(a) * 120); g.stroke();
    res.vectorscope = c.transferToImageBitmap();
  }
  if (d.histogram) {
    const HW = 512, HH = 200;
    const { c, g } = canvas(HW, HH);
    g.fillStyle = "#0b0d10"; g.fillRect(0, 0, HW, HH);
    let max = 1;
    for (let k = 0; k < 4; k++) for (let i = 2; i < 254; i++) max = Math.max(max, d.histogram[k * 256 + i]!);
    const colors = ["rgba(255,80,80,0.55)", "rgba(80,255,110,0.55)", "rgba(90,140,255,0.55)", "rgba(230,230,230,0.35)"];
    g.globalCompositeOperation = "lighter";
    for (let k = 0; k < 4; k++) {
      g.fillStyle = colors[k]!;
      g.beginPath();
      g.moveTo(0, HH);
      for (let i = 0; i < 256; i++) {
        const v = Math.min(1, d.histogram[k * 256 + i]! / max);
        g.lineTo((i / 255) * HW, HH - v * (HH - 4));
      }
      g.lineTo(HW, HH);
      g.closePath();
      g.fill();
    }
    g.globalCompositeOperation = "source-over";
    res.histogram = c.transferToImageBitmap();
  }
  return res;
}

export function blankScopes(kinds: readonly ScopeKind[]): Record<string, ImageBitmap> {
  const out: Record<string, ImageBitmap> = {};
  for (const k of kinds) {
    const w = k === "vectorscope" ? 256 : k === "histogram" ? 512 : k === "parade" ? 768 : 512;
    const h = k === "histogram" ? 200 : 256;
    const { c, g } = canvas(w, h);
    g.fillStyle = "#0b0d10"; g.fillRect(0, 0, w, h);
    out[k] = c.transferToImageBitmap();
  }
  return out;
}
