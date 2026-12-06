/**
 * On-monitor mask handles for the selected clip: drag the centre or corners of
 * rectangle/ellipse masks, or the points of a pen path. Shift-click a path edge
 * to insert a point; Alt-click a point to delete it. Dense generated paths (night-vision
 * presets) show only their outline, which drags as a whole.
 */
import { useRef } from "react";
import type { Animatable, Clip, EffectInstance, Flicks, MediaClip, Project, SolidClip } from "@apex/contract";
import { evaluate, frameDuration } from "@apex/contract";
import { useEditor, activeSequence } from "../state/store";
import { findClip, setAnimatable } from "../model/edit";

type Pt = [number, number];
interface Frame { fx: number; fy: number; fw: number; fh: number; seqW: number; seqH: number }

const MASK = "utility.mask";

/** Box uv ↔ screen px for a clip (mirrors the engine's layerToSequence). */
function mapping(clip: MediaClip | SolidClip, box: Pt, local: Flicks, f: Frame) {
  const tf = clip.transform;
  const pos: Pt = tf ? evaluate(tf.position, local) : [0, 0], sc: Pt = tf ? evaluate(tf.scale, local) : [1, 1];
  const rot = tf ? (evaluate(tf.rotation, local) * Math.PI) / 180 : 0, anc: Pt = tf ? evaluate(tf.anchor, local) : [0, 0];
  const c = Math.cos(rot), s = Math.sin(rot), k = f.fw / f.seqW;
  const toScreen = (u: Pt): Pt => {
    const bx = (u[0] - 0.5) * box[0] - anc[0], by = (u[1] - 0.5) * box[1] - anc[1];
    const x = bx * sc[0], y = by * sc[1];
    return [f.fx + (f.seqW / 2 + pos[0] + x * c - y * s) * k, f.fy + (f.seqH / 2 + pos[1] + x * s + y * c) * k];
  };
  const toUv = (p: Pt): Pt => {
    const X = (p[0] - f.fx) / k - f.seqW / 2 - pos[0], Y = (p[1] - f.fy) / k - f.seqH / 2 - pos[1];
    const x = (X * c + Y * s) / (sc[0] || 1e-6), y = (-X * s + Y * c) / (sc[1] || 1e-6);
    return [(x + anc[0]) / box[0] + 0.5, (y + anc[1]) / box[1] + 0.5];
  };
  return { toScreen, toUv, rot };
}

const parsePath = (s: string): Pt[] => s.split(";").map((p) => p.split(",").map(Number) as Pt).filter((p) => p.length === 2 && p.every(Number.isFinite));
const fmtPath = (pts: Pt[]) => pts.map((p) => `${+p[0].toFixed(4)},${+p[1].toFixed(4)}`).join(";");

