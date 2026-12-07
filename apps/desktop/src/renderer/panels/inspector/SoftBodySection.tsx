/**
 * Soft-body physics in the Inspector: solid or surface, the material settings, a throw, and the
 * property brush that paints stiffness, jiggle and memory onto the model.
 */
import type { MediaAsset, ModelObject, Scene3D, SoftBodyPhysics, SoftPaintChannel } from "@apex/contract";
import { SOFT_DEFAULTS } from "@apex/contract";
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
        <input type="checkbox" checked={!!sb?.enabled} disabled={rigged} title={rigged ? "Rigged characters get soft flesh instead (coming next)" : "Bends, squashes and wobbles: pizza, jelly, a ball, a cushion"}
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

        <div style={{ border: "1px solid var(--line-soft)", borderRadius: 6, padding: "6px", margin: "6px 0" }}>
          <Row label="Brush">
            <button className={`btn ${painting ? "primary" : ""}`} title="Paint values onto the model in the 3D view (B)" onClick={() => brush.set({ objectId: painting ? null : obj.id, throwId: null })}>{painting ? "Done painting" : "Paint properties"}</button>
            <select className="input" value={brush.channel} onChange={(e) => brush.set({ channel: e.target.value as SoftPaintChannel })}>
              <option value="stiffness">Stiffness</option><option value="jiggle">Jiggle</option><option value="memory">Memory</option>
            </select>
            {Object.keys(sb.paint?.[brush.channel] ?? {}).length > 0 && <button className="btn ghost" title="Remove everything painted on this channel" onClick={() => set(`Clear ${brush.channel}`, (s) => { if (s.paint) delete s.paint[brush.channel]; })}>Clear</button>}
          </Row>
          {painting && <>
            <div className="muted" style={{ fontSize: 11, margin: "2px 0 4px" }}>{CHANNEL_HELP[brush.channel]}. Drag on the model to paint; drag off it to orbit. Grey = not painted (uses the slider above).</div>
            <Row label="Mode">
              {(["paint", "smooth", "fill", "erase"] as BrushMode[]).map((m) => <button key={m} className={`btn ${brush.mode === m ? "primary" : "ghost"}`} onClick={() => brush.set({ mode: m })}>{m[0]!.toUpperCase() + m.slice(1)}</button>)}
            </Row>
            <Slider label="Value" value={brush.value} title="What the brush paints: 0 (blue) … 1 (red)" onChange={(v) => brush.set({ value: v })} />
            <Slider label="Radius" value={brush.radius} min={0.002} max={1} step={0.002} title="Brush radius (scene units, metres)" onChange={(v) => brush.set({ radius: v })} />
            <Slider label="Strength" value={brush.strength} title="How much one dab moves toward the value" onChange={(v) => brush.set({ strength: v })} />
          </>}
        </div>
      </>}
    </>
  );
}
