import { memo, useEffect, useRef } from "react";
import type { Clip, MediaAsset, Animatable } from "@apex/contract";
import { FLICKS_PER_SECOND, flicksToSeconds } from "@apex/contract";
import { engine } from "../../engine";

/* ---------- caches shared by all clips ---------- */

const thumbCache = new Map<string, ImageBitmap | Promise<ImageBitmap | null>>();
const waveCache = new Map<string, Float32Array | Promise<Float32Array | null>>();
export const WAVE_BUCKETS_PER_SEC = 200;

function getThumb(mediaId: string, slot: number, slotFlicks: number, h: number, onReady: () => void): ImageBitmap | null {
  const key = `${mediaId}:${slot}:${slotFlicks}:${h}`;
  const v = thumbCache.get(key);
  if (v instanceof ImageBitmap) return v;
  if (!v) {
    const p = engine.getThumbnail(mediaId, slot * slotFlicks, h).then((b) => { thumbCache.set(key, b); onReady(); return b; }).catch(() => null);
    thumbCache.set(key, p);
    if (thumbCache.size > 4000) { const first = thumbCache.keys().next().value; if (first) { const old = thumbCache.get(first); if (old instanceof ImageBitmap) old.close(); thumbCache.delete(first); } }
  }
  return null;
}

function getWave(mediaId: string, onReady: () => void): Float32Array | null {
  const v = waveCache.get(mediaId);
  if (v instanceof Float32Array) return v;
  if (!v) waveCache.set(mediaId, engine.getWaveform(mediaId, WAVE_BUCKETS_PER_SEC).then((w) => { waveCache.set(mediaId, w); onReady(); return w; }).catch(() => null));
  return null;
}

/** Every keyframe time (clip-local) in a clip, for diamonds on the clip body. */
function keyTimes(c: Clip): number[] {
  const out = new Set<number>();
  const visit = (a: unknown) => {
    if (!a || typeof a !== "object") return;
    const anim = a as Partial<Animatable>;
    if (Array.isArray(anim.keyframes) && "value" in anim) { for (const k of anim.keyframes) out.add(k.t); return; }
    for (const v of Object.values(a as Record<string, unknown>)) visit(v);
  };
  if ("transform" in c) visit(c.transform);
  for (const e of c.effects) visit(e.params);
  if (c.type === "media" && c.audio) visit(c.audio);
  if (c.type === "text") { visit(c.fill); visit(c.font); }
  return [...out];
}

export interface ClipViewProps {
  clip: Clip;
  kind: "video" | "audio";
  asset?: MediaAsset;
  x: number; // left in px, relative to timeline content (already scrolled)
  width: number;
  height: number;
  pxPerSecond: number;
  /** Visible horizontal window relative to the clip's left edge, for lazy drawing. */
  visibleFrom: number;
  visibleTo: number;
  selected: boolean;
  transitionSelected: boolean;
  label: string;
}

