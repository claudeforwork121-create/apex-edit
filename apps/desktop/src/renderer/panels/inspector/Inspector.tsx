import { useMemo, useState, useEffect } from "react";
import type { Clip, Project, ClipTransform, EffectInstance, Animatable, BlendMode, Flicks, EffectDescriptor } from "@apex/contract";
import { flicksToSeconds, secondsToFlicks, formatTimecode, constant, clipSourceTime } from "@apex/contract";
import { useEditor, activeSequence } from "../../state/store";
import { engine } from "../../engine";
import { findClip, setClipSpeed, expandLinked } from "../../model/edit";
import { maskPreset } from "../MaskOverlay";
import { LOOKS } from "../../model/looks";
import { applyMotion, MOTION_PRESETS, type MotionPreset } from "../../model/motion-presets";
import { newId } from "../../model/factory";
import { Icon } from "../../ui/icons";
import { showContextMenu } from "../../ui/common";
import { Section, NumberProp, VecProp, ColorProp, Row, DescriptorProp, type PropContext, type Locator } from "./props";
import { SceneObjectInspector } from "./SceneInspector";
import { TrackingSection } from "./TrackingSection";

const BLEND_MODES: BlendMode[] = ["normal", "add", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion"];

/** Locate a clip in a project (draft or snapshot) by id. */
const clipIn = (p: Project, id: string): Clip | undefined => {
  const q = p.sequences.find((x) => x.id === p.activeSequenceId);
  return q ? findClip(q, id)?.clip : undefined;
};

function TransformSection({ clipId, tf, ctx }: { clipId: string; tf: ClipTransform; ctx: PropContext }) {
  const L = <T,>(f: (t: ClipTransform) => T) => (p: Project) => { const c = clipIn(p, clipId); return c && "transform" in c && c.transform ? f(c.transform) : undefined; };
  const reset = () => useEditor.getState().apply("Reset transform", (d) => {
    const c = clipIn(d, clipId);
    if (c && "transform" in c && c.transform) {
      c.transform.position = constant<[number, number]>([0, 0]); c.transform.scale = constant<[number, number]>([1, 1]);
      c.transform.rotation = constant(0); c.transform.anchor = constant<[number, number]>([0, 0]); c.transform.opacity = constant(1);
      for (const k of ["left", "right", "top", "bottom"] as const) c.transform.crop[k] = constant(0);
    }
  });
  return (
    <Section title="Transform" right={<button className="icon-btn small" title="Reset" onClick={reset}><Icon name="undo" /></button>}>
      <Row label="Animate">
        {(["in", "out"] as const).map((edge) => (
          <select key={edge} className="input" style={{ flex: 1 }} value="" title={`Add an ${edge} animation (keyframes you can edit)`} onChange={(e) => {
            const id = e.target.value as MotionPreset; if (!id) return;
            const st = useEditor.getState(); const seq = activeSequence(st);
            const label = MOTION_PRESETS.find((m) => m.id === id)!.label;
            st.apply(`Animate ${edge}: ${label}`, (d) => { const c = clipIn(d, clipId); if (c) applyMotion(c, id, edge, seq.settings.width, seq.settings.height); });
          }}>
            <option value="">{edge === "in" ? "In…" : "Out…"}</option>
            {MOTION_PRESETS.filter((m) => m.edges.includes(edge)).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        ))}
      </Row>
      <VecProp label="Position" a={tf.position} locate={L((t) => t.position) as Locator<[number, number]>} ctx={ctx} step={1} decimals={0} unit="px" />
      <VecProp label="Scale" a={tf.scale} locate={L((t) => t.scale) as Locator<[number, number]>} ctx={ctx} step={0.5} decimals={1} scale={100} unit="%" linkable />
      <NumberProp label="Rotation" a={tf.rotation} locate={L((t) => t.rotation) as Locator<number>} ctx={ctx} step={0.5} decimals={1} unit="°" />
      <VecProp label="Anchor" a={tf.anchor} locate={L((t) => t.anchor) as Locator<[number, number]>} ctx={ctx} step={1} decimals={0} unit="px" />
      <NumberProp label="Opacity" a={tf.opacity} locate={L((t) => t.opacity) as Locator<number>} ctx={ctx} step={0.5} min={0} max={100} decimals={0} scale={100} unit="%" slider={[0, 100]} />
      <Row label="Blend mode">
        <select className="input" style={{ flex: 1 }} value={tf.blendMode} onChange={(e) => useEditor.getState().apply("Blend mode", (d) => { const c = clipIn(d, clipId); if (c && "transform" in c && c.transform) c.transform.blendMode = e.target.value as BlendMode; })}>
          {BLEND_MODES.map((m) => <option key={m} value={m}>{m.replace("-", " ")}</option>)}
        </select>
      </Row>
      {(["left", "right", "top", "bottom"] as const).map((k) => (
        <NumberProp key={k} label={`Crop ${k}`} a={tf.crop[k]} locate={L((t) => t.crop[k]) as Locator<number>} ctx={ctx} step={0.2} min={0} max={100} decimals={1} scale={100} unit="%" />
      ))}
    </Section>
  );
}

/** Hide mask parameters that don't apply to the chosen shape. */
function paramVisible(fx: EffectInstance, key: string): boolean {
  if (fx.type !== "utility.mask") return true;
  const shape = String(fx.params.shape?.value ?? "ellipse");
  if (shape === "path") return !["center", "size", "rotation", "roundness"].includes(key);
  if (key === "path" || key === "smooth") return false;
  if (key === "roundness") return shape === "rectangle";
  return true;
}

function EffectsSection({ clip, ctx, kind }: { clip: Clip; ctx: PropContext; kind: "video" | "audio" }) {
  const registry = useMemo(() => engine.listEffects(), []);
  const byType = useMemo(() => new Map(registry.map((e) => [e.type, e])), [registry]);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const available = registry.filter((e) => e.appliesTo.includes(kind) && (e.label + e.category).toLowerCase().includes(query.toLowerCase()));
  const groups = new Map<string, EffectDescriptor[]>();
  for (const e of available) groups.set(e.category, [...(groups.get(e.category) ?? []), e]);

  const add = (desc: EffectDescriptor) => {
    const fx: EffectInstance = { id: newId(), type: desc.type, enabled: true, params: Object.fromEntries(desc.params.map((p) => [p.key, { value: p.default }])) };
    useEditor.getState().apply(`Add ${desc.label}`, (d) => { clipIn(d, clip.id)?.effects.push(fx); });
    setAdding(false); setQuery("");
  };
  const mutate = (label: string, fn: (effects: EffectInstance[]) => void) =>
    useEditor.getState().apply(label, (d) => { const c = clipIn(d, clip.id); if (c) fn(c.effects); });

  return (
    <Section title={`Effects${clip.effects.length ? ` (${clip.effects.length})` : ""}`}
      right={<span style={{ display: "flex", gap: 4 }}>
        {kind === "video" && byType.has("utility.mask") && (
          <select className="input small" value="" title="Add a mask" onChange={(e) => {
            const v = e.target.value as "ellipse" | "rectangle" | "path" | "nvg-dual" | "nvg-quad"; if (!v) return;
            const seq = useEditor.getState().project.sequences.find((s) => s.id === useEditor.getState().project.activeSequenceId)!;
            const fx: EffectInstance = { id: newId(), type: "utility.mask", enabled: true, params: maskPreset(v, seq.settings.width / seq.settings.height) };
            const label = { ellipse: "Ellipse mask", rectangle: "Rectangle mask", path: "Pen mask", "nvg-dual": "Night-vision binocular mask", "nvg-quad": "Quad-tube night-vision mask" }[v];
            useEditor.getState().apply(`Add ${label}`, (d) => { clipIn(d, clip.id)?.effects.push(fx); });
          }}>
            <option value="">+ Mask</option>
            <option value="ellipse">Ellipse</option>
            <option value="rectangle">Rectangle</option>
            <option value="path">Pen path</option>
            <option value="nvg-dual">Night vision (binocular)</option>
            <option value="nvg-quad">Night vision (quad tube)</option>
          </select>
        )}
        {kind === "video" && (
          <select className="input small" value="" title="Add a look (a stack of effects you can edit)" onChange={(e) => {
            const look = LOOKS.find((l) => l.id === e.target.value); if (!look) return;
            const st = useEditor.getState();
            const seq = st.project.sequences.find((q) => q.id === st.project.activeSequenceId)!;
            const add = look.build(seq.settings.width / seq.settings.height).filter((f) => byType.has(f.type));
            st.apply(`Look: ${look.label}`, (d) => { clipIn(d, clip.id)?.effects.push(...add); });
          }}>
            <option value="">+ Look</option>
            {LOOKS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
        )}
        <button className="icon-btn small" title="Add effect" onClick={() => setAdding(!adding)}><Icon name="plus" /></button>
      </span>}>
      {adding && (
        <div style={{ border: "1px solid var(--line)", borderRadius: 6, padding: 6, marginBottom: 6, maxHeight: 260, overflow: "auto" }}>
          <input className="input" autoFocus placeholder="Search effects" value={query} onChange={(e) => setQuery(e.target.value)} style={{ width: "100%", marginBottom: 6 }}
            onKeyDown={(e) => { if (e.key === "Enter" && available[0]) add(available[0]); if (e.key === "Escape") setAdding(false); }} />
          {[...groups.entries()].map(([cat, list]) => (
            <div key={cat}>
              <div className="muted" style={{ fontSize: 10, letterSpacing: 0, margin: "6px 0 2px" }}>{cat}</div>
              {list.map((e) => <div key={e.type} className="ctx-item" onClick={() => add(e)} title={e.description}>{e.label}</div>)}
            </div>
          ))}
          {!available.length && <div className="muted">No matching effects.</div>}
        </div>
      )}
      {clip.effects.length === 0 && !adding && <div className="muted" style={{ padding: "4px 0" }}>No effects. Click + to add one.</div>}
      {clip.effects.map((fx, i) => {
        const desc = byType.get(fx.type);
        return (
          <div key={fx.id} style={{ border: "1px solid var(--line-soft)", borderRadius: 6, margin: "6px 0", padding: "2px 6px 6px", opacity: fx.enabled ? 1 : 0.55 }}
            onContextMenu={(e) => showContextMenu(e, [
              { label: "Move Up", disabled: i === 0, onClick: () => mutate("Reorder effect", (l) => { const [x] = l.splice(i, 1); l.splice(i - 1, 0, x!); }) },
              { label: "Move Down", disabled: i === clip.effects.length - 1, onClick: () => mutate("Reorder effect", (l) => { const [x] = l.splice(i, 1); l.splice(i + 1, 0, x!); }) },
              { label: "Duplicate", onClick: () => mutate("Duplicate effect", (l) => { l.splice(i + 1, 0, { ...structuredClone(fx), id: newId() }); }) },
              { label: "Reset Parameters", disabled: !desc, onClick: () => mutate("Reset effect", (l) => { const x = l[i]; if (x && desc) x.params = Object.fromEntries(desc.params.map((p) => [p.key, { value: p.default }])); }) },
              { separator: true },
              { label: "Remove", onClick: () => mutate("Remove effect", (l) => { l.splice(i, 1); }) },
            ])}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, height: 28 }}>
              <input type="checkbox" checked={fx.enabled} title="Enable" onChange={() => mutate("Toggle effect", (l) => { const x = l[i]; if (x) x.enabled = !x.enabled; })} />
              <strong style={{ flex: 1 }}>{desc?.label ?? fx.type}</strong>
              <button className="icon-btn small" title="Move up" disabled={i === 0} onClick={() => mutate("Reorder effect", (l) => { const [x] = l.splice(i, 1); l.splice(i - 1, 0, x!); })}>▲</button>
              <button className="icon-btn small" title="Remove" onClick={() => mutate("Remove effect", (l) => { l.splice(i, 1); })}><Icon name="trash" /></button>
            </div>
            {!desc && <div className="muted">This effect isn't available in the current engine.</div>}
            {fx.type === "utility.mask" && <div className="muted" style={{ fontSize: 11, margin: "2px 0 4px" }}>Drag the handles on the monitor. Pen paths: Shift-click an edge to add a point, Alt-click a point to remove it.</div>}
            {desc?.params.filter((pd) => paramVisible(fx, pd.key)).map((pd) => {
              const a = fx.params[pd.key] ?? { value: pd.default };
              const loc: Locator = (p) => {
                const c = clipIn(p, clip.id); const e = c?.effects.find((x) => x.id === fx.id);
                if (!e) return undefined;
                if (!e.params[pd.key]) e.params[pd.key] = { value: pd.default };
                return e.params[pd.key];
              };
              return <DescriptorProp key={pd.key} desc={pd} a={a as Animatable} locate={loc} ctx={ctx} />;
            })}
          </div>
        );
      })}
    </Section>
  );
}

const RAMP_PRESETS: { id: string; label: string; keys: [number, number][] }[] = [
  { id: "slowmo-mid", label: "Slow-mo in the middle", keys: [[0, 1], [0.3, 1], [0.4, 0.25], [0.6, 0.25], [0.7, 1], [1, 1]] },
  { id: "speed-up", label: "Speed up", keys: [[0, 1], [0.5, 1], [1, 4]] },
  { id: "slow-stop", label: "Slow to a stop", keys: [[0, 1], [0.6, 1], [1, 0.15]] },
  { id: "burst", label: "Burst (slow-fast-slow)", keys: [[0, 0.3], [0.35, 0.3], [0.5, 3], [0.65, 0.3], [1, 0.3]] },
  { id: "hit", label: "Impact freeze", keys: [[0, 1.5], [0.45, 1.5], [0.5, 0.05], [0.6, 0.05], [0.7, 1.5], [1, 1.5]] },
];

function SpeedRampSection({ clip, ctx }: { clip: Clip & { type: "media" }; ctx: PropContext }) {
  const asset = useEditor((s) => s.project.media.find((m) => m.id === clip.mediaId));
  // Presets and removal also apply to linked clips (e.g. the clip's own audio).
  const apply = (label: string, fn: (c: Clip & { type: "media" }) => void) => useEditor.getState().apply(label, (d) => {
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    for (const id of expandLinked(q, [clip.id])) { const c = clipIn(d, id); if (c?.type === "media") fn(c); }
  });
  const setPreset = (id: string) => {
    const p = RAMP_PRESETS.find((x) => x.id === id); if (!p) return;
    apply(`Speed ramp: ${p.label}`, (c) => {
      const base = Math.abs(c.speed) || 1;
      c.speedRamp = { value: base, keyframes: p.keys.map(([f, v]) => ({ id: Math.random().toString(36).slice(2, 14), t: Math.round(f * c.duration), v: v * base, interp: "bezier" as const })) };
    });
  };
  const end = clip.speedRamp ? clipSourceTime(clip, clip.start + clip.duration) : 0;
  const over = asset && asset.duration > 0 && clip.speedRamp && end > asset.duration;
  return (
    <Section title="Speed ramp" defaultOpen={!!clip.speedRamp}
      right={clip.speedRamp ? <button className="icon-btn small" title="Remove ramp" onClick={() => apply("Remove speed ramp", (c) => { delete c.speedRamp; })}><Icon name="trash" /></button> : undefined}>
      <Row label="Preset">
        <select className="input" style={{ flex: 1 }} value="" onChange={(e) => setPreset(e.target.value)}>
          <option value="">{clip.speedRamp ? "Replace with preset…" : "Add a ramp…"}</option>
          {RAMP_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </Row>
      {clip.speedRamp ? (
        <>
          <NumberProp label="Speed" a={clip.speedRamp} locate={(p) => { const c = clipIn(p, clip.id); return c?.type === "media" ? c.speedRamp : undefined; }} ctx={ctx} step={1} min={1} max={2000} decimals={0} scale={100} unit="%" slider={[5, 400]} />
          <div className="muted" style={{ marginTop: 4 }}>Move the playhead and change Speed to add ramp points. Edits here apply to this clip only; pick a preset to update linked audio too.{over ? " This ramp runs past the end of the footage; the last frame holds from there." : ""}</div>
        </>
      ) : <div className="muted">Speed changes over time (slow-mo, speed-ups). The clip keeps its length on the timeline. Linked audio gets the same ramp.</div>}
    </Section>
  );
}

function SpeedRow({ clip }: { clip: Clip & { type: "media" } }) {
  const asset = useEditor((s) => s.project.media.find((m) => m.id === clip.mediaId));
  const apply = (speed: number) => useEditor.getState().apply("Change speed", (d) => {
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    setClipSpeed(q, clip.id, speed, asset, true);
  });
  return (
    <>
      <Row label="Speed">
        <select className="input" value={[0.25, 0.5, 1, 1.5, 2, 4].includes(clip.speed) ? String(clip.speed) : "custom"} onChange={(e) => { if (e.target.value !== "custom") apply(Number(e.target.value)); }}>
          <option value="0.25">25%</option><option value="0.5">50%</option><option value="1">100%</option><option value="1.5">150%</option><option value="2">200%</option><option value="4">400%</option>
          <option value="custom">Custom…</option>
        </select>
        <button className="btn" onClick={() => useEditor.getState().openDialog("speed")}>More…</button>
      </Row>
      <Row label="Frame blending">
        <select className="input" value={clip.timeInterpolation} onChange={(e) => useEditor.getState().apply("Time interpolation", (d) => { const c = clipIn(d, clip.id); if (c?.type === "media") c.timeInterpolation = e.target.value as typeof clip.timeInterpolation; })}>
          <option value="nearest">Frame sampling</option><option value="blend">Frame blending</option><option value="optical-flow">Optical flow</option>
        </select>
      </Row>
    </>
  );
}

function TransitionInspector({ clipId }: { clipId: string }) {
  const clip = useEditor((s) => clipIn(s.project, clipId));
  const reg = useMemo(() => engine.listTransitions(), []);
  const tr = clip?.transitionIn;
  if (!clip || !tr) return null;
  const desc = reg.find((r) => r.type === tr.type);
  const mutate = (label: string, fn: (t: NonNullable<Clip["transitionIn"]>) => void) => useEditor.getState().apply(label, (d) => { const c = clipIn(d, clipId); if (c?.transitionIn) fn(c.transitionIn); });
  return (
    <Section title="Transition">
      <Row label="Type">
        <select className="input" style={{ flex: 1 }} value={tr.type} onChange={(e) => mutate("Change transition", (t) => { t.type = e.target.value; t.params = {}; })}>
          {reg.map((r) => <option key={r.type} value={r.type}>{r.category} · {r.label}</option>)}
        </select>
      </Row>
      <Row label="Duration">
        <input className="input" type="number" step={0.05} min={0.04} style={{ width: 80 }} value={flicksToSeconds(tr.duration).toFixed(2)}
          onChange={(e) => { const v = Number(e.target.value); if (v > 0) mutate("Transition duration", (t) => { t.duration = Math.min(secondsToFlicks(v), clip.duration); }); }} /> s
      </Row>
      <Row label="Alignment">
        <select className="input" value={tr.alignment} onChange={(e) => mutate("Transition alignment", (t) => { t.alignment = e.target.value as typeof tr.alignment; })}>
          <option value="center">Center on cut</option><option value="start">Start at cut</option><option value="end">End at cut</option>
        </select>
      </Row>
      {desc?.params.map((p) => (
        <Row key={p.key} label={p.label}>
          <input className="input" type="number" value={Number(tr.params[p.key] ?? p.default)} min={p.min} max={p.max} step={p.step ?? 1}
            onChange={(e) => mutate(`Change ${p.label}`, (t) => { t.params[p.key] = Number(e.target.value); })} />
        </Row>
      ))}
      <button className="btn danger" style={{ marginTop: 6 }} onClick={() => useEditor.getState().apply("Remove transition", (d) => { const c = clipIn(d, clipId); if (c) delete c.transitionIn; })}>Remove transition</button>
    </Section>
  );
}

function ClipInspector({ clipId }: { clipId: string }) {
  const clip = useEditor((s) => clipIn(s.project, clipId));
  const seq = useEditor(activeSequence);
  const playhead = useEditor((s) => s.playhead);
  const kind = useMemo(() => findClip(seq, clipId)?.kind ?? "video", [seq, clipId]);
  const [fonts, setFonts] = useState<string[]>([]);
  useEffect(() => { void engine.listFonts().then(setFonts).catch(() => setFonts([])); }, []);
  if (!clip) return null;
  const local: Flicks = Math.max(0, Math.min(playhead - clip.start, clip.duration));
  const ctx: PropContext = { local, ownerStart: clip.start, ownerDuration: clip.duration };
  const outside = playhead < clip.start || playhead >= clip.start + clip.duration;
  const L = <T,>(f: (c: Clip) => T) => (p: Project) => { const c = clipIn(p, clipId); return c ? f(c) : undefined; };

  return (
    <>
      <Section title="Clip">
        <Row label="Name">
          <input className="input" style={{ flex: 1 }} defaultValue={clip.name} key={clip.id + clip.name}
            onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== clip.name) useEditor.getState().apply("Rename clip", (d) => { const c = clipIn(d, clipId); if (c) c.name = v; }); }}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
        </Row>
        <Row label="Start"><span className="timecode">{formatTimecode(clip.start, seq.settings.fps)}</span></Row>
        <Row label="Duration"><span className="timecode">{formatTimecode(clip.duration, seq.settings.fps)}</span></Row>
        {(clip.type === "media" || clip.type === "sequence") && <Row label="Source in"><span className="timecode">{formatTimecode(clip.sourceIn, seq.settings.fps)}</span></Row>}
        {clip.type === "media" && !clip.speedRamp && <SpeedRow clip={clip} />}
        {outside && <div className="muted" style={{ marginTop: 4 }}>Move the playhead over this clip to set keyframes.</div>}
      </Section>

      {clip.type === "text" && (
        <Section title="Text">
          <textarea className="input" rows={3} style={{ width: "100%" }} defaultValue={clip.text} key={clip.id}
            onChange={(e) => { const v = e.target.value; useEditor.getState().apply("Edit text", (d) => { const c = clipIn(d, clipId); if (c?.type === "text") { c.text = v; c.name = v.split("\n")[0] || "Text"; } }, `text-${clipId}`); }}
            onKeyDown={(e) => e.stopPropagation()} />
          <Row label="Font">
            <select className="input" style={{ flex: 1 }} value={clip.font.family} onChange={(e) => useEditor.getState().apply("Font", (d) => { const c = clipIn(d, clipId); if (c?.type === "text") c.font.family = e.target.value; })}>
              {[...new Set([clip.font.family, ...fonts])].map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </Row>
          <Row label="Weight / style">
            <select className="input" value={clip.font.weight} onChange={(e) => useEditor.getState().apply("Font weight", (d) => { const c = clipIn(d, clipId); if (c?.type === "text") c.font.weight = Number(e.target.value); })}>
              {[100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => <option key={w} value={w}>{w}</option>)}
            </select>
            <label className="check"><input type="checkbox" checked={clip.font.italic} onChange={(e) => useEditor.getState().apply("Italic", (d) => { const c = clipIn(d, clipId); if (c?.type === "text") c.font.italic = e.target.checked; })} />Italic</label>
          </Row>
          <NumberProp label="Size" a={clip.font.size} locate={L((c) => c.type === "text" ? c.font.size : undefined) as Locator<number>} ctx={ctx} step={1} min={1} decimals={0} unit="px" />
          <ColorProp label="Fill" a={clip.fill} locate={L((c) => c.type === "text" ? c.fill : undefined) as Locator<[number, number, number, number]>} ctx={ctx} />
          <Row label="Align">
            {(["left", "center", "right"] as const).map((a) => <button key={a} className={`btn ${clip.align === a ? "primary" : ""}`} onClick={() => useEditor.getState().apply("Align", (d) => { const c = clipIn(d, clipId); if (c?.type === "text") c.align = a; })}>{a}</button>)}
          </Row>
          <Row label="Stroke">
            <input type="checkbox" checked={!!clip.stroke} onChange={(e) => useEditor.getState().apply("Stroke", (d) => { const c = clipIn(d, clipId); if (c?.type === "text") { if (e.target.checked) c.stroke = { color: constant<[number, number, number, number]>([0, 0, 0, 1]), width: constant(6) }; else delete c.stroke; } })} />
          </Row>
          {clip.stroke && <>
            <ColorProp label="Stroke color" a={clip.stroke.color} locate={L((c) => c.type === "text" ? c.stroke?.color : undefined) as Locator<[number, number, number, number]>} ctx={ctx} />
            <NumberProp label="Stroke width" a={clip.stroke.width} locate={L((c) => c.type === "text" ? c.stroke?.width : undefined) as Locator<number>} ctx={ctx} step={0.5} min={0} decimals={1} unit="px" />
          </>}
          <Row label="Typewriter">
            <input type="checkbox" checked={!!clip.reveal} title="Reveal the text letter by letter" onChange={(e) => useEditor.getState().apply("Typewriter", (d) => {
              const c = clipIn(d, clipId); if (c?.type !== "text") return;
              if (!e.target.checked) { delete c.reveal; return; }
              // Type out over ~25 characters per second, capped at the clip length.
              const end = Math.min(c.duration, Math.round((Math.max(1, c.text.length) / 25) * 705_600_000));
              c.reveal = { value: 0, keyframes: [{ id: newId(), t: 0, v: 0, interp: "linear" }, { id: newId(), t: end, v: 1, interp: "linear" }] };
            })} />
          </Row>
          {clip.reveal && <NumberProp label="Revealed" a={clip.reveal} locate={L((c) => c.type === "text" ? c.reveal : undefined) as Locator<number>} ctx={ctx} step={1} min={0} max={100} decimals={0} scale={100} unit="%" slider={[0, 100]} />}
          <Row label="Drop shadow">
            <input type="checkbox" checked={!!clip.shadow} onChange={(e) => useEditor.getState().apply("Shadow", (d) => { const c = clipIn(d, clipId); if (c?.type === "text") { if (e.target.checked) c.shadow = { color: [0, 0, 0, 0.6], blur: 12, offset: [4, 6] }; else delete c.shadow; } })} />
          </Row>
        </Section>
      )}

      {clip.type === "solid" && (
        <Section title="Solid">
          <ColorProp label="Color" a={clip.fill} locate={L((c) => c.type === "solid" ? c.fill : undefined) as Locator<[number, number, number, number]>} ctx={ctx} />
        </Section>
      )}

      {clip.type === "scene3d" && (
        <Section title="3D Scene">
          <Row label="Scene"><strong>{useEditor.getState().project.scenes.find((s) => s.id === clip.sceneId)?.name ?? "(missing)"}</strong></Row>
          <Row label="Camera">
            <select className="input" style={{ flex: 1 }} value={clip.cameraId ?? ""} onChange={(e) => useEditor.getState().apply("Shot camera", (d) => { const c = clipIn(d, clipId); if (c?.type === "scene3d") { if (e.target.value) c.cameraId = e.target.value; else delete c.cameraId; } })}>
              <option value="">Scene's active camera</option>
              {useEditor.getState().project.scenes.find((s) => s.id === clip.sceneId)?.objects.filter((o) => o.kind === "camera").map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </Row>
          <Row label="Scene time in"><span className="timecode">{formatTimecode(clip.sceneIn, seq.settings.fps)}</span></Row>
          <button className="btn primary" style={{ marginTop: 6 }} onClick={() => useEditor.getState().set({ editingSceneId: clip.sceneId, workspace: "scene" })}><Icon name="cube" /> Edit 3D scene</button>
        </Section>
      )}

      {clip.type === "sequence" && <NestedSection clip={clip} />}

      {clip.type === "media" && kind === "video" && <SpeedRampSection clip={clip} ctx={ctx} />}
      {"transform" in clip && clip.transform && kind === "video" && <TransformSection clipId={clip.id} tf={clip.transform} ctx={ctx} />}

      {(clip.type === "media" || clip.type === "sequence") && clip.audio && (
        <Section title="Audio">
          <NumberProp label="Volume" a={clip.audio.gainDb} locate={L((c) => c.type === "media" || c.type === "sequence" ? c.audio?.gainDb : undefined) as Locator<number>} ctx={ctx} step={0.1} min={-60} max={24} decimals={1} unit="dB" slider={[-60, 12]} />
          <NumberProp label="Pan" a={clip.audio.pan} locate={L((c) => c.type === "media" || c.type === "sequence" ? c.audio?.pan : undefined) as Locator<number>} ctx={ctx} step={1} min={-100} max={100} decimals={0} scale={100} slider={[-100, 100]} />
          <Row label="Mute"><input type="checkbox" checked={clip.audio.muted} onChange={(e) => useEditor.getState().apply("Mute clip", (d) => { const c = clipIn(d, clipId); if ((c?.type === "media" || c?.type === "sequence") && c.audio) c.audio.muted = e.target.checked; })} /></Row>
        </Section>
      )}

      <EffectsSection clip={clip} ctx={ctx} kind={kind} />
      {clip.type === "media" && kind === "video" && <TrackingSection clip={clip} />}
      {clip.transitionIn && <TransitionInspector clipId={clip.id} />}
    </>
  );
}

export function Inspector({ header }: { header?: React.ReactNode } = {}) {
  const selected = useEditor((s) => s.selectedClips);
  const workspace = useEditor((s) => s.workspace);
  const selectedObjects = useEditor((s) => s.selectedObjects);
  const seq = useEditor(activeSequence);
  // Show the first selected clip; prefer a video clip of a linked pair.
  const primary = useMemo(() => {
    const refs = selected.map((id) => findClip(seq, id)).filter((r): r is NonNullable<typeof r> => !!r);
    return (refs.find((r) => r.kind === "video") ?? refs[0])?.clip.id ?? null;
  }, [selected, seq]);

  return (
    <div className="panel">
      <div className="panel-head">{header ?? <span className="panel-title">Inspector</span>}<span className="spacer" />
        {workspace !== "scene" && selected.length > 1 && <span className="muted">{selected.length} selected</span>}
      </div>
      <div className="panel-body">
        {workspace === "scene"
          ? (selectedObjects.length ? <SceneObjectInspector objectId={selectedObjects[0]!} /> : <SceneObjectInspector objectId={null} />)
          : primary ? <ClipInspector key={primary} clipId={primary} /> : (
            <div className="empty-state">
              <strong>Nothing selected</strong><br />Select a clip on the timeline to edit its transform, effects, keyframes and audio.
            </div>
          )}
      </div>
    </div>
  );
}

/** A nested sequence or multicam clip: which sequence, open it, pick the camera angle. */
function NestedSection({ clip }: { clip: import("@apex/contract").SequenceClip }) {
  const nested = useEditor((s) => s.project.sequences.find((q) => q.id === clip.sequenceId));
  const setAngle = (a: number) => useEditor.getState().apply("Switch angle", (d) => {
    for (const q of d.sequences) for (const t of q.videoTracks) for (const c of t.clips) if (c.id === clip.id && c.type === "sequence") c.angle = a;
  });
  return (
    <Section title={nested?.multicam ? "Multicam" : "Nested sequence"}>
      <Row label="Sequence"><strong>{nested?.name ?? "(missing)"}</strong></Row>
      {nested?.multicam && clip.stream === "video" && <>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 4, margin: "6px 0" }}>
          {nested.videoTracks.map((t, i) => (
            <button key={t.id} className={`btn ${clip.angle === i ? "primary" : ""}`} title={`Show ${t.name || `Camera ${i + 1}`} for this clip`} onClick={() => setAngle(i)}>
              {i + 1} · {t.name || `Camera ${i + 1}`}
            </button>
          ))}
        </div>
        <div className="muted" style={{ fontSize: 11 }}>Press 1–9 in the timeline (also while playing) to cut to that camera at the playhead.</div>
      </>}
      <button className="btn" style={{ marginTop: 6 }} disabled={!nested} onClick={() => useEditor.getState().apply("Open sequence", (d) => { d.activeSequenceId = clip.sequenceId; })}>Open sequence</button>
    </Section>
  );
}

