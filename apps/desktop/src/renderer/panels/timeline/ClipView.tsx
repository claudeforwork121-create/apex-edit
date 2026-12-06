import { memo, useEffect, useRef } from "react";
import type { Clip, MediaAsset, Animatable, Keyframe } from "@apex/contract";
import { FLICKS_PER_SECOND, flicksToSeconds, evaluate } from "@apex/contract";
import { useEditor } from "../../state/store";
import { findClip } from "../../model/edit";
import { newId } from "../../model/factory";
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

/* ---------- clip volume rubber band (audio clips) ---------- */

const DB_TOP = 12, DB_BOTTOM = -48;
const dbToFrac = (db: number) => Math.max(0, Math.min(1, (db - DB_BOTTOM) / (DB_TOP - DB_BOTTOM)));
const fracToDb = (f: number) => Math.round((DB_BOTTOM + Math.max(0, Math.min(1, f)) * (DB_TOP - DB_BOTTOM)) * 10) / 10;

function VolumeBand({ clip, width, height, pxPerSecond }: { clip: Clip & { type: "media" }; width: number; height: number; pxPerSecond: number }) {
  const gain = clip.audio!.gainDb;
  const h = Math.max(4, height - 18);
  const yOf = (db: number) => (1 - dbToFrac(db)) * h;
  const tOf = (x: number) => Math.round((Math.max(0, Math.min(width, x)) / pxPerSecond) * FLICKS_PER_SECOND);
  const keys = gain.keyframes ?? [];
  const pts: string[] = [];
  if (keys.length) {
    const step = Math.max(2, width / 400);
    for (let x = 0; x <= width + 0.01; x += step) pts.push(`${x.toFixed(1)},${yOf(evaluate(gain, tOf(x))).toFixed(1)}`);
  } else pts.push(`0,${yOf(gain.value).toFixed(1)}`, `${width.toFixed(1)},${yOf(gain.value).toFixed(1)}`);

  const mutate = (fn: (a: Animatable<number>) => void, transient: boolean) => {
    const recipe = (d: Parameters<Parameters<ReturnType<typeof useEditor.getState>["apply"]>[1]>[0]) => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
      const r = findClip(q, clip.id);
      if (r && r.clip.type === "media" && r.clip.audio) fn(r.clip.audio.gainDb);
    };
    if (transient) useEditor.getState().applyTransient(recipe); else useEditor.getState().apply("Clip volume", recipe);
  };

  const startDrag = (e: React.PointerEvent, keyId: string | null) => {
    e.stopPropagation(); e.preventDefault();
    const svg = (e.currentTarget as SVGElement).ownerSVGElement ?? (e.currentTarget as SVGSVGElement);
    const rect = svg.getBoundingClientRect();
    const st = useEditor.getState();
    const local = (ev: PointerEvent | React.PointerEvent) => ({ x: ev.clientX - rect.left, f: 1 - (ev.clientY - rect.top) / h });
    const p0 = local(e);
    // Ctrl+click on the line adds a keyframe here (or when the line is already animated).
    let id = keyId;
    if (!id && (e.ctrlKey || e.metaKey || keys.length)) {
      id = newId();
      const t = tOf(p0.x), v = fracToDb(p0.f);
      const newKey = id;
      st.apply("Add volume keyframe", (d) => {
        const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
        const r = findClip(q, clip.id);
        if (!r || r.clip.type !== "media" || !r.clip.audio) return;
        const a = r.clip.audio.gainDb;
        if (!a.keyframes?.length) a.keyframes = [{ id: newId(), t: 0, v: a.value, interp: "linear" } as Keyframe<number>, { id: newId(), t: clip.duration, v: a.value, interp: "linear" } as Keyframe<number>];
        a.keyframes.push({ id: newKey, t, v, interp: "linear" } as Keyframe<number>);
        a.keyframes.sort((x, y) => x.t - y.t);
      });
      if (e.ctrlKey || e.metaKey) return;
    }
    st.beginGesture();
    const base = useEditor.getState().project;
    const target = e.currentTarget as Element;
    (target as HTMLElement).setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      const p = local(ev);
      useEditor.setState({ project: base });
      mutate((a) => {
        if (id) {
          const k = a.keyframes?.find((x) => x.id === id); if (!k) return;
          k.v = fracToDb(p.f);
          if (!ev.shiftKey) k.t = tOf(p.x); // Shift = vertical only
          a.keyframes!.sort((x, y) => x.t - y.t);
        } else a.value = fracToDb(p.f);
      }, true);
    };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); useEditor.getState().commitGesture(id ? "Move volume keyframe" : "Clip volume"); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <svg className="clip-vol" width={width} height={h} style={{ height: h }}>
      <polyline className="hit" points={pts.join(" ")} onPointerDown={(e) => startDrag(e, null)}>
        <title>{`Volume ${keys.length ? "(keyframed)" : `${gain.value.toFixed(1)} dB`} — drag to change, Ctrl+click to add a keyframe`}</title>
      </polyline>
      <polyline className="band" points={pts.join(" ")} pointerEvents="none" />
      {keys.map((k) => (
        <circle key={k.id} className="kf" cx={(k.t / FLICKS_PER_SECOND) * pxPerSecond} cy={yOf(k.v as number)} r={4}
          onPointerDown={(e) => {
            if (e.altKey) {
              e.stopPropagation();
              mutate((a) => { a.keyframes = a.keyframes?.filter((x) => x.id !== k.id); if (a.keyframes && a.keyframes.length < 2) { a.value = (a.keyframes[0]?.v as number) ?? a.value; delete a.keyframes; } }, false);
              return;
            }
            startDrag(e, k.id);
          }}>
          <title>{`${(k.v as number).toFixed(1)} dB — drag to move, Alt+click to delete`}</title>
        </circle>
      ))}
    </svg>
  );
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
        {clip.type === "media" && clip.speedRamp && <span className="speed">ramp</span>}
        {clip.type === "media" && !clip.speedRamp && clip.speed !== 1 && <span className="speed">{Math.round(clip.speed * 100)}%</span>}
      </div>}
      {kind === "audio" && clip.type === "media" && clip.audio && height > 26 && width > 12 && <VolumeBand clip={clip} width={width} height={height} pxPerSecond={pxPerSecond} />}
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
