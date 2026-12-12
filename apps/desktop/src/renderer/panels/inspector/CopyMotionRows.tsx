/**
 * Inspector → Animation → Copy from…: pick another character in the scene and the motion to take
 * (one of its clips or its keyed poses), check the bone pairing, and bake the motion onto this
 * character as ordinary keys.
 */
import { useEffect, useMemo, useState } from "react";
import type { MediaAsset, ModelMotion, ModelObject, RetargetRole, Scene3D } from "@apex/contract";
import { flicksToSeconds, mapRig } from "@apex/contract";
import { useEditor, activeSequence } from "../../state/store";
import { engine } from "../../engine";
import { Row } from "./props";
import { copyMotion, copySources, nodeBones, pairRows, poseKeySpan, prepareSource, roleOverrides, setPair, writeBaked } from "../../model/copy-motion";

type Apply = (label: string, fn: (o: ModelObject) => void) => void;
const POSES = "__poses__";

/**
 * Skeleton (and a sampled clip) from the engine, refetched when the model or clip changes. With
 * no engine, a skeleton alone falls back to the bones the model info lists.
 */
export function useMotion(asset: MediaAsset | undefined, clipName: string | null): { motion: ModelMotion | null; loading: boolean; failed: boolean } {
  const [st, setSt] = useState<{ key: string; motion: ModelMotion | null; failed: boolean } | null>(null);
  const mediaId = asset?.id;
  const key = `${mediaId ?? ""}|${clipName ?? ""}`;
  useEffect(() => {
    if (!mediaId || !engine.modelMotion) return;
    let live = true;
    engine.modelMotion(mediaId, clipName ? { clipName, fps: 30 } : undefined)
      .then((m) => { if (live) setSt({ key, motion: m, failed: !m }); })
      .catch(() => { if (live) setSt({ key, motion: null, failed: true }); });
    return () => { live = false; };
  }, [key, mediaId, clipName]);
  if (!mediaId) return { motion: null, loading: false, failed: true };
  if (!engine.modelMotion) {
    const bones = nodeBones(asset);
    return !clipName && bones.length ? { motion: { bones }, loading: false, failed: false } : { motion: null, loading: false, failed: true };
  }
  return st?.key === key ? { motion: st.motion, loading: false, failed: st.failed } : { motion: null, loading: true, failed: false };
}

