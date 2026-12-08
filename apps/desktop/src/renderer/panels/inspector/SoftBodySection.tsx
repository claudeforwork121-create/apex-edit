/**
 * Soft-body physics in the Inspector: solid or surface, the material settings, a throw, and the
 * property brush that paints stiffness, jiggle and memory onto the model.
 */
import type { FleshPhysics, MediaAsset, ModelObject, Scene3D, SoftBodyPhysics, SoftPaintChannel, SpringChain } from "@apex/contract";
import { usePosing } from "../../model/posing";
import { FLESH_DEFAULTS, SOFT_DEFAULTS } from "@apex/contract";
import { Row } from "./props";
import { SecondsInput, VecInput } from "./PhysicsSections";
import { CHANNEL_HELP, usePaintBrush, type BrushMode } from "../../model/soft-paint";

type Apply = (label: string, fn: (o: ModelObject) => void) => void;

function Slider({ label, value, onChange, title, min = 0, max = 1, step = 0.01 }: { label: string; value: number; onChange: (v: number) => void; title?: string; min?: number; max?: number; step?: number }) {
  return (
    <Row label={label}>
      <input type="range" min={min} max={max} step={step} value={value} title={title} style={{ flex: 1 }} onChange={(e) => onChange(Number(e.target.value))} />
      <input className="input" type="number" min={min} max={max} step={step} style={{ width: 56 }} value={Number(value.toFixed(2))} onChange={(e) => { const v = Number(e.target.value); if (!Number.isNaN(v)) onChange(Math.min(max, Math.max(min, v))); }} />
    </Row>
  );
}