export function MaskOverlay({ frame }: { frame: Frame }) {
  const sel = useEditor((s) => (s.selectedClips.length === 1 ? s.selectedClips[0] : null));
  const playhead = useEditor((s) => s.playhead);
  const project = useEditor((s) => s.project);
  const autoKey = useEditor((s) => s.autoKey);
  const drag = useRef<{ fxId: string; kind: string; index?: number; start: Pt; orig: unknown } | null>(null);
  if (!sel) return null;
  const seq = activeSequence(useEditor.getState());
  const ref = findClip(seq, sel);
  const clip = ref?.clip as Clip | undefined;
  if (!clip || (clip.type !== "media" && clip.type !== "solid") || ref?.kind !== "video") return null;
  if (playhead < clip.start || playhead >= clip.start + clip.duration) return null;
  const masks = clip.effects.filter((e) => e.type === MASK && e.enabled);
  if (!masks.length) return null;
  const local = playhead - clip.start;
  let box: Pt = [frame.seqW, frame.seqH];
  if (clip.type === "media") {
    const v = project.media.find((m) => m.id === clip.mediaId)?.video;
    if (v) {
      const r = v.rotation === 90 || v.rotation === 270;
      const w = r ? v.height : v.width, h = r ? v.width : v.height, k = Math.min(frame.seqW / w, frame.seqH / h);
      box = [w * k, h * k];
    }
  }
  const m = mapping(clip, box, local, frame);
  const half = frameDuration(seq.settings.fps) / 2;
  const val = <T,>(fx: EffectInstance, k: string, d: T): T => (fx.params[k] ? (evaluate(fx.params[k] as Animatable, local) as T) : d);

  /** Write a param of one mask (keyframes at the playhead when the param is animated or auto-key is on). */
  const write = (fxId: string, key: string, v: Pt | string, transient: boolean) => {
    const recipe = (d: Project) => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
      const c = findClip(q, clip.id)?.clip;
      const fx = c?.effects.find((e) => e.id === fxId);
      if (!fx) return;
      fx.params[key] ??= { value: v };
      setAnimatable(fx.params[key] as Animatable, local, v, autoKey, half);
    };
    if (transient) useEditor.getState().applyTransient(recipe);
    else useEditor.getState().apply("Edit mask", recipe);
  };

  const startDrag = (e: React.PointerEvent, fxId: string, kind: string, orig: unknown, index?: number) => {
    e.stopPropagation(); e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    useEditor.getState().beginGesture();
    drag.current = { fxId, kind, index, start: [e.clientX, e.clientY], orig };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    const rect = (e.currentTarget as Element).getBoundingClientRect();
    const p = m.toUv([e.clientX - rect.left, e.clientY - rect.top]);
    const p0 = m.toUv([d.start[0] - rect.left, d.start[1] - rect.top]);
    const du: Pt = [p[0] - p0[0], p[1] - p0[1]];
    if (d.kind === "center") { const o = d.orig as Pt; write(d.fxId, "center", [o[0] + du[0], o[1] + du[1]], true); }
    else if (d.kind === "corner") {
      const { c } = d.orig as { c: Pt; rot: number };
      // Size from the pointer's offset to the centre, in the mask's rotated frame.
      const rr = (d.orig as { rot: number }).rot, dx = (p[0] - c[0]) * box[0], dy = (p[1] - c[1]) * box[1];
      const lx = Math.abs(dx * Math.cos(rr) + dy * Math.sin(rr)), ly = Math.abs(-dx * Math.sin(rr) + dy * Math.cos(rr));
      write(d.fxId, "size", [Math.max(0.005, (2 * lx) / box[0]), Math.max(0.005, (2 * ly) / box[1])], true);
    } else if (d.kind === "point") {
      const pts = (d.orig as Pt[]).map((x) => [...x] as Pt);
      pts[d.index!] = [pts[d.index!]![0] + du[0], pts[d.index!]![1] + du[1]];
      write(d.fxId, "path", fmtPath(pts), true);
    } else if (d.kind === "path") {
      write(d.fxId, "path", fmtPath((d.orig as Pt[]).map((x) => [x[0] + du[0], x[1] + du[1]] as Pt)), true);
    }
  };
  const onUp = () => { if (drag.current) { drag.current = null; useEditor.getState().commitGesture("Edit mask"); } };

  return (
    <svg className="mask-overlay" width="100%" height="100%" onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      {masks.map((fx) => {
        const shape = String(val<string>(fx, "shape", "ellipse"));
        if (shape === "path") {
          const pts = parsePath(String(val(fx, "path", "")));
          const sp = pts.map(m.toScreen);
          return (
            <g key={fx.id}>
              <polygon points={sp.map((p) => p.join(",")).join(" ")} className="mask-line" onPointerDown={(e) => {
                if (e.shiftKey) { // insert a point on the nearest edge
                  const rect = (e.currentTarget.ownerSVGElement as Element).getBoundingClientRect();
                  const u = m.toUv([e.clientX - rect.left, e.clientY - rect.top]);
                  let best = 0, bd = Infinity;
                  for (let i = 0; i < pts.length; i++) { const a = pts[i]!, b = pts[(i + 1) % pts.length]!; const d = Math.hypot(u[0] - (a[0] + b[0]) / 2, u[1] - (a[1] + b[1]) / 2); if (d < bd) { bd = d; best = i; } }
                  const next = [...pts]; next.splice(best + 1, 0, u);
                  write(fx.id, "path", fmtPath(next), false);
                  e.stopPropagation();
                  return;
                }
                startDrag(e, fx.id, "path", pts);
              }} />
              {sp.length <= 40 && sp.map((p, i) => (
                <rect key={i} x={p[0] - 4} y={p[1] - 4} width={8} height={8} className="mask-handle" onPointerDown={(e) => {
                  if (e.altKey && pts.length > 3) { e.stopPropagation(); write(fx.id, "path", fmtPath(pts.filter((_, j) => j !== i)), false); return; }
                  startDrag(e, fx.id, "point", pts, i);
                }} />
              ))}
            </g>
          );
        }
        const c = val<Pt>(fx, "center", [0.5, 0.5]), size = val<Pt>(fx, "size", [0.5, 0.5]);
        const rot = (val(fx, "rotation", 0) * Math.PI) / 180;
        const hw = (size[0] * box[0]) / 2, hh = (size[1] * box[1]) / 2;
        const at = (x: number, y: number): Pt => m.toScreen([c[0] + (x * Math.cos(rot) - y * Math.sin(rot)) / box[0], c[1] + (x * Math.sin(rot) + y * Math.cos(rot)) / box[1]]);
        const outline: Pt[] = shape === "rectangle"
          ? [at(-hw, -hh), at(hw, -hh), at(hw, hh), at(-hw, hh)]
          : Array.from({ length: 48 }, (_, i) => at(hw * Math.cos((i / 48) * Math.PI * 2), hh * Math.sin((i / 48) * Math.PI * 2)));
        const corners: Pt[] = [at(-hw, -hh), at(hw, -hh), at(hw, hh), at(-hw, hh)];
        const cs = m.toScreen(c);
        return (
          <g key={fx.id}>
            <polygon points={outline.map((p) => p.join(",")).join(" ")} className="mask-line" onPointerDown={(e) => startDrag(e, fx.id, "center", c)} />
            <circle cx={cs[0]} cy={cs[1]} r={5} className="mask-handle" onPointerDown={(e) => startDrag(e, fx.id, "center", c)} />
            {corners.map((p, i) => <rect key={i} x={p[0] - 4} y={p[1] - 4} width={8} height={8} className="mask-handle" onPointerDown={(e) => startDrag(e, fx.id, "corner", { c, rot })} />)}
          </g>
        );
      })}
    </svg>
  );
}

