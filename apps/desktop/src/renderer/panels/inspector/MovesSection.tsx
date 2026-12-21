/**
 * My moves in the Inspector: save this character's motion (a clip or its keyed poses) as a move,
 * and put any saved move on it from the playhead, with speed, bigger/smaller, repeat and in place.
 */
import { useMemo, useState } from "react";
import type { MediaAsset, ModelObject } from "@apex/contract";
import { flicksToSeconds } from "@apex/contract";
import { useEditor, activeSequence } from "../../state/store";
import { Section, Row, type PropContext } from "./props";
import { useMotion } from "./CopyMotionRows";
import { bakeFrames, poseKeySpan, prepareSource, roleOverrides, writeBaked } from "../../model/copy-motion";
import { makeMove, moveFrames, searchMoves } from "../../model/moves";
import { loadMove, removeMove, renameMove, saveMove, useMoves } from "../../model/moves-store";
import { newId } from "../../model/factory";
import type { MoveEntry } from "../../model/moves";
import { ArmaExportRows, HandShapeRows } from "./ArmaRows";

type Apply = (label: string, fn: (o: ModelObject) => void) => void;
const POSES = "__poses__";

function SaveMoveRows({ obj, asset, onDone }: { obj: ModelObject; asset: MediaAsset; onDone: (msg: string | null) => void }) {
  const seqFps = useEditor((s) => { const r = activeSequence(s).settings.fps; return r.num / r.den; });
  const clips = asset.model?.animations ?? [];
  const hasPoses = !!poseKeySpan(obj);
  const [pick, setPick] = useState<string>(hasPoses ? POSES : obj.animation?.clipName ?? clips[0]?.name ?? POSES);
  const clipName = pick === POSES ? null : pick;
  const M = useMotion(asset, clipName);
  const prepared = useMemo(() => (M.motion ? prepareSource(obj, asset, M.motion, seqFps, clipName) : null), [M.motion, obj, asset, seqFps, clipName]);
  const seconds = prepared && !("error" in prepared) ? prepared.seconds : 0;
  const [range, setRange] = useState<[number, number] | null>(null);
  const [from, to] = range ? [Math.min(range[0], seconds), Math.min(range[1], seconds)] : [0, seconds];
  const [name, setName] = useState(clipName ?? `${obj.name} move`);
  const [busy, setBusy] = useState(false);
  const err = M.failed ? `Couldn't read ${asset.name}'s skeleton.` : prepared && "error" in prepared ? prepared.error : null;

  const save = async () => {
    if (!prepared || "error" in prepared || !M.motion) return;
    const a = Math.round(from * prepared.timing.fps), b = Math.round(to * prepared.timing.fps);
    if (b - a < 1) return;
    setBusy(true);
    try {
      const m = makeMove(newId(), name, { bones: M.motion.bones, overrides: roleOverrides(asset, M.motion), frames: prepared.frames.slice(a, b + 1), fps: prepared.timing.fps }, `${obj.name}${clipName ? ` · ${clipName}` : ""}`);
      await saveMove(m);
      onDone(`Saved "${m.name}" (${((b - a) / prepared.timing.fps).toFixed(1)} s).`);
    } catch (e) {
      onDone(`Couldn't save the move: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <div data-testid="save-move" style={{ border: "1px solid var(--line-soft)", borderRadius: 6, padding: "4px 6px", margin: "6px 0" }}>
      <Row label="Name">
        <input className="input" style={{ flex: 1 }} data-testid="save-move-name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <button className="icon-btn small" title="Cancel" onClick={() => onDone(null)}>×</button>
      </Row>
      <Row label="Motion">
        <select className="input" style={{ flex: 1 }} value={pick} onChange={(e) => { setPick(e.target.value); setRange(null); if (e.target.value !== POSES) setName(e.target.value); }}>
          {clips.map((c) => <option key={c.name} value={c.name}>{c.name}{obj.animation?.clipName === c.name ? " · playing" : ""}</option>)}
          {hasPoses && <option value={POSES}>Its keyed poses</option>}
          {!clips.length && !hasPoses && <option value={POSES}>(nothing keyed yet)</option>}
        </select>
      </Row>
      {seconds > 0 && (
        <Row label="Time range">
          <input className="input" type="number" step={0.1} min={0} max={seconds} style={{ width: 64 }} value={from.toFixed(2)} onChange={(e) => setRange([Math.max(0, Math.min(Number(e.target.value) || 0, to)), to])} />
          <span className="muted">to</span>
          <input className="input" type="number" step={0.1} min={0} max={seconds} style={{ width: 64 }} value={to.toFixed(2)} onChange={(e) => setRange([from, Math.max(from, Math.min(Number(e.target.value) || 0, seconds))])} />
          <span className="muted">s of {seconds.toFixed(1)}</span>
        </Row>
      )}
      {err && !M.loading && <div className="muted" style={{ fontSize: 11, margin: "4px 0" }}>{err}</div>}
      <button className="btn primary" data-testid="save-move-save" disabled={busy || M.loading || !!err || to - from <= 0 || !name.trim()} onClick={() => void save()}>{busy ? "Saving…" : M.loading ? "Reading…" : "Save move"}</button>
    </div>
  );
}

export function MovesSection({ obj, asset, ctx, apply }: { obj: ModelObject; asset: MediaAsset | undefined; ctx: PropContext; apply: Apply }) {
  const { list, loaded } = useMoves();
  const [q, setQ] = useState("");
  const [speed, setSpeed] = useState(1);
  const [size, setSize] = useState(1);
  const [inPlace, setInPlace] = useState(false);
  const [repeat, setRepeat] = useState(1);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [shapeFor, setShapeFor] = useState<MoveEntry | null>(null);
  const [arma, setArma] = useState(false);
  const T = useMotion(asset, null);
  if (!asset?.model?.bones?.length) return null;
  const hits = searchMoves(list, q);

  const put = async (id: string, label: string) => {
    if (!T.motion) { setNote(T.failed ? `Couldn't read ${asset.name}'s skeleton.` : "Still reading the skeleton, try again in a moment."); return; }
    setBusy(id); setNote(null);
    try {
      const m = await loadMove(id);
      if (!m) { setNote(`"${label}" couldn't be read. It may have been moved or deleted.`); return; }
      const r = bakeFrames(moveFrames(m, { speed, size, repeat }), { asset, motion: T.motion }, ctx.local, { inPlace, proportion: 1 });
      if ("error" in r) { setNote(r.error); return; }
      const hadClip = !!obj.animation;
      apply(`Move: ${label}`, (o) => { if (o.animation) delete o.animation; writeBaked(o, r.keys, r.start, r.end); });
      setNote(`Put "${label}" on from ${flicksToSeconds(r.start).toFixed(2)} s to ${flicksToSeconds(r.end).toFixed(2)} s.${hadClip ? " Its own clip is off now, since the move replaces it." : ""}${r.warnings.length ? ` ${r.warnings.join(" ")}` : ""}`);
    } catch (e) {
      setNote(`Couldn't put the move on: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(null); }
  };

  const slider = (label: string, v: number, set: (n: number) => void, min: number, max: number, step: number, fmt: (n: number) => string, title: string) => (
    <Row label={label}>
      <input type="range" min={min} max={max} step={step} value={v} title={title} onChange={(e) => set(Number(e.target.value))} style={{ flex: 1 }} />
      <span className="muted" style={{ width: 52, textAlign: "right", fontSize: 11 }}>{fmt(v)}</span>
    </Row>
  );

  return (
    <Section title={`My moves${list.length ? ` (${list.length})` : ""}`} defaultOpen={false} remember="my-moves">
      <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>Motion you've saved, ready for any character. Click a move to key it from the playhead as ordinary keyframes you can edit.</div>
      {saving
        ? <SaveMoveRows obj={obj} asset={asset} onDone={(msg) => { setSaving(false); if (msg) setNote(msg); }} />
        : <div style={{ display: "flex", gap: 4 }}>
            <button className="btn" data-testid="save-move-open" onClick={() => { setSaving(true); setNote(null); }} title="Save this character's clip or keyed poses as a move">Save as move…</button>
            {list.length > 0 && <button className="btn" data-testid="arma-export-open" onClick={() => { setArma(!arma); setNote(null); }} title="Write moves as Arma 3 gestures in a mod folder the Arma 3 Launcher loads">Export for Arma 3…</button>}
          </div>}
      {arma && <ArmaExportRows list={list} onDone={(msg) => { setArma(false); if (msg) setNote(msg); }} />}
      {shapeFor && <HandShapeRows key={shapeFor.id} entry={shapeFor} onDone={(msg) => { setShapeFor(null); if (msg) setNote(msg); }} />}
      <input className="input" data-testid="moves-search" placeholder="Search my moves" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} style={{ width: "100%", margin: "8px 0 6px" }} />
      {slider("Speed", speed, setSpeed, 0.25, 3, 0.05, (n) => `${n.toFixed(2)}×`, "Playback speed")}
      {slider("Size", size, setSize, 0.3, 1.8, 0.05, (n) => (n < 0.95 ? "smaller" : n > 1.05 ? "bigger" : "normal"), "Smaller (subtle) to bigger (exaggerated)")}
      {slider("Repeat", repeat, setRepeat, 1, 10, 1, (n) => `${n}×`, "Times to play, each carrying on from the last")}
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, margin: "4px 0 8px" }}>
        <input type="checkbox" checked={inPlace} onChange={(e) => setInPlace(e.target.checked)} /> In place (don't move the character)
      </label>
      <div data-testid="moves-list" style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        {hits.map((e) => (
          <div key={e.id} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            {renaming?.id === e.id
              ? <input className="input" autoFocus style={{ flex: 1 }} value={renaming.name} onChange={(ev) => setRenaming({ id: e.id, name: ev.target.value })} onKeyDown={(ev) => { ev.stopPropagation(); if (ev.key === "Enter") { void renameMove(e.id, renaming.name); setRenaming(null); } if (ev.key === "Escape") setRenaming(null); }} onBlur={() => { void renameMove(e.id, renaming.name); setRenaming(null); }} />
              : <button className="btn" style={{ flex: 1, textAlign: "left" }} data-testid={`move-${e.id}`} disabled={busy !== null} title={`${(e.seconds * repeat / speed).toFixed(1)} s${e.from ? ` · from ${e.from}` : ""}`} onClick={() => void put(e.id, e.name)}>{busy === e.id ? "Keying…" : e.name}<span className="muted" style={{ float: "right", fontSize: 11 }}>{e.seconds.toFixed(1)} s</span></button>}
            <button className="icon-btn small" title="Hand shape (fist, point, flat hand…)" data-testid={`move-hand-${e.id}`} onClick={() => setShapeFor(e)}>✋</button>
            <button className="icon-btn small" title="Rename" onClick={() => setRenaming({ id: e.id, name: e.name })}>✎</button>
            <button className="icon-btn small" title="Remove from my moves" onClick={() => { if (window.confirm(`Remove "${e.name}" from your moves?`)) void removeMove(e.id); }}>×</button>
          </div>
        ))}
      </div>
      {loaded && !list.length && <div className="muted" style={{ fontSize: 11 }}>No moves yet. Copy motion onto a character, import a motion capture file or key a pose sequence, then Save as move.</div>}
      {loaded && list.length > 0 && !hits.length && <div className="muted" style={{ fontSize: 11 }}>No moves match "{q}".</div>}
      {note && <div className="muted" data-testid="moves-note" style={{ fontSize: 11, marginTop: 6 }}>{note}</div>}
    </Section>
  );
}