export function SoftBodySection({ obj, scene, asset, sceneTime, apply }: { obj: ModelObject; scene: Scene3D; asset: MediaAsset | undefined; sceneTime: number; apply: Apply }) {
  const sb = obj.softBody; const brush = usePaintBrush();
  const rigged = (asset?.model?.bones?.length ?? 0) > 0;
  const set = (label: string, fn: (s: SoftBodyPhysics) => void) => apply(label, (o) => { if (o.softBody) fn(o.softBody); });
  const painting = brush.objectId === obj.id;
  void scene;
  return (
    <>
      <Row label="Soft body">
        <input type="checkbox" checked={!!sb?.enabled} disabled={rigged} title={rigged ? "Rigged characters use Soft flesh instead" : "Bends, squashes and wobbles: pizza, jelly, a ball, a cushion"}
          onChange={(e) => apply("Soft body", (o) => {
            if (!e.target.checked) { if (o.softBody) o.softBody.enabled = false; return; }
            delete o.rigidBody;
            o.softBody = o.softBody ? { ...o.softBody, enabled: true } : { enabled: true, start: 0, ...SOFT_DEFAULTS };
          })} />
        <span className="muted">{rigged ? "not for rigged characters" : "squishy, floppy, wobbly"}</span>
      </Row>
      {sb?.enabled && <>
        <Row label="Kind">
          <select className="input" value={sb.kind} onChange={(e) => set("Soft kind", (s) => { s.kind = e.target.value as SoftBodyPhysics["kind"]; })}>
            <option value="solid">Solid volume (ball, jelly, cushion)</option><option value="surface">Thin surface (pizza, cloth, paper)</option>
          </select>
        </Row>
        <Row label="Starts">
          <SecondsInput value={sb.start} onChange={(t) => set("Soft start", (s) => { s.start = t; })} />
          <span className="muted" style={{ flex: 1 }}>s (keyframes play before)</span>
          <button className="btn ghost" onClick={() => set("Soft start", (s) => { s.start = sceneTime; })}>At playhead</button>
        </Row>
        <Row label="Mass"><input className="input" type="number" min={0.01} step={0.05} style={{ width: 64 }} value={sb.massKg} onChange={(e) => set("Mass", (s) => { s.massKg = Math.max(0.01, Number(e.target.value) || 1); })} /> kg
          <span className="muted">friction</span><input className="input" type="number" min={0} max={2} step={0.05} style={{ width: 56 }} value={sb.friction} onChange={(e) => set("Friction", (s) => { s.friction = Math.max(0, Number(e.target.value) || 0); })} />
        </Row>
        <Slider label="Stiffness" value={sb.stiffness} title="0 = jelly, 1 = nearly rigid (painted areas override)" onChange={(v) => set("Stiffness", (s) => { s.stiffness = v; })} />
        <Slider label="Jiggle" value={sb.jiggle} title="Extra wobble before it settles" onChange={(v) => set("Jiggle", (s) => { s.jiggle = v; })} />
        <Slider label="Damping" value={sb.damping} title="How fast wobbling dies away" onChange={(v) => set("Damping", (s) => { s.damping = v; })} />
        <Slider label="Keep volume" value={sb.volume} title="How strongly it keeps its volume when squashed" onChange={(v) => set("Keep volume", (s) => { s.volume = v; })} />
        <Slider label="Memory" value={sb.memory} title="0 = always springs back (flesh, rubber); 1 = keeps every dent (clay, dough)" onChange={(v) => set("Memory", (s) => { s.memory = v; })} />
        <Slider label="Detail" value={sb.resolution} min={3} max={20} step={1} title="Cells along the longest side: more = finer bending, slower simulation" onChange={(v) => set("Soft detail", (s) => { s.resolution = Math.round(v); })} />
        <Row label="Throw tool">
          <button className={`btn ${brush.throwId === obj.id ? "primary" : ""}`} title="Drag from the model in the 3D view: the arrow sets the throw (longer = faster). Hold Shift while dragging to set spin instead." onClick={() => brush.set({ throwId: brush.throwId === obj.id ? null : obj.id, objectId: null })}>{brush.throwId === obj.id ? "Done" : "Drag to throw"}</button>
          <span className="muted">Shift-drag = spin</span>
        </Row>
        <Row label="Throw"><VecInput value={sb.velocity ?? [0, 0, 0]} onChange={(v) => set("Throw velocity", (s) => { if (v.every((x) => x === 0)) delete s.velocity; else s.velocity = v; })} /><span className="muted">m/s</span></Row>
        <Row label="Spin"><VecInput value={sb.spin ?? [0, 0, 0]} onChange={(v) => set("Throw spin", (s) => { if (v.every((x) => x === 0)) delete s.spin; else s.spin = v; })} /><span className="muted">rad/s</span></Row>

        <BrushPanel obj={obj} channels={["stiffness", "jiggle", "memory"]} paint={sb.paint} clear={(ch) => set(`Clear ${ch}`, (x) => { if (x.paint) delete x.paint[ch]; })} />
      </>}
    </>
  );
}

/** The property brush controls: which value to paint, mode, value, radius, strength. */
function BrushPanel({ obj, channels, paint, clear }: { obj: ModelObject; channels: SoftPaintChannel[]; paint: Partial<Record<SoftPaintChannel, Record<string, string>>> | undefined; clear: (ch: SoftPaintChannel) => void }) {
  const brush = usePaintBrush(); const painting = brush.objectId === obj.id;
  const channel = channels.includes(brush.channel) ? brush.channel : channels[0]!;
  return (
    <div style={{ border: "1px solid var(--line-soft)", borderRadius: 6, padding: "6px", margin: "6px 0" }}>
      <Row label="Brush">
        <button className={`btn ${painting ? "primary" : ""}`} title="Paint values onto the model in the 3D view (B)" onClick={() => brush.set({ objectId: painting ? null : obj.id, throwId: null, channel })}>{painting ? "Done painting" : "Paint properties"}</button>
        <select className="input" value={channel} onChange={(e) => brush.set({ channel: e.target.value as SoftPaintChannel })}>
          {channels.map((c) => <option key={c} value={c}>{c[0]!.toUpperCase() + c.slice(1)}</option>)}
        </select>
        {Object.keys(paint?.[channel] ?? {}).length > 0 && <button className="btn ghost" title="Remove everything painted on this channel" onClick={() => clear(channel)}>Clear</button>}
      </Row>
      {painting && <>
        <div className="muted" style={{ fontSize: 11, margin: "2px 0 4px" }}>{CHANNEL_HELP[channel]}. Drag on the model to paint; drag off it to orbit. Grey = not painted (uses the slider above).</div>
        <Row label="Mode">
          {(["paint", "smooth", "fill", "erase"] as BrushMode[]).map((m) => <button key={m} className={`btn ${brush.mode === m ? "primary" : "ghost"}`} onClick={() => brush.set({ mode: m })}>{m[0]!.toUpperCase() + m.slice(1)}</button>)}
        </Row>
        <Slider label="Value" value={brush.value} title="What the brush paints: 0 (blue) … 1 (red)" onChange={(v) => brush.set({ value: v })} />
        <Slider label="Radius" value={brush.radius} min={0.002} max={1} step={0.002} title="Brush radius (scene units, metres)" onChange={(v) => brush.set({ radius: v })} />
        <Slider label="Strength" value={brush.strength} title="How much one dab moves toward the value" onChange={(v) => brush.set({ strength: v })} />
      </>}
    </div>
  );
}

