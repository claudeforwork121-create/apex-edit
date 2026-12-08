/**
 * Dope sheet + graph editor for 3D scene animation (SFM-style).
 * Canvas-rendered so thousands of keys stay smooth.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Scene3D, SceneObject, Animatable, Keyframe, Flicks, Interpolation, Project } from "@apex/contract";
import { FLICKS_PER_SECOND, evaluate, frameDuration, snapToFrame, flicksToSeconds } from "@apex/contract";
import { useEditor, activeSequence } from "../../state/store";
import { useElementSize, showContextMenu } from "../../ui/common";
import { Icon } from "../../ui/icons";
import { pushKeyHandler } from "../../shortcuts";

type PathSeg = string | number;
interface Channel { id: string; objId: string; objName: string; path: PathSeg[]; label: string; anim: Animatable; components: number }

const COMP_COLORS = ["#ff5c6c", "#3ecf8e", "#4c8dff", "#e8e8e8"];

const DOF_WORDS: Record<string, string> = { tz: "offset", tx: "X", ty: "Y", rz: "angle", ry: "tilt", rx: "roll" };

/** Every Animatable inside an object, keyed by path. */
function collectChannels(o: SceneObject): Channel[] {
  const out: Channel[] = [];
  const visit = (v: unknown, path: PathSeg[]) => {
    if (!v || typeof v !== "object") return;
    const a = v as Partial<Animatable>;
    if ("value" in a && (typeof a.value === "number" || typeof a.value === "boolean" || Array.isArray(a.value))) {
      const comps = typeof a.value === "number" ? 1 : Array.isArray(a.value) ? a.value.length : 0;
      // Assembly mates read by their name ("Hinge"), not "assembly › mates › #2 › value".
      const mate = path[0] === "assembly" && path[1] === "mates" && typeof path[2] === "number" ? (o.kind === "model" ? o.assembly?.mates[path[2]] : undefined) : undefined;
      out.push({ id: `${o.id}:${path.join(".")}`, objId: o.id, objName: o.name, path, label: mate ? `mate › ${mate.name}${path[3] === "dofs" && typeof path[4] === "string" ? ` › ${DOF_WORDS[path[4]] ?? path[4]}` : ""}` : prettyPath(path), anim: a as Animatable, components: comps });
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) visit(x, [...path, Array.isArray(v) ? Number(k) : k]);
  };
  for (const key of ["transform", "visible", "focalLengthMm", "orthoHeight", "depthOfField", "color", "intensity", "range", "spotAngle", "spotPenumbra", "materials", "animation", "poses", "explode", "assembly"] as const) {
    const v = (o as unknown as Record<string, unknown>)[key];
    if (v !== undefined) visit(v, [key]);
  }
  return out;
}

const prettyPath = (p: PathSeg[]) => p.filter((s) => s !== "transform").map((s) => typeof s === "number" ? `#${s + 1}` : s.replace(/([A-Z])/g, " $1").toLowerCase()).join(" › ");

function resolve(p: Project, sceneId: string, objId: string, path: PathSeg[]): Animatable | undefined {
  let cur: unknown = p.scenes.find((s) => s.id === sceneId)?.objects.find((o) => o.id === objId);
  for (const seg of path) { if (!cur || typeof cur !== "object") return undefined; cur = (cur as Record<string | number, unknown>)[seg]; }
  return cur as Animatable | undefined;
}

const keyNum = (k: Keyframe, comp: number): number => {
  const v = k.v;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v)) return Number(v[comp] ?? 0);
  return 0;
};

