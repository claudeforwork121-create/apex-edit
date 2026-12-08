/**
 * Camera lens presets and field of view. Focal length is 35 mm-equivalent (full-frame 36 × 24 mm
 * sensor), so FOV and focal length are two views of the same setting.
 */
import type { CameraObject } from "@apex/contract";
import { evaluate, frameDuration } from "@apex/contract";
import { useEditor, editingScene, activeSequence } from "../../state/store";
import { setAnimatable } from "../../model/edit";
import { Row } from "./props";

export const LENSES: { mm: number; label: string }[] = [
  { mm: 10, label: "10 mm fisheye-wide" }, { mm: 14, label: "14 mm ultra-wide" }, { mm: 18, label: "18 mm wide" }, { mm: 24, label: "24 mm wide" },
  { mm: 35, label: "35 mm street" }, { mm: 50, label: "50 mm normal" }, { mm: 85, label: "85 mm portrait" }, { mm: 135, label: "135 mm telephoto" },
  { mm: 200, label: "200 mm telephoto" }, { mm: 400, label: "400 mm super-telephoto" }, { mm: 800, label: "800 mm long-range" },
];
const SENSOR_W = 36, SENSOR_H = 24, DIAG = Math.hypot(36, 24);
const fovOf = (mm: number, across: number) => (2 * Math.atan(across / 2 / mm) * 180) / Math.PI;
const mmFor = (deg: number, across: number) => across / 2 / Math.tan((Math.max(1, Math.min(170, deg)) * Math.PI) / 360);

export function LensRow({ obj }: { obj: CameraObject }) {
  const t = useEditor((s) => s.sceneTime); const autoKey = useEditor((s) => s.autoKey);
  const tol = useEditor((s) => frameDuration(activeSequence(s).settings.fps) / 2);
  const mm = evaluate(obj.focalLengthMm, t);
  const set = (label: string, v: number) => useEditor.getState().apply(label, (d) => {
    const sc = editingScene({ ...useEditor.getState(), project: d }); const o = sc?.objects.find((x) => x.id === obj.id);
    if (o?.kind === "camera") setAnimatable(o.focalLengthMm, t, Math.max(4, Math.min(1200, Math.round(v * 10) / 10)), autoKey, tol);
  });
  const near = LENSES.reduce((a, b) => (Math.abs(b.mm - mm) < Math.abs(a.mm - mm) ? b : a));
  return (
    <>
      <Row label="Lens">
        <select className="input" style={{ flex: 1 }} value={Math.abs(near.mm - mm) < 0.05 ? String(near.mm) : "custom"} onChange={(e) => { if (e.target.value !== "custom") set("Lens", Number(e.target.value)); }}>
          {Math.abs(near.mm - mm) >= 0.05 && <option value="custom">Custom ({mm.toFixed(1)} mm)</option>}
          {LENSES.map((l) => <option key={l.mm} value={l.mm}>{l.label}</option>)}
        </select>
      </Row>
      <Row label="Field of view">
        <input className="input" type="number" step={1} min={1} max={170} style={{ width: 64 }} title="Horizontal field of view (full-frame sensor)" value={fovOf(mm, SENSOR_W).toFixed(1)} onChange={(e) => { const d = Number(e.target.value); if (d > 0) set("Field of view", mmFor(d, SENSOR_W)); }} />
        <span className="muted">° across</span>
        <span className="muted" title="Vertical and diagonal field of view">{fovOf(mm, SENSOR_H).toFixed(1)}° tall · {fovOf(mm, DIAG).toFixed(1)}° diag</span>
      </Row>
    </>
  );
}