/** Soft flesh on a rigged character (bellies, arms and cheeks wobble; fists dent faces). */
export function FleshSection({ obj, apply }: { obj: ModelObject; apply: Apply }) {
  const f = obj.flesh;
  const set = (label: string, fn: (x: FleshPhysics) => void) => apply(label, (o) => { if (o.flesh) fn(o.flesh); });
  return (
    <>
      <Row label="Soft flesh">
        <input type="checkbox" checked={!!f?.enabled} title="Painted areas wobble when the body moves and dent when hit, then spring back to the skin"
          onChange={(e) => apply("Soft flesh", (o) => { if (!e.target.checked) { if (o.flesh) o.flesh.enabled = false; return; } o.flesh = o.flesh ? { ...o.flesh, enabled: true } : { enabled: true, ...FLESH_DEFAULTS }; })} />
        <span className="muted">jiggle and dents</span>
      </Row>
      {f?.enabled && <>
        <Slider label="Firmness" value={f.stiffness} title="0 = very soft, 1 = firm (painted areas override)" onChange={(v) => set("Flesh firmness", (x) => { x.stiffness = v; })} />
        <Slider label="Jiggle" value={f.jiggle} title="How long it keeps wobbling" onChange={(v) => set("Flesh jiggle", (x) => { x.jiggle = v; })} />
        <Slider label="Max depth" value={f.depth} min={0.002} max={0.1} step={0.001} title="Deepest a dent or wobble goes (metres)" onChange={(v) => set("Flesh depth", (x) => { x.depth = v; })} />
        <div className="muted" style={{ fontSize: 11 }}>Tip: paint the skull, jaw and joints firm (red) and cheeks, lips, belly and upper arms soft (blue); paint jiggle where things should wobble.</div>
        <BrushPanel obj={obj} channels={["stiffness", "jiggle"]} paint={f.paint} clear={(ch) => set(`Clear ${ch}`, (x) => { if (x.paint) delete x.paint[ch]; })} />
      </>}
    </>
  );
}

const LOOSE = /(hair|pony|braid|bang|fringe|tail|strap|cloth|skirt|cape|scarf|tie|tassel|earring|ear_?ring|antenna|chain|rope|ribbon|bust|breast|jiggle|spring|dangle|phys)/i;