export function AnimationEditor({ scene }: { scene: Scene3D }) {
  const [mode, setMode] = useState<"dope" | "graph">("dope");
  const [onlySelected, setOnlySelected] = useState(true);
  const [onlyAnimated, setOnlyAnimated] = useState(true);
  const selectedObjects = useEditor((s) => s.selectedObjects);
  const selectedKeys = useEditor((s) => s.selectedKeyframes);
  const sceneTime = useEditor((s) => s.sceneTime);
  const wheelAcc = useRef(0);
  const fps = useEditor((s) => activeSequence(s).settings.fps);
  const [focusChannel, setFocusChannel] = useState<string | null>(null);
  const [wrapRef, size] = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState({ t0: 0, pps: 120, v0: -1, v1: 1 }); // pps: px per second

  const channels = useMemo(() => {
    const objs = onlySelected && selectedObjects.length ? scene.objects.filter((o) => selectedObjects.includes(o.id)) : scene.objects;
    return objs.flatMap(collectChannels).filter((c) => !onlyAnimated || (c.anim.keyframes?.length ?? 0) > 0);
  }, [scene, selectedObjects, onlySelected, onlyAnimated]);

  const graphChannels = useMemo(() => {
    const list = focusChannel ? channels.filter((c) => c.id === focusChannel) : channels;
    return list.filter((c) => c.anim.keyframes?.length && c.components > 0);
  }, [channels, focusChannel]);

  const ROW_H = 22, RULER_H = 22;
  const tToX = (t: Flicks) => (t / FLICKS_PER_SECOND - view.t0) * view.pps;
  const xToT = (x: number) => Math.max(0, Math.round((x / view.pps + view.t0) * FLICKS_PER_SECOND));
  const vToY = (v: number) => RULER_H + (1 - (v - view.v0) / (view.v1 - view.v0 || 1)) * (size.height - RULER_H - 8);
  const yToV = (y: number) => view.v0 + (1 - (y - RULER_H) / (size.height - RULER_H - 8)) * (view.v1 - view.v0);

  const fitValues = () => {
    let lo = Infinity, hi = -Infinity;
    for (const c of graphChannels) for (const k of c.anim.keyframes!) for (let i = 0; i < c.components; i++) { const v = keyNum(k, i); lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (!Number.isFinite(lo)) { lo = -1; hi = 1; }
    if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12;
    setView((v) => ({ ...v, v0: lo - pad, v1: hi + pad }));
  };
  useEffect(() => { if (mode === "graph") fitValues(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [mode, focusChannel, graphChannels.length]);
  useEffect(() => { if (size.width) setView((v) => ({ ...v, pps: Math.max(20, (size.width - 20) / Math.max(1, flicksToSeconds(scene.duration))) })); }, [size.width, scene.duration]);

  /* ---------- drawing ---------- */
  useEffect(() => {
    const c = canvasRef.current; if (!c || !size.width) return;
    const dpr = devicePixelRatio || 1;
    c.width = size.width * dpr; c.height = size.height * dpr;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#000000"; g.fillRect(0, 0, size.width, size.height);

    // Out-of-range shade
    const endX = tToX(scene.duration);
    g.fillStyle = "rgba(0,0,0,0.35)"; g.fillRect(endX, 0, size.width - endX, size.height);

    // Ruler + grid
    g.fillStyle = "#111111"; g.fillRect(0, 0, size.width, RULER_H);
    const fpsN = fps.num / fps.den;
    const step = [1 / fpsN, 5 / fpsN, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find((s) => s * view.pps >= 60) ?? 60;
    g.font = "10px Inter, sans-serif"; g.fillStyle = "#8a8a8a"; g.strokeStyle = "#1f1f1f";
    for (let s = Math.floor(view.t0 / step) * step; s < view.t0 + size.width / view.pps; s += step) {
      const x = Math.round((s - view.t0) * view.pps) + 0.5;
      g.beginPath(); g.moveTo(x, RULER_H); g.lineTo(x, size.height); g.stroke();
      g.fillText(step < 1 ? `${Math.round(s * fpsN)}f` : `${s.toFixed(step < 1 ? 2 : 0)}s`, x + 3, 14);
    }

    const selSet = new Set(selectedKeys);
    if (mode === "dope") {
      channels.forEach((ch, i) => {
        const y = RULER_H + i * ROW_H;
        if (i % 2) { g.fillStyle = "rgba(255,255,255,0.02)"; g.fillRect(0, y, size.width, ROW_H); }
        const keys = ch.anim.keyframes ?? [];
        // Connect keys whose value doesn't change (hold bars).
        for (let k = 0; k < keys.length - 1; k++) {
          if (JSON.stringify(keys[k]!.v) === JSON.stringify(keys[k + 1]!.v)) {
            g.fillStyle = "rgba(245,197,66,0.25)"; g.fillRect(tToX(keys[k]!.t), y + ROW_H / 2 - 2, tToX(keys[k + 1]!.t) - tToX(keys[k]!.t), 4);
          }
        }
        for (const k of keys) {
          const x = tToX(k.t), cy = y + ROW_H / 2;
          g.save(); g.translate(x, cy); g.rotate(Math.PI / 4);
          g.fillStyle = selSet.has(k.id) ? "#ffffff" : k.interp === "hold" ? "#ff8a3d" : k.interp === "linear" ? "#41d1e0" : "#f5c542";
          g.fillRect(-4, -4, 8, 8); g.strokeStyle = "#000"; g.strokeRect(-4, -4, 8, 8); g.restore();
        }
      });
    } else {
      // zero line
      g.strokeStyle = "#2e2e2e"; g.beginPath(); g.moveTo(0, vToY(0)); g.lineTo(size.width, vToY(0)); g.stroke();
      g.fillStyle = "#5e5e5e"; g.fillText(view.v1.toFixed(2), 4, RULER_H + 12); g.fillText(view.v0.toFixed(2), 4, size.height - 12);
      for (const ch of graphChannels) {
        for (let comp = 0; comp < ch.components; comp++) {
          g.strokeStyle = ch.components > 1 ? COMP_COLORS[comp]! : "#f5c542"; g.lineWidth = 1.5;
          g.beginPath();
          for (let x = 0; x <= size.width; x += 2) {
            const v = evaluate(ch.anim, xToT(x));
            const n = typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : Array.isArray(v) ? Number(v[comp]) : 0;
            if (x === 0) g.moveTo(x, vToY(n)); else g.lineTo(x, vToY(n));
          }
          g.stroke(); g.lineWidth = 1;
          const keys = ch.anim.keyframes!;
          keys.forEach((k, ki) => {
            const x = tToX(k.t), y = vToY(keyNum(k, comp));
            const sel = selSet.has(k.id);
            if (sel && k.interp === "bezier") {
              // Draw tangent handles for selected bezier keys.
              const next = keys[ki + 1], prev = keys[ki - 1];
              g.strokeStyle = "#aaa"; g.fillStyle = "#fff";
              if (next && k.outHandle) { const hx = x + (tToX(next.t) - x) * k.outHandle[0]; const hy = vToY(keyNum(k, comp) + k.outHandle[1]); g.beginPath(); g.moveTo(x, y); g.lineTo(hx, hy); g.stroke(); g.beginPath(); g.arc(hx, hy, 3, 0, Math.PI * 2); g.fill(); }
              if (prev && k.inHandle) { const hx = x - (x - tToX(prev.t)) * k.inHandle[0]; const hy = vToY(keyNum(k, comp) + k.inHandle[1]); g.beginPath(); g.moveTo(x, y); g.lineTo(hx, hy); g.stroke(); g.beginPath(); g.arc(hx, hy, 3, 0, Math.PI * 2); g.fill(); }
            }
            g.fillStyle = sel ? "#fff" : "#000000"; g.strokeStyle = sel ? "#fff" : (ch.components > 1 ? COMP_COLORS[comp]! : "#f5c542");
            g.beginPath(); g.rect(x - 3.5, y - 3.5, 7, 7); g.fill(); g.stroke();
          });
        }
      }
    }

    // Playhead
    const px = tToX(sceneTime);
    g.strokeStyle = "#ff4d5a"; g.beginPath(); g.moveTo(px + 0.5, 0); g.lineTo(px + 0.5, size.height); g.stroke();
    g.fillStyle = "#ff4d5a"; g.fillRect(px - 5, 0, 11, 8);
  });

  /* ---------- hit testing ---------- */
  type Hit = { ch: Channel; key: Keyframe; comp: number; handle?: "in" | "out" };
  const hitTest = (x: number, y: number): Hit | null => {
    if (mode === "dope") {
      const i = Math.floor((y - RULER_H) / ROW_H);
      const ch = channels[i]; if (!ch) return null;
      for (const k of ch.anim.keyframes ?? []) if (Math.abs(tToX(k.t) - x) <= 6) return { ch, key: k, comp: 0 };
      return null;
    }
    for (const ch of graphChannels) for (let comp = 0; comp < ch.components; comp++) {
      const keys = ch.anim.keyframes!;
      for (let ki = 0; ki < keys.length; ki++) {
        const k = keys[ki]!;
        const kx = tToX(k.t), ky = vToY(keyNum(k, comp));
        if (selectedKeys.includes(k.id) && k.interp === "bezier") {
          const next = keys[ki + 1], prev = keys[ki - 1];
          if (next && k.outHandle && Math.hypot(kx + (tToX(next.t) - kx) * k.outHandle[0] - x, vToY(keyNum(k, comp) + k.outHandle[1]) - y) < 6) return { ch, key: k, comp, handle: "out" };
          if (prev && k.inHandle && Math.hypot(kx - (kx - tToX(prev.t)) * k.inHandle[0] - x, vToY(keyNum(k, comp) + k.inHandle[1]) - y) < 6) return { ch, key: k, comp, handle: "in" };
        }
        if (Math.abs(kx - x) <= 6 && Math.abs(ky - y) <= 6) return { ch, key: k, comp };
      }
    }
    return null;
  };

  /** Apply an edit to every selected key (draft). */
  const forSelectedKeys = (d: Project, fn: (k: Keyframe, a: Animatable, ch: Channel) => void) => {
    const sel = new Set(useEditor.getState().selectedKeyframes);
    for (const ch of channels) {
      const a = resolve(d, scene.id, ch.objId, ch.path);
      for (const k of a?.keyframes ?? []) if (sel.has(k.id)) fn(k, a!, ch);
    }
  };

  const drag = useRef<null | { kind: "scrub" } | { kind: "keys"; x0: number; y0: number; moved: boolean; hit: Hit } | { kind: "pan"; x0: number; y0: number; view0: typeof view } | { kind: "box"; x0: number; y0: number; x1: number; y1: number }>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const frame = frameDuration(fps);

  const onDown = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (e.button === 1 || (e.button === 0 && e.altKey)) { drag.current = { kind: "pan", x0: e.clientX, y0: e.clientY, view0: view }; return; }
    if (y < RULER_H) { drag.current = { kind: "scrub" }; useEditor.getState().set({ sceneTime: Math.min(scene.duration, snapToFrame(xToT(x), fps)) }); return; }
    const hit = hitTest(x, y);
    const st = useEditor.getState();
    if (hit) {
      if (e.shiftKey || e.ctrlKey) st.set({ selectedKeyframes: st.selectedKeyframes.includes(hit.key.id) ? st.selectedKeyframes.filter((k) => k !== hit.key.id) : [...st.selectedKeyframes, hit.key.id] });
      else if (!st.selectedKeyframes.includes(hit.key.id)) st.set({ selectedKeyframes: [hit.key.id] });
      st.beginGesture();
      drag.current = { kind: "keys", x0: x, y0: y, moved: false, hit };
      return;
    }
    if (!e.shiftKey) st.set({ selectedKeyframes: [] });
    drag.current = { kind: "box", x0: x, y0: y, x1: x, y1: y };
  };

  const baseRef = useRef<Project | null>(null);
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    const r = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const st = useEditor.getState();
    if (d.kind === "scrub") { st.set({ sceneTime: Math.max(0, Math.min(scene.duration, snapToFrame(xToT(x), fps))) }); return; }
    if (d.kind === "pan") {
      const dt = (e.clientX - d.x0) / d.view0.pps;
      const dv = ((e.clientY - d.y0) / (size.height - RULER_H)) * (d.view0.v1 - d.view0.v0);
      setView({ ...d.view0, t0: Math.max(-1, d.view0.t0 - dt), v0: d.view0.v0 + dv, v1: d.view0.v1 + dv }); return;
    }
    if (d.kind === "box") {
      d.x1 = x; d.y1 = y;
      const bx = Math.min(d.x0, x), by = Math.min(d.y0, y), bw = Math.abs(x - d.x0), bh = Math.abs(y - d.y0);
      setBox({ x: bx, y: by, w: bw, h: bh });
      const hits: string[] = [];
      if (mode === "dope") channels.forEach((ch, i) => { const cy = RULER_H + i * ROW_H + ROW_H / 2; if (cy >= by && cy <= by + bh) for (const k of ch.anim.keyframes ?? []) { const kx = tToX(k.t); if (kx >= bx && kx <= bx + bw) hits.push(k.id); } });
      else for (const ch of graphChannels) for (let comp = 0; comp < ch.components; comp++) for (const k of ch.anim.keyframes!) { const kx = tToX(k.t), ky = vToY(keyNum(k, comp)); if (kx >= bx && kx <= bx + bw && ky >= by && ky <= by + bh) hits.push(k.id); }
      st.set({ selectedKeyframes: [...new Set(hits)] });
      return;
    }
    if (d.kind === "keys") {
      if (!d.moved && Math.abs(x - d.x0) < 3 && Math.abs(y - d.y0) < 3) return;
      if (!d.moved) { d.moved = true; baseRef.current = st.project; }
      const base = baseRef.current!;
      const dtRaw = Math.round(((x - d.x0) / view.pps) * FLICKS_PER_SECOND);
      const dt = e.shiftKey && mode === "graph" ? 0 : snapToFrame(dtRaw, fps);
      const dv = mode === "graph" && !e.ctrlKey ? yToV(y) - yToV(d.y0) : 0;
      useEditor.setState({ project: base });
      st.applyTransient((draft) => {
        if (d.hit.handle) {
          const a = resolve(draft, scene.id, d.hit.ch.objId, d.hit.ch.path); const k = a?.keyframes?.find((kk) => kk.id === d.hit.key.id); if (!k || !a) return;
          const ks = a.keyframes!; const i = ks.indexOf(k);
          const nb = d.hit.handle === "out" ? ks[i + 1] : ks[i - 1]; if (!nb) return;
          const seg = Math.abs(nb.t - k.t);
          const frac = Math.max(0.02, Math.min(1, Math.abs(xToT(x) - k.t) / seg));
          const val = yToV(y) - keyNum(k, d.hit.comp);
          if (d.hit.handle === "out") k.outHandle = [frac, val]; else k.inHandle = [frac, val];
          return;
        }
        forSelectedKeys(draft, (k, a, ch) => {
          k.t = Math.max(0, k.t + dt);
          if (dv && ch.components > 0) {
            if (typeof k.v === "number") k.v = k.v + dv;
            else if (Array.isArray(k.v)) { const arr = [...k.v] as number[]; if (ch.id === d.hit.ch.id || ch.components === 1) arr[d.hit.comp] = (arr[d.hit.comp] ?? 0) + dv; k.v = arr as typeof k.v; }
          }
          a.keyframes!.sort((p, q) => p.t - q.t);
        });
      });
    }
  };
  const onUp = () => {
    const d = drag.current; drag.current = null; setBox(null);
    if (d?.kind === "keys") { if (d.moved) useEditor.getState().commitGesture("Move keyframes"); else useEditor.getState().cancelGesture(); }
    baseRef.current = null;
  };

  const setInterp = (interp: Interpolation) => useEditor.getState().apply(`Interpolation: ${interp}`, (d) => forSelectedKeys(d, (k) => { k.interp = interp; }));
  const deleteKeys = () => useEditor.getState().apply("Delete keyframes", (d) => {
    const sel = new Set(useEditor.getState().selectedKeyframes);
    for (const ch of channels) {
      const a = resolve(d, scene.id, ch.objId, ch.path); if (!a?.keyframes) continue;
      const before = a.keyframes.length;
      const keep = a.keyframes.filter((k) => !sel.has(k.id));
      if (keep.length !== before) { if (!keep.length) { a.value = evaluate(a, useEditor.getState().sceneTime); delete a.keyframes; } else a.keyframes = keep; }
    }
  });
  const flatten = () => useEditor.getState().apply("Flatten tangents", (d) => forSelectedKeys(d, (k) => { k.interp = "bezier"; k.inHandle = [1 / 3, 0]; k.outHandle = [1 / 3, 0]; }));
  const autoTangents = () => useEditor.getState().apply("Auto tangents", (d) => forSelectedKeys(d, (k) => { k.interp = "bezier"; delete k.inHandle; delete k.outHandle; }));

  const clipboard = useRef<{ dt: Flicks; path: PathSeg[]; objId: string; v: Keyframe["v"]; interp: Interpolation }[]>([]);
  useEffect(() => pushKeyHandler((combo) => {
    const st = useEditor.getState();
    if (st.workspace !== "scene" || !st.selectedKeyframes.length) return false;
    if (combo === "delete" || combo === "backspace") { deleteKeys(); st.set({ selectedKeyframes: [] }); return true; }
    if (combo === "ctrl+c") {
      const sel = new Set(st.selectedKeyframes); let t0 = Infinity;
      const items: typeof clipboard.current = [];
      for (const ch of channels) for (const k of ch.anim.keyframes ?? []) if (sel.has(k.id)) { t0 = Math.min(t0, k.t); items.push({ dt: k.t, path: ch.path, objId: ch.objId, v: k.v, interp: k.interp }); }
      clipboard.current = items.map((i) => ({ ...i, dt: i.dt - t0 }));
      st.toast("info", `Copied ${items.length} keyframe${items.length > 1 ? "s" : ""}`);
      return true;
    }
    return false;
  }));
  useEffect(() => pushKeyHandler((combo) => {
    const st = useEditor.getState();
    if (st.workspace !== "scene" || combo !== "ctrl+v" || !clipboard.current.length) return false;
    st.apply("Paste keyframes", (d) => {
      for (const it of clipboard.current) {
        const a = resolve(d, scene.id, it.objId, it.path); if (!a) continue;
        const t = st.sceneTime + it.dt;
        a.keyframes = (a.keyframes ?? []).filter((k) => Math.abs(k.t - t) > frame / 2);
        a.keyframes.push({ id: Math.random().toString(36).slice(2, 14), t, v: it.v, interp: it.interp });
        a.keyframes.sort((p, q) => p.t - q.t);
      }
    });
    return true;
  }));

  return (
    <div className="panel anim-editor">
      <div className="panel-head">
        <div className="panel-tabs">
          <button className={`panel-tab ${mode === "dope" ? "active" : ""}`} onClick={() => setMode("dope")}><Icon name="dope" size={12} /> Dope sheet</button>
          <button className={`panel-tab ${mode === "graph" ? "active" : ""}`} onClick={() => setMode("graph")}><Icon name="graph" size={12} /> Graph editor</button>
        </div>
        <span className="spacer" />
        <label className="check"><input type="checkbox" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} />Selected objects</label>
        <label className="check"><input type="checkbox" checked={onlyAnimated} onChange={(e) => setOnlyAnimated(e.target.checked)} />Animated only</label>
        <span className="muted">{selectedKeys.length ? `${selectedKeys.length} key${selectedKeys.length > 1 ? "s" : ""}` : ""}</span>
        <button className="btn ghost" disabled={!selectedKeys.length} onClick={() => setInterp("linear")} title="Linear">Linear</button>
        <button className="btn ghost" disabled={!selectedKeys.length} onClick={autoTangents} title="Smooth bezier">Smooth</button>
        <button className="btn ghost" disabled={!selectedKeys.length} onClick={() => setInterp("hold")} title="Constant / stepped">Hold</button>
        {mode === "graph" && <button className="icon-btn" title="Fit curves" onClick={fitValues}><Icon name="fit" /></button>}
      </div>
      <div className="anim-body">
        <div className="anim-channels">
          <div style={{ height: RULER_H }} />
          {channels.length === 0 && <div className="empty-state" style={{ padding: 12 }}>No animated properties{onlySelected && selectedObjects.length ? " on the selection" : ""}.<br />Turn on <strong>Auto-key</strong> and move an object, or click a stopwatch in the Inspector.</div>}
          {channels.map((ch) => (
            <div key={ch.id} className={`anim-channel ${focusChannel === ch.id ? "selected" : ""}`} style={{ height: ROW_H }}
              onClick={() => setFocusChannel(focusChannel === ch.id ? null : ch.id)}
              title={`${ch.objName} › ${ch.label}`}>
              <span className="dot" style={{ background: ch.anim.keyframes?.length ? "#f5c542" : "var(--bg-4)" }} />
              <span className="muted">{ch.objName}</span><span>{ch.label}</span>
            </div>
          ))}
        </div>
        <div className="anim-canvas-wrap" ref={wrapRef}
          onWheel={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const x = e.clientX - r.left;
            // Scroll (wheel or two-finger swipe, up/down or sideways) steps the time a frame at a
            // time; Shift steps 10 frames. Ctrl/Cmd+scroll or pinch zooms; Alt+scroll zooms values.
            if (!e.ctrlKey && !e.metaKey && !e.altKey) {
              const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
              const px = e.deltaMode === 1 ? d * 40 : e.deltaMode === 2 ? d * 400 : d;
              const notch = Math.abs(px) >= 50 && Number.isInteger(px); // mouse wheel click
              wheelAcc.current += notch ? Math.sign(px) : px / 18;
              const steps = Math.trunc(wheelAcc.current); if (!steps) return;
              wheelAcc.current -= steps;
              const st = useEditor.getState(); const f = frameDuration(fps);
              const t = snapToFrame(st.sceneTime + steps * (e.shiftKey ? 10 : 1) * f, fps);
              st.set({ sceneTime: Math.max(0, Math.min(scene.duration, t)) });
              // Keep the playhead in view.
              const px2 = tToX(t); const w = r.width;
              if (px2 < 20 || px2 > w - 20) setView({ ...view, t0: t / FLICKS_PER_SECOND - (w * 0.5) / view.pps });
              return;
            }
            if (e.ctrlKey || e.metaKey || mode === "dope") {
              const tAt = x / view.pps + view.t0; const pps = Math.max(5, Math.min(5000, view.pps * Math.exp(-e.deltaY * 0.002)));
              setView({ ...view, pps, t0: tAt - x / pps });
            } else {
              const y = e.clientY - r.top; const vAt = yToV(y); const f = Math.exp(e.deltaY * 0.002);
              setView({ ...view, v0: vAt - (vAt - view.v0) * f, v1: vAt + (view.v1 - vAt) * f });
            }
          }}
          onContextMenu={(e) => showContextMenu(e, [
            { label: "Linear", disabled: !selectedKeys.length, onClick: () => setInterp("linear") },
            { label: "Smooth (auto bezier)", disabled: !selectedKeys.length, onClick: autoTangents },
            { label: "Flat (ease in/out)", disabled: !selectedKeys.length, onClick: flatten },
            { label: "Hold (stepped)", disabled: !selectedKeys.length, onClick: () => setInterp("hold") },
            { separator: true },
            { label: "Delete keys", shortcut: "Del", disabled: !selectedKeys.length, onClick: deleteKeys },
          ])}>
          <canvas ref={canvasRef} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} style={{ cursor: "default" }} />
          {box && <div className="marquee" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
        </div>
      </div>
    </div>
  );
}
