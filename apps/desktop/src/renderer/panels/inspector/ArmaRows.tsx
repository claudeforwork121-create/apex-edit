/**
 * My moves → Hand shape… and Export for Arma 3….
 *
 * Hand shape: key finger poses (fist, point, flat hand…) over part of a saved move and save the
 * result as a new move. Video capture can't see fingers, so this is how hand signals get theirs.
 *
 * Export for Arma 3: pick moves, name them, say which hand each one frees from the rifle, and
 * write a local mod folder (@ApexMoves) that the Arma 3 Launcher loads as it is. No other tools.
 */
import { useState } from "react";
import type { MoveEntry } from "../../model/moves";
import { makeMove } from "../../model/moves";
import { loadMove, saveMove } from "../../model/moves-store";
import { newId } from "../../model/factory";
import { HAND_SHAPES, applyHandShapes, type HandSide, type ShapeKey } from "../../model/hand-shapes";
import { armaClassName, buildArmaMod, type GestureHands } from "../../model/arma/mod";
import { Row } from "./props";

const box = { border: "1px solid var(--line-soft)", borderRadius: 6, padding: "4px 6px", margin: "6px 0" } as const;

export function HandShapeRows({ entry, onDone }: { entry: MoveEntry; onDone: (msg: string | null) => void }) {
  const [side, setSide] = useState<HandSide | "both">("left");
  const [shape, setShape] = useState<keyof typeof HAND_SHAPES>("fist");
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(entry.seconds);
  const [keys, setKeys] = useState<ShapeKey[]>([]);
  const [busy, setBusy] = useState(false);
  const label = (k: ShapeKey) => `${k.side === "both" ? "Both hands" : k.side === "left" ? "Left" : "Right"}: ${typeof k.shape === "string" ? HAND_SHAPES[k.shape]?.label : "custom"}, ${k.from.toFixed(2)}–${k.to.toFixed(2)} s`;

  const save = async () => {
    const all = keys.length ? keys : [{ side, shape, from, to }];
    setBusy(true);
    try {
      const m = await loadMove(entry.id);
      if (!m) { onDone(`"${entry.name}" couldn't be read.`); return; }
      const r = applyHandShapes(m, all);
      if (r.missing.length && r.missing.length === new Set(all.flatMap((k) => (k.side === "both" ? ["left", "right"] : [k.side]))).size) {
        onDone(`No fingers found on the ${r.missing.join(" or ")} hand of "${entry.name}". Hand shapes need a character with finger bones (the Arma 3 character example has them): copy the motion onto it, save it as a move, then add the shape.`);
        return;
      }
      const shapeName = all.length === 1 ? (typeof all[0]!.shape === "string" ? all[0]!.shape : "hands") : "hands";
      const nm = makeMove(newId(), `${entry.name} · ${shapeName}`, { bones: m.bones, ...(m.overrides ? { overrides: m.overrides } : {}), frames: r.frames, fps: m.fps }, entry.name);
      await saveMove(nm);
      onDone(`Saved "${nm.name}".${r.missing.length ? ` No fingers on the ${r.missing.join(" and ")} hand, so that part was skipped.` : ""}`);
    } catch (e) {
      onDone(`Couldn't add the hand shape: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <div data-testid="hand-shape" style={box}>
      <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>Finger pose for part of "{entry.name}". Saves a new move; the original stays as it is.</div>
      <Row label="Hand">
        <select className="input" value={side} onChange={(e) => setSide(e.target.value as HandSide | "both")}>
          <option value="left">Left</option><option value="right">Right</option><option value="both">Both</option>
        </select>
        <select className="input" style={{ flex: 1 }} data-testid="hand-shape-pick" value={shape} onChange={(e) => setShape(e.target.value)}>
          {Object.entries(HAND_SHAPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      </Row>
      <Row label="From">
        <input className="input" type="number" step={0.05} min={0} max={entry.seconds} style={{ width: 64 }} value={from} onChange={(e) => setFrom(Math.max(0, Math.min(Number(e.target.value) || 0, to)))} />
        <span className="muted">to</span>
        <input className="input" type="number" step={0.05} min={0} max={entry.seconds} style={{ width: 64 }} value={to} onChange={(e) => setTo(Math.max(from, Math.min(Number(e.target.value) || 0, entry.seconds)))} />
        <span className="muted">s of {entry.seconds.toFixed(2)}</span>
      </Row>
      {keys.map((k, i) => <div key={i} className="muted" style={{ fontSize: 11 }}>{label(k)} <button className="icon-btn small" title="Remove" onClick={() => setKeys(keys.filter((_k, j) => j !== i))}>×</button></div>)}
      <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
        <button className="btn" title="Add another shape (e.g. flat hand, then fist)" onClick={() => setKeys([...keys, { side, shape, from, to }])}>Add another</button>
        <button className="btn primary" data-testid="hand-shape-save" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save as new move"}</button>
        <button className="icon-btn small" title="Cancel" onClick={() => onDone(null)}>×</button>
      </div>
    </div>
  );
}

interface Pick { on: boolean; name: string; hands: GestureHands }

export function ArmaExportRows({ list, onDone }: { list: readonly MoveEntry[]; onDone: (msg: string | null) => void }) {
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [modName, setModName] = useState("Apex Edit moves");
  const [busy, setBusy] = useState(false);
  const get = (e: MoveEntry): Pick => picks[e.id] ?? { on: false, name: e.name, hands: "left" };
  const set = (e: MoveEntry, p: Partial<Pick>) => setPicks({ ...picks, [e.id]: { ...get(e), ...p } });
  const chosen = list.filter((e) => get(e).on);

  const run = async () => {
    setBusy(true);
    try {
      const gestures = [];
      for (const e of chosen) {
        const m = await loadMove(e.id);
        if (!m) { onDone(`"${e.name}" couldn't be read.`); return; }
        const p = get(e);
        gestures.push({ name: p.name, hands: p.hands, move: { name: e.name, bones: m.bones, frames: m.frames, fps: m.fps, ...(m.overrides ? { overrides: m.overrides as Record<string, string> } : {}) } });
      }
      const r = await buildArmaMod(gestures, modName);
      if ("error" in r) { onDone(r.error); return; }
      const dir = await window.apex.saveFileDialog({ title: "Save the Arma 3 mod folder", defaultPath: "@ApexMoves" });
      if (!dir) { setBusy(false); return; }
      for (const f of r.files) await window.apex.writeBinaryFile(await window.apex.pathResolve(dir, f.path), f.data);
      void window.apex.showItemInFolder(await window.apex.pathResolve(dir, "mod.cpp"));
      onDone(`Wrote ${dir} with ${r.classes.length} gesture${r.classes.length === 1 ? "" : "s"}: ${r.classes.map((c) => c.cls).join(", ")}. Add the folder in the Arma 3 Launcher (Mods → Local mod).${r.warnings.length ? ` ${r.warnings.join(" ")}` : ""}`);
    } catch (e) {
      onDone(`Couldn't export: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <div data-testid="arma-export" style={box}>
      <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
        Each move becomes an Arma 3 gesture that plays over whatever the character is doing. Moves must be on Arma's man skeleton: import the Arma 3 Samples character example (Test_Character_01 → A3_character_example.FBX), copy the motion onto it, then save it as a move.
      </div>
      <Row label="Mod name"><input className="input" style={{ flex: 1 }} value={modName} onChange={(e) => setModName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></Row>
      <div style={{ maxHeight: 220, overflowY: "auto" }}>
        {list.map((e) => {
          const p = get(e);
          return (
            <div key={e.id} style={{ display: "flex", gap: 4, alignItems: "center", margin: "2px 0" }}>
              <input type="checkbox" data-testid={`arma-pick-${e.id}`} checked={p.on} onChange={(ev) => set(e, { on: ev.target.checked })} />
              <input className="input" style={{ flex: 1, minWidth: 0 }} value={p.name} title={armaClassName(p.name)} disabled={!p.on} onChange={(ev) => set(e, { name: ev.target.value })} onKeyDown={(ev) => ev.stopPropagation()} />
              <select className="input" value={p.hands} disabled={!p.on} title="Which hand leaves the rifle" onChange={(ev) => set(e, { hands: ev.target.value as GestureHands })}>
                <option value="left">Left hand</option><option value="right">Right hand</option><option value="both">Both</option>
              </select>
            </div>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
        <button className="btn primary" data-testid="arma-export-run" disabled={busy || !chosen.length} onClick={() => void run()}>{busy ? "Exporting…" : `Export ${chosen.length || ""} for Arma 3…`}</button>
        <button className="icon-btn small" title="Close" onClick={() => onDone(null)}>×</button>
      </div>
    </div>
  );
}