/** Loose bone chains that swing on their own (hair, ponytails, straps, tails). */
export function SpringsSection({ obj, asset, apply }: { obj: ModelObject; asset: MediaAsset | undefined; apply: Apply }) {
  const bones = asset?.model?.bones ?? [];
  const parentOf = new Map(bones.map((b) => [b.name, b.parent]));
  const detected = bones.filter((b) => LOOSE.test(b.name) && !(b.parent && LOOSE.test(b.parent)) && bones.some((c) => c.parent === b.name)).map((b) => b.name);
  const chains = obj.springs ?? [];
  const selBone = usePosing((s) => (s.objectId === obj.id ? s.bone : null));
  const set = (root: string, label: string, fn: (c: SpringChain) => void) => apply(label, (o) => { const c = o.springs?.find((x) => x.root === root); if (c) fn(c); });
  const add = (root: string) => apply("Add spring chain", (o) => { o.springs ??= []; if (!o.springs.some((c) => c.root === root)) o.springs.push({ root, enabled: true, stiffness: 0.3, droop: 0.8, damping: 0.3 }); });
  if (!bones.length) return null;
  const candidates = detected.filter((n) => !chains.some((c) => c.root === n));
  return (
    <div style={{ marginTop: 6 }}>
      <div className="muted" style={{ fontSize: 11, margin: "4px 0" }}>Spring chains: hair, ponytails, straps and tails swing, droop and settle on their own, and collide with the body.</div>
      {chains.map((c) => (
        <div key={c.root} style={{ border: "1px solid var(--line-soft)", borderRadius: 6, padding: "4px 6px", margin: "4px 0" }}>
          <Row label={c.root.replace(/^mixamorig\d*[:_]?/i, "")}>
            <input type="checkbox" checked={c.enabled} title="Simulate this chain" onChange={(e) => set(c.root, "Spring chain", (x) => { x.enabled = e.target.checked; })} />
            <span className="muted" style={{ flex: 1 }}>{parentOf.get(c.root) ? `on ${parentOf.get(c.root)!.replace(/^mixamorig\d*[:_]?/i, "")}` : ""}</span>
            <button className="icon-btn small" title="Remove" onClick={() => apply("Remove spring chain", (o) => { o.springs = (o.springs ?? []).filter((x) => x.root !== c.root); })}>×</button>
          </Row>
          {c.enabled && <>
            <Slider label="Stiffness" value={c.stiffness} title="0 = limp, 1 = holds its modelled shape" onChange={(v) => set(c.root, "Chain stiffness", (x) => { x.stiffness = v; })} />
            <Slider label="Droop" value={c.droop} title="How much gravity pulls it down" onChange={(v) => set(c.root, "Chain droop", (x) => { x.droop = v; })} />
            <Slider label="Damping" value={c.damping} title="How fast swinging dies away" onChange={(v) => set(c.root, "Chain damping", (x) => { x.damping = v; })} />
          </>}
        </div>
      ))}
      <Row label="Add chain">
        {candidates.slice(0, 6).map((n) => <button key={n} className="btn ghost" title={`Make ${n} and the bones below it swing`} onClick={() => add(n)}>+ {n.replace(/^mixamorig\d*[:_]?/i, "")}</button>)}
        {selBone && !chains.some((c) => c.root === selBone) && <button className="btn ghost" title="Make the selected bone and the bones below it swing" onClick={() => add(selBone)}>+ selected bone ({selBone.replace(/^mixamorig\d*[:_]?/i, "")})</button>}
        {!candidates.length && !selBone && <span className="muted" style={{ fontSize: 11 }}>Pose bones, select the first bone of a loose chain, then add it here.</span>}
      </Row>
    </div>
  );
}

/** "Drag to throw" for rigid bodies and ragdolls (soft bodies have their own row). */
export function ThrowRow({ obj }: { obj: ModelObject }) {
  const brush = usePaintBrush(); const on = brush.throwId === obj.id;
  const v = obj.rigidBody?.velocity;
  return (
    <Row label="Throw tool">
      <button className={`btn ${on ? "primary" : ""}`} title="Drag from the model in the 3D view: the arrow sets the throw (longer = faster). Shift-drag sets spin (props)." onClick={() => brush.set({ throwId: on ? null : obj.id, objectId: null })}>{on ? "Done" : "Drag to throw"}</button>
      <span className="muted">{v ? `${Math.hypot(...v).toFixed(1)} m/s` : obj.ragdoll?.enabled ? "pushes it as it goes limp" : "Shift-drag = spin"}</span>
    </Row>
  );
}