export const ClipView = memo(function ClipView(p: ClipViewProps) {
  const { clip, kind, asset, x, width, height, pxPerSecond, selected } = p;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const redrawRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const cv = canvasRef.current; if (!cv) return;
      const dpr = window.devicePixelRatio || 1;
      const from = Math.max(0, Math.floor(p.visibleFrom)), to = Math.min(width, Math.ceil(p.visibleTo));
      const w = Math.max(1, to - from);
      cv.style.left = `${from}px`; cv.style.width = `${w}px`; cv.style.height = `${height}px`;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(height * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(height * dpr); }
      const g = cv.getContext("2d"); if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, height);
      const ready = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => redrawRef.current()); };

      if (clip.type === "media" && asset && !asset.offline && kind === "video" && (asset.kind === "video" || asset.kind === "image") && height > 24) {
        const th = Math.max(16, height - 18);
        const ar = asset.video ? asset.video.width / asset.video.height : 16 / 9;
        const tw = th * ar;
        // Thumbnails are snapped to a grid of source times so they stay cached while scrolling/zooming.
        const secPerThumb = tw / pxPerSecond * Math.abs(clip.speed);
        const slotFlicks = Math.max(1, Math.round(Math.pow(2, Math.ceil(Math.log2(Math.max(secPerThumb, 1 / 240)))) * FLICKS_PER_SECOND));
        const firstI = Math.floor((from) / tw), lastI = Math.ceil(to / tw);
        for (let i = firstI; i <= lastI; i++) {
          const px = i * tw;
          const srcT = clip.sourceIn + (px / pxPerSecond) * FLICKS_PER_SECOND * clip.speed;
          const slot = asset.kind === "image" ? 0 : Math.max(0, Math.floor(srcT / slotFlicks));
          const bmp = getThumb(asset.id, slot, slotFlicks, Math.round(th * dpr), ready);
          if (bmp) g.drawImage(bmp, px - from, 18, tw, th);
          else { g.fillStyle = "rgba(0,0,0,0.25)"; g.fillRect(px - from, 18, tw - 1, th); }
        }
      }

      if (clip.type === "media" && asset && !asset.offline && kind === "audio") {
        const wave = getWave(asset.id, ready);
        if (wave) {
          const n = wave.length / 2;
          const mid = height / 2 + 6, amp = (height - 18) / 2;
          let gain = 1;
          if (clip.audio) gain = Math.pow(10, clip.audio.gainDb.value / 20);
          g.fillStyle = "rgba(190, 255, 220, 0.75)";
          for (let px = from; px < to; px++) {
            const s0 = (clip.sourceIn / FLICKS_PER_SECOND + (px / pxPerSecond) * clip.speed) * WAVE_BUCKETS_PER_SEC;
            const s1 = (clip.sourceIn / FLICKS_PER_SECOND + ((px + 1) / pxPerSecond) * clip.speed) * WAVE_BUCKETS_PER_SEC;
            let lo = 0, hi = 0;
            for (let b = Math.floor(Math.min(s0, s1)); b <= Math.floor(Math.max(s0, s1)); b++) {
              if (b < 0 || b >= n) continue;
              lo = Math.min(lo, wave[b * 2]!); hi = Math.max(hi, wave[b * 2 + 1]!);
            }
            lo = Math.max(-1, lo * gain); hi = Math.min(1, hi * gain);
            g.fillRect(px - from, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
          }
        }
      }
    };
    redrawRef.current = draw;
    draw();
    return () => cancelAnimationFrame(raf);
  });

  const keys = selected ? keyTimes(clip) : [];
  const trans = clip.transitionIn;
  const transW = trans ? Math.max(6, flicksToSeconds(trans.duration) * pxPerSecond) : 0;
  const transLeft = trans ? (trans.alignment === "center" ? -transW / 2 : trans.alignment === "start" ? 0 : -transW) : 0;
  const cls = clip.type === "media" ? kind : clip.type;
  const fxCount = clip.effects.filter((e) => e.enabled).length;

  return (
    <div className={`clip ${cls} ${selected ? "selected" : ""} ${clip.enabled ? "" : "disabled"} ${asset?.offline ? "offline" : ""}`}
      style={{ transform: `translateX(${x}px)`, width: Math.max(2, width) }}
      data-clip-id={clip.id}>
      <canvas ref={canvasRef} />
      {width > 30 && <div className="clip-label">
        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{p.label}</span>
        {fxCount > 0 && <span className="fx">fx {fxCount}</span>}
        {clip.type === "media" && clip.speed !== 1 && <span className="speed">{Math.round(clip.speed * 100)}%</span>}
      </div>}
      {keys.length > 0 && <div className="clip-keys">{keys.map((t) => <i key={t} style={{ left: flicksToSeconds(t) * pxPerSecond }} />)}</div>}
      {trans && <div className={`clip-trans ${p.transitionSelected ? "selected" : ""}`} data-transition-of={clip.id} style={{ left: transLeft, width: transW }} title={`${trans.type} (${flicksToSeconds(trans.duration).toFixed(2)} s)`} />}
      <div className="clip-edge l" data-edge="start" />
      <div className="clip-edge r" data-edge="end" />
    </div>
  );
});

export function clearClipCaches(mediaId?: string) {
  for (const k of [...thumbCache.keys()]) if (!mediaId || k.startsWith(`${mediaId}:`)) { const v = thumbCache.get(k); if (v instanceof ImageBitmap) v.close(); thumbCache.delete(k); }
  if (mediaId) waveCache.delete(mediaId); else waveCache.clear();
}