export function CopyMotionRows({ obj, scene, asset, apply }: { obj: ModelObject; scene: Scene3D; asset: MediaAsset | undefined; apply: Apply }) {
  const media = useEditor((s) => s.project.media);
  const seqFps = useEditor((s) => { const r = activeSequence(s).settings.fps; return r.num / r.den; });
  const [open, setOpen] = useState(false);
  const sources = useMemo(() => copySources(scene, media, obj.id), [scene, media, obj.id]);
  const [srcId, setSrcId] = useState<string | null>(null);
  const src = sources.find((o) => o.id === srcId) ?? sources.find((o) => o.animation || poseKeySpan(o)) ?? sources[0];
  const srcAsset = src ? media.find((m) => m.id === src.mediaId) : undefined;
  const clips = srcAsset?.model?.animations ?? [];
  const hasPoses = !!(src && poseKeySpan(src));
  const [pick, setPick] = useState<string | null>(null);
  const defaultPick = src?.animation?.clipName && clips.some((c) => c.name === src.animation!.clipName) ? src.animation.clipName : hasPoses ? POSES : clips[0]?.name ?? POSES;
  const motionPick = pick !== null && (pick === POSES ? hasPoses : clips.some((c) => c.name === pick)) ? pick : defaultPick;
  const clipName = motionPick === POSES ? null : motionPick;
  const S = useMotion(open ? srcAsset : undefined, clipName);
  const T = useMotion(open ? asset : undefined, null);

  const [range, setRange] = useState<[number, number] | null>(null);
  const [parts, setParts] = useState({ body: true, hands: true, face: true });
  const [offset, setOffset] = useState(0);
  const [inPlace, setInPlace] = useState(false);
  const [proportion, setProportion] = useState(1);
  const [showPairs, setShowPairs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const prepared = useMemo(() => (src && srcAsset && S.motion ? prepareSource(src, srcAsset, S.motion, seqFps, clipName) : null), [src, srcAsset, S.motion, seqFps, clipName]);
  const seconds = prepared && !("error" in prepared) ? prepared.seconds : 0;
  const [from, to] = range ? [Math.min(range[0], seconds), Math.min(range[1], seconds)] : [0, seconds];

  const srcBones = S.motion?.bones ?? nodeBones(srcAsset);
  const tgtBones = T.motion?.bones ?? nodeBones(asset);
  const srcAuto = useMemo(() => mapRig(srcBones, S.motion?.overrides), [srcBones, S.motion]);
  const tgtAuto = useMemo(() => mapRig(tgtBones, T.motion?.overrides), [tgtBones, T.motion]);
  const srcMap = useMemo(() => mapRig(srcBones, roleOverrides(srcAsset, S.motion)), [srcBones, srcAsset, S.motion]);
  const tgtMap = useMemo(() => mapRig(tgtBones, roleOverrides(asset, T.motion)), [tgtBones, asset, T.motion]);
  const rows = useMemo(() => pairRows(srcMap, tgtMap), [srcMap, tgtMap]);

  if (!asset?.model?.bones?.length) return null;
  if (!open) {
    return (
      <Row label="Copy motion">
        <button className="btn" data-testid="copy-from-open" disabled={!sources.length} title={sources.length ? "Copy another character's motion onto this one" : "Add another rigged character (a mannequin, a motion capture file, a model with clips) to copy its motion"} onClick={() => setOpen(true)}>Copy from…</button>
        {!sources.length && <span className="muted" style={{ fontSize: 11 }}>Add a mannequin or another character first</span>}
      </Row>
    );
  }

  const savePair = (side: "source" | "target", role: RetargetRole, bone: string | null) => {
    const a = side === "source" ? srcAsset : asset; if (!a) return;
    const auto = side === "source" ? srcAuto : tgtAuto;
    useEditor.getState().apply("Bone pairing", (d) => {
      const m = d.media.find((x) => x.id === a.id); if (!m) return;
      const next = setPair(m.rigMap, auto, role, bone);
      if (Object.keys(next).length) m.rigMap = next; else delete m.rigMap;
    });
  };
  const resetPairs = () => useEditor.getState().apply("Reset bone pairing", (d) => {
    for (const id of [srcAsset?.id, asset.id]) { const m = d.media.find((x) => x.id === id); if (m) delete m.rigMap; }
  });

  const bake = () => {
    if (!src || !srcAsset || !S.motion || !T.motion || !prepared) return;
    if ("error" in prepared) { setNote(prepared.error); return; }
    setBusy(true); setNote(null);
    // Let the button show it's working before the solver runs.
    setTimeout(() => {
      try {
        const r = copyMotion({ source: { obj: src, asset: srcAsset, motion: S.motion! }, target: { obj, asset, motion: T.motion! }, frames: prepared.frames, timing: prepared.timing, opts: { from, to, parts, offset, inPlace, proportion } });
        if ("error" in r) { setNote(r.error); return; }
        apply(`Copy motion from ${src.name}`, (o) => {
          // The keys are offsets from rest; an embedded clip still playing would add on top of them.
          if (o.animation) delete o.animation;
          writeBaked(o, r.keys, r.start, r.end);
        });
        const extra = obj.animation ? " Its own clip is off now, since the copy replaces it." : "";
        setNote(`Copied ${flicksToSeconds(r.end - r.start).toFixed(1)} s onto ${r.bones} bones, from ${flicksToSeconds(r.start).toFixed(2)} s.${extra}${r.warnings.length ? ` ${r.warnings.join(" ")}` : ""}`);
      } catch (e) {
        setNote(`Couldn't copy: ${e instanceof Error ? e.message : String(e)}`);
      } finally { setBusy(false); }
    }, 0);
  };

  const missing = [...srcMap.missing.map((r) => ["source", r] as const), ...tgtMap.missing.map((r) => ["target", r] as const)];
  const loading = S.loading || T.loading;
  const failed = !engine.modelMotion && clipName ? "Copying a clip needs the 3D engine." : S.failed ? `Couldn't read ${srcAsset?.name ?? "the source"}'s skeleton.` : T.failed ? `Couldn't read ${asset.name}'s skeleton.` : null;
  const err = prepared && "error" in prepared ? prepared.error : null;
  const boneOptions = (bones: readonly { name: string }[]) => bones.filter((b) => !/_end$/i.test(b.name)).map((b) => <option key={b.name} value={b.name}>{b.name}</option>);

  return (
    <div data-testid="copy-from" style={{ border: "1px solid var(--line-soft)", borderRadius: 6, padding: "4px 6px", margin: "6px 0" }}>
      <Row label="Copy from">
        <select className="input" style={{ flex: 1 }} data-testid="copy-from-source" value={src?.id ?? ""} onChange={(e) => { setSrcId(e.target.value); setPick(null); setRange(null); setNote(null); }}>
          {sources.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <button className="icon-btn small" title="Close" onClick={() => setOpen(false)}>×</button>
      </Row>
      <Row label="Motion">
        <select className="input" style={{ flex: 1 }} data-testid="copy-from-motion" value={motionPick} onChange={(e) => { setPick(e.target.value); setRange(null); setNote(null); }}>
          {clips.map((c) => <option key={c.name} value={c.name}>{c.name} ({flicksToSeconds(c.duration).toFixed(1)} s){src?.animation?.clipName === c.name ? " · playing" : ""}</option>)}
          {hasPoses && <option value={POSES}>Its keyed poses</option>}
          {!clips.length && !hasPoses && <option value={POSES}>(nothing to copy yet)</option>}
        </select>
      </Row>
      {seconds > 0 && <>
        <Row label="Time range">
          <input className="input" type="number" step={0.1} min={0} max={seconds} style={{ width: 64 }} data-testid="copy-from-start" value={from.toFixed(2)} onChange={(e) => setRange([Math.max(0, Math.min(Number(e.target.value) || 0, to)), to])} />
          <span className="muted">to</span>
          <input className="input" type="number" step={0.1} min={0} max={seconds} style={{ width: 64 }} data-testid="copy-from-end" value={to.toFixed(2)} onChange={(e) => setRange([from, Math.max(from, Math.min(Number(e.target.value) || 0, seconds))])} />
          <span className="muted">s of {seconds.toFixed(1)}</span>
        </Row>
        <Row label="Time offset">
          <input className="input" type="number" step={0.1} style={{ width: 64 }} data-testid="copy-from-offset" value={offset} onChange={(e) => setOffset(Number(e.target.value) || 0)} />
          <span className="muted" style={{ fontSize: 11 }}>s (0 = in step with the source)</span>
        </Row>
      </>}
      <Row label="Parts">
        {(["body", "hands", "face"] as const).map((k) => (
          <label key={k} className="check"><input type="checkbox" checked={parts[k]} onChange={(e) => setParts({ ...parts, [k]: e.target.checked })} />{k[0]!.toUpperCase() + k.slice(1)}</label>
        ))}
      </Row>
      <Row label="Proportion">
        <input type="range" min={0} max={1} step={0.05} value={proportion} title="How far the body travels: by this character's leg length (100%) or by its overall height (0%)" onChange={(e) => setProportion(Number(e.target.value))} style={{ flex: 1 }} />
        <span className="muted" style={{ width: 44, textAlign: "right", fontSize: 11 }}>{Math.round(proportion * 100)}%</span>
      </Row>
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, margin: "4px 0" }}>
        <input type="checkbox" checked={inPlace} onChange={(e) => setInPlace(e.target.checked)} /> In place (turns and sway stay, travel doesn't)
      </label>

      <div style={{ display: "flex", alignItems: "center", gap: 6, margin: "6px 0" }}>
        <button className="btn ghost" data-testid="copy-from-pairs" onClick={() => setShowPairs(!showPairs)}>{showPairs ? "Hide" : "Show"} bone pairing ({rows.filter((r) => r.source && r.target).length})</button>
        {(srcAsset?.rigMap || asset.rigMap) && showPairs && <button className="btn ghost" onClick={resetPairs} title="Go back to the automatic pairing on both characters">Reset</button>}
      </div>
      {showPairs && (
        <div style={{ maxHeight: 260, overflowY: "auto", fontSize: 11, marginBottom: 6 }}>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0,0.8fr) minmax(0,1fr) minmax(0,1fr)", gap: 3, alignItems: "center" }} data-testid="copy-from-pair-table">
            <span className="muted">Part</span><span className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={src?.name}>{src?.name ?? "Source"}</span><span className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={obj.name}>{obj.name}</span>
            {rows.map((r) => {
              const lacking = r.required && (!r.source || !r.target);
              return [
                <span key={`${r.role}-l`} style={lacking ? { color: "var(--danger, #e66)" } : undefined}>{r.label}</span>,
                <select key={`${r.role}-s`} className="input" style={{ minWidth: 0 }} value={r.source ?? ""} onChange={(e) => savePair("source", r.role, e.target.value || null)}><option value="">—</option>{boneOptions(srcBones)}</select>,
                <select key={`${r.role}-t`} className="input" style={{ minWidth: 0 }} value={r.target ?? ""} onChange={(e) => savePair("target", r.role, e.target.value || null)}><option value="">—</option>{boneOptions(tgtBones)}</select>,
              ];
            })}
          </div>
          <div className="muted" style={{ marginTop: 4 }}>Changes are kept with each model and used next time.</div>
        </div>
      )}

      {missing.length > 0 && !loading && <div data-testid="copy-from-missing" style={{ color: "var(--danger, #e66)", fontSize: 11, margin: "4px 0" }}>These parts have no bone yet: {missing.map(([side, r]) => `${side === "source" ? src?.name : obj.name} ${rows.find((x) => x.role === r)?.label ?? r}`).join(", ")}. {showPairs ? "Pick one for each in the red rows below." : <button className="btn ghost" style={{ padding: "0 4px", fontSize: 11 }} onClick={() => setShowPairs(true)}>Pick them</button>}</div>}
      {(failed || err) && !loading && <div className="muted" style={{ fontSize: 11, margin: "4px 0" }}>{failed ?? err}</div>}
      <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4 }}>
        <button className="btn primary" data-testid="copy-from-bake" disabled={busy || loading || !!failed || !!err || missing.length > 0 || to - from <= 0} onClick={bake}>{busy ? "Copying…" : loading ? "Reading…" : "Bake"}</button>
        <span className="muted" style={{ fontSize: 11 }}>{busy ? "" : "Writes ordinary keys you can edit."}</span>
      </div>
      {note && <div className="muted" data-testid="copy-from-note" style={{ fontSize: 11, marginTop: 6 }}>{note}</div>}
    </div>
  );
}