/** Mask presets added from the Inspector. */
export function maskPreset(kind: "ellipse" | "rectangle" | "path" | "nvg-dual" | "nvg-quad", aspect: number): Record<string, Animatable> {
  const z = <T,>(v: T) => ({ value: v }) as Animatable;
  const base = { center: z([0.5, 0.5]), size: z([0.5, 0.5]), rotation: z(0), roundness: z(0), smooth: z(true), feather: z(20), expansion: z(0), opacity: z(100), invert: z(false) };
  if (kind === "ellipse" || kind === "rectangle") return { ...base, shape: z(kind), path: z("0.3,0.3;0.7,0.3;0.7,0.7;0.3,0.7") };
  if (kind === "path") return { ...base, shape: z("path"), path: z("0.3,0.3;0.7,0.3;0.7,0.7;0.3,0.7") };
  // Night-vision binocular outline: union of overlapping circles (2 or 4 tubes), round in screen space.
  const tubes = kind === "nvg-dual" ? [0.36, 0.64] : [0.17, 0.39, 0.61, 0.83];
  const r = kind === "nvg-dual" ? 0.5 : 0.42; // radius as a fraction of frame height
  const rx = r / aspect, ry = r;
  const inside = (x: number, y: number, skip: number) => tubes.some((cx, j) => j !== skip && ((x - cx) / rx) ** 2 + ((y - 0.5) / ry) ** 2 < 0.999);
  // Boundary points of every circle that lie outside the others, ordered around the centre.
  const pts: Pt[] = [];
  tubes.forEach((cx, j) => {
    for (let i = 0; i < 360; i++) {
      const a = (i / 360) * Math.PI * 2, x = cx + rx * Math.cos(a), y = 0.5 + ry * Math.sin(a);
      if (!inside(x, y, j)) pts.push([x, y]);
    }
  });
  const ang = (p: Pt) => Math.atan2(p[1] - 0.5, (p[0] - 0.5) * aspect);
  pts.sort((p, q) => ang(p) - ang(q));
  // Keep at most 200 points (the engine allows 256 for unsmoothed paths), evenly spaced.
  const step = Math.max(1, Math.ceil(pts.length / 200));
  const out = pts.filter((_, i) => i % step === 0);
  return { ...base, shape: z("path"), smooth: z(false), feather: z(30), path: z(fmtPath(out)) };
}
