/**
 * Motion capture review window (Inspector → Animation → Capture from video…): video with the
 * tracked skeleton on the left, the solved body on the right, one scrubber under both, and the
 * settings that shape the solve. Tracking runs once per video and range; every setting after
 * that only re-solves. Apply bakes the result onto the character, as a new take by default.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { DepthModel, MediaAsset, MocapEngineState, MocapPart, ModelObject, PoseTrack } from "@apex/contract";
import { flicksToSeconds, POSE_CONNECTIONS, secondsToFlicks } from "@apex/contract";
import { useEditor } from "../../state/store";
import { engine } from "../../engine";
import { Modal } from "../../ui/common";
import { Row } from "./props";
import { useMotion } from "./CopyMotionRows";
import { applyCapture, bakeCapture, DEFAULT_CAPTURE, solveCapture, type CaptureSettings } from "../../model/mocap-capture";

type Apply = (label: string, fn: (o: ModelObject) => void) => void;
const MB = (b: number) => `${Math.round(b / 1e6)} MB`;
const msg = (e: unknown) => { const m = (e instanceof Error ? e.message : String(e)).trim(); return /[.!?]$/.test(m) ? m : `${m}.`; };

export function CaptureWindow({ obj, asset, apply, onClose }: { obj: ModelObject; asset: MediaAsset; apply: Apply; onClose: () => void }) {
  const media = useEditor((s) => s.project.media);
  const sceneTime = useEditor((s) => s.sceneTime);
  const videos = useMemo(() => media.filter((m) => m.kind === "video" && !m.offline), [media]);
  const [videoId, setVideoId] = useState<string | null>(videos[0]?.id ?? null);
  const video = videos.find((v) => v.id === videoId);
  const mocap = engine.mocap;
  const T = useMotion(asset, null);

  const [eng, setEng] = useState<MocapEngineState | null>(null);
  const [dl, setDl] = useState<number | null>(null);
  const [track, setTrack] = useState<PoseTrack | null>(null);
  const [prog, setProg] = useState<{ frac: number; fps: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [s, setS] = useState<CaptureSettings>(DEFAULT_CAPTURE);
  const [frame, setFrame] = useState(0);
  const [part, setPart] = useState<MocapPart>("arms");
  const [partSmooth, setPartSmooth] = useState(0.8);
  const [asTake, setAsTake] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [engErr, setEngErr] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    void mocap?.status().then((st) => { setEng(st); setEngErr(null); })
      .catch((e) => { setEng(null); setEngErr(`Couldn't check the tracking engine (${e instanceof Error ? e.message : String(e)}). Close this window and open it again; if it keeps happening, restart Apex Edit.`); });
  }, [mocap]);
  useEffect(() => () => abort.current?.abort(), []);

  const fps = video?.video ? video.video.fps.num / video.video.fps.den : 30;
  const seconds = video ? flicksToSeconds(video.duration) : 0;
  const n = track?.frames.length ?? 0;
  const [a, b] = s.range ?? [0, Math.max(0, n - 1)];

  // Apex Edit's depth model (shipped with the app) sharpens how far toward or away from the camera each limb points.
  const [depth, setDepth] = useState<DepthModel | null>(null);
  useEffect(() => { void mocap?.depthModel?.().then(setDepth).catch(() => setDepth(null)); }, [mocap]);
  const res = useMemo(() => {
    if (!track) return null;
    try { return solveCapture(track, depth ? { ...s, depthModel: depth } : s); }
    catch (e) { return { error: `Couldn't solve this take (${e instanceof Error ? e.message : String(e)}). Try a shorter trim, or Track again.` }; }
  }, [track, s, depth]);
  const solved = res && !("error" in res) ? res : null;
  const rigNote = T.failed ? `Couldn't read ${asset.name}'s skeleton, so the capture can't go on it. Try Add mannequin, or a character with a humanoid skeleton.` : null;
  const canApply = !!solved && !!T.motion;

  // Space plays the scrubber at the video's own speed, looping inside the trim.
  useEffect(() => {
    if (!playing || !track || n < 2) return;
    let raf = 0, last = performance.now(), acc = 0;
    const tick = (now: number) => {
      acc += ((now - last) / 1000) * track.fps; last = now;
      const step = Math.floor(acc);
      if (step > 0) { acc -= step; setFrame((f) => { const lo = s.range?.[0] ?? 0, hi = s.range?.[1] ?? n - 1; const nf = f + step; return nf > hi || nf < lo ? lo : nf; }); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, track, n, s.range]);
  useEffect(() => { if (!track) setPlaying(false); }, [track]);

  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const download = async () => {
    if (!mocap) return;
    setDl(0); setNote(null);
    try { await mocap.install((r, t) => { if (live.current) setDl(t ? r / t : 0); }); if (live.current) setEng(await mocap.status()); }
    catch (e) { if (live.current) setNote(`The download didn't finish (${e instanceof Error ? e.message : String(e)}). Check the internet connection, then click Download engine again; it picks up where it can.`); }
    finally { if (live.current) setDl(null); }
  };
  const runTrack = async () => {
    if (!mocap || !video) return;
    abort.current?.abort(); const ac = new AbortController(); abort.current = ac;
    setTrack(null); setProg({ frac: 0, fps: 0 }); setNote(null); setS((x) => { const { range: _r, person: _p, reruns: _q, ...rest } = x; void _r; void _p; void _q; return rest as CaptureSettings; });
    try {
      const t = await mocap.track(video.id, { start: 0, end: seconds, fps, signal: ac.signal, onProgress: (frac, f) => setProg({ frac, fps: f }) });
      setTrack(t); setFrame(0);
    } catch (e) {
      if (ac.signal.aborted) { if (abort.current === ac) setNote("Tracking stopped. Click Track to start again."); }
      else setNote(`Tracking didn't finish: ${msg(e)} Try Track again, or pick a shorter or brighter video.`);
    }
    finally { if (abort.current === ac) setProg(null); }
  };
  const bake = (take: boolean) => {
    if (!solved || !T.motion) { setNote(rigNote ?? (track ? "Nothing to apply yet: fix the problem shown above first." : "Track a video first, then Apply.")); return; }
    let r: ReturnType<typeof bakeCapture>;
    try { r = bakeCapture(solved, video?.name ?? "Capture", { asset, motion: T.motion }, sceneTime, s); 
    } catch (e) { setNote(`Couldn't put the capture on ${obj.name}: ${msg(e)} Try Add mannequin and capture onto that, then Copy from… to this character.`); return; }
    if ("error" in r) { setNote(r.error); return; }
    apply(take ? "Capture from video (new take)" : "Capture from video", (o) => applyCapture(o, r, take));
    setNote(`Put ${flicksToSeconds(r.end - r.start).toFixed(1)} s on ${r.bones} bones from ${flicksToSeconds(r.start).toFixed(2)} s${take ? ", as a new take; the earlier animation is kept as a take you can switch back to" : ""}.${r.warnings.length ? ` ${r.warnings.join(" ")}` : ""}`);
  };

  // Keys: Space plays or pauses the scrubber, Enter applies (Esc closes via the Modal). Typing in a field is left alone.
  const keys = useRef({ bake, asTake, canApply, hasTrack: !!track });
  keys.current = { bake, asTake, canApply, hasTrack: !!track };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === "TEXTAREA" || t.tagName === "SELECT" || (t.tagName === "INPUT" && !["range", "checkbox", "radio", "button"].includes((t as HTMLInputElement).type)) || t.isContentEditable);
      if (e.key === " " && !typing) { e.preventDefault(); e.stopPropagation(); if (keys.current.hasTrack) setPlaying((p) => !p); }
      else if (e.key === "Enter" && !typing && !(t && t.tagName === "BUTTON")) { e.preventDefault(); e.stopPropagation(); keys.current.bake(keys.current.asTake); }
      else if (!typing && !e.ctrlKey && !e.metaKey && e.key.length === 1) e.stopPropagation(); // keep editor shortcuts out of the window
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Which result frame the scrubber shows (the solve starts at the trim's first frame).
  const resFrame = solved ? Math.max(0, Math.min(solved.frames.length - 1, frame - solved.range[0])) : 0;
  const poses = track?.frames[frame]?.poses ?? [];

  return (
    <Modal title="Capture from video" onClose={onClose} width={Math.min(860, Math.max(360, window.innerWidth - 40))}
      footer={<>
        <label className="check" title="Keep what the character has now as a take you can switch back to"><input type="checkbox" checked={asTake} onChange={(e) => setAsTake(e.target.checked)} />Add as a new take</label>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={onClose}>Close</button>
        <span className="muted" style={{ fontSize: 11 }} title="Space plays or pauses, Enter applies, Esc closes">Space · Enter · Esc</span>
        <button className="btn primary" data-testid="capture-apply" disabled={!canApply} title={canApply ? "Enter" : rigNote ?? "Track a video first"} onClick={() => bake(asTake)}>{asTake ? "Apply as new take" : "Apply"}</button>
      </>}>
      {!mocap && <div className="muted">Motion capture needs the desktop app's engine. Open this project in the Apex Edit desktop app to capture.</div>}
      {engErr && <div className="muted" data-testid="capture-engine-error">{engErr}</div>}
      {rigNote && <div className="muted" data-testid="capture-rig-error" style={{ fontSize: 11 }}>{rigNote}</div>}
      {mocap && eng && !eng.installed && (
        <div style={{ margin: "4px 0 10px" }}>
          <div>Motion capture uses a tracking engine that's downloaded once ({MB(eng.downloadBytes)}), then works offline.</div>
          <button className="btn primary" style={{ marginTop: 6 }} data-testid="capture-download" disabled={dl !== null} onClick={() => void download()}>{dl !== null ? `Downloading… ${Math.round(dl * 100)}%` : "Download engine"}</button>
          {dl !== null && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>You can close this window; the download carries on and the engine is ready next time you open it.</div>}
        </div>
      )}
      <Row label="Video">
        <select className="input" style={{ flex: 1 }} data-testid="capture-video" value={videoId ?? ""} onChange={(e) => { abort.current?.abort(); abort.current = null; setProg(null); setVideoId(e.target.value); setTrack(null); setFrame(0); setNote(null); }}>
          {videos.map((v) => <option key={v.id} value={v.id}>{v.name} ({flicksToSeconds(v.duration).toFixed(1)} s)</option>)}
          {!videos.length && <option value="">No videos yet</option>}
        </select>
        <button className="btn" data-testid="capture-track" disabled={!video || !eng?.installed || !!prog} onClick={() => void runTrack()}>{track ? "Track again" : "Track"}</button>
        {prog && <button className="btn ghost" data-testid="capture-stop" onClick={() => abort.current?.abort()}>Stop</button>}
      </Row>
      {!videos.length && <div className="muted" style={{ fontSize: 11 }}>Import a video of yourself (File → Import), whole body in the picture, then come back here.</div>}
      {video?.video && (video.video.height >= 2000 || fps > 40) && !track && !prog && <div className="muted" style={{ fontSize: 11 }}>{video.video.width}×{video.video.height} at {fps.toFixed(fps % 1 ? 2 : 0)} fps: tracking reads every frame, so this takes about {Math.ceil((seconds * fps) / 600)} min on a typical computer. Trim the clip on the timeline first if you only need part of it.</div>}
      {prog && <div className="muted" data-testid="capture-progress" style={{ fontSize: 11 }}>Tracking {Math.round(prog.frac * 100)}% · {prog.fps.toFixed(1)} frames a second on this computer{prog.fps > 0 ? ` · about ${Math.max(1, Math.round(((1 - prog.frac) * seconds * fps) / prog.fps))} s left` : ""}</div>}
      {track && !prog && track.speed && <div className="muted" style={{ fontSize: 11 }}>Tracked {n} frames at {track.speed.fps.toFixed(1)} frames a second ({track.speed.device}).</div>}

      {track && <>
        <div style={{ display: "flex", gap: 8, margin: "8px 0 4px", flexWrap: "wrap" }}>
          <VideoView mediaId={video!.id} track={track} frame={frame} person={s.person?.index ?? 0} />
          <BodyView res={solved} frame={resFrame} />
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <button className="icon-btn small" data-testid="capture-play" title={playing ? "Pause (Space)" : "Play (Space)"} onClick={() => setPlaying(!playing)}>{playing ? "❚❚" : "▶"}</button>
        <input type="range" style={{ flex: 1 }} min={0} max={Math.max(0, n - 1)} value={frame} data-testid="capture-scrub" onChange={(e) => { setPlaying(false); setFrame(Number(e.target.value)); }} />
        </div>
        <ConfidenceStrip res={solved} n={n} frame={frame} />
        <div className="muted" style={{ fontSize: 11, display: "flex", gap: 10, flexWrap: "wrap" }}>
          <span>{(frame / track.fps).toFixed(2)} s</span>
          {solved && <span>{solved.plants.length} foot plants · floor from {solved.level === "floor" || solved.level === "line" ? "your feet" : solved.level === "standing" ? "standing straight" : "the camera taken as level"}</span>}
        </div>

        <Row label="Trim">
          <input className="input" type="number" step={0.1} min={0} style={{ width: 64 }} value={(a / track.fps).toFixed(2)} onChange={(e) => setS({ ...s, range: [Math.max(0, Math.min(b - 1, Math.round(Number(e.target.value) * track.fps))), b] })} />
          <span className="muted">to</span>
          <input className="input" type="number" step={0.1} min={0} style={{ width: 64 }} value={(b / track.fps).toFixed(2)} onChange={(e) => setS({ ...s, range: [a, Math.min(n - 1, Math.max(a + 1, Math.round(Number(e.target.value) * track.fps)))] })} />
          <button className="btn ghost" title="Start the take here" onClick={() => setS({ ...s, range: [Math.min(frame, b - 1), b] })}>Start here</button>
          <button className="btn ghost" title="End the take here" onClick={() => setS({ ...s, range: [a, Math.max(frame, a + 1)] })}>End here</button>
        </Row>
        {poses.length > 1 && <Row label="Person">
          {poses.map((_p, i) => <button key={i} className={`btn ${s.person?.index === i || (!s.person && i === 0) ? "primary" : "ghost"}`} onClick={() => setS({ ...s, person: { frame, index: i } })}>Person {i + 1}</button>)}
          <span className="muted" style={{ fontSize: 11 }}>Picked in this frame, followed through the take</span>
        </Row>}
        <Row label="Smoothing">
          <input type="range" min={0} max={1} step={0.05} value={s.smoothing ?? 0.5} style={{ flex: 1 }} onChange={(e) => setS({ ...s, smoothing: Number(e.target.value) })} />
          <span className="muted" style={{ width: 70, fontSize: 11 }}>{(s.smoothing ?? 0.5) < 0.3 ? "Snappy" : (s.smoothing ?? 0.5) > 0.7 ? "Smooth" : "Balanced"}</span>
        </Row>
        <Row label="Lock feet">
          <input type="checkbox" checked={s.lockFeet !== false} onChange={(e) => setS({ ...s, lockFeet: e.target.checked })} />
          <input type="range" min={0} max={1} step={0.05} disabled={s.lockFeet === false} value={s.footSensitivity ?? 0.5} style={{ flex: 1 }} title="How readily a foot counts as planted" onChange={(e) => setS({ ...s, footSensitivity: Number(e.target.value) })} />
          <span className="muted" style={{ width: 70, fontSize: 11 }}>Sensitivity</span>
        </Row>
        <Row label="Travel">
          <label className="check"><input type="radio" checked={!s.inPlace} onChange={() => setS({ ...s, inPlace: false })} />Moving</label>
          <label className="check"><input type="radio" checked={!!s.inPlace} onChange={() => setS({ ...s, inPlace: true })} />In place</label>
          <label className="check" title="Scale your stride to the character's legs"><input type="checkbox" checked={s.heightMatch !== false} onChange={(e) => setS({ ...s, heightMatch: e.target.checked })} />Height match</label>
        </Row>
        <Row label="Facing">
          <input type="range" min={-180} max={180} step={5} value={s.facing ?? 0} style={{ flex: 1 }} title="Turns the motion: for takes filmed at an angle" onChange={(e) => setS({ ...s, facing: Number(e.target.value) })} />
          <span className="muted" style={{ width: 70, fontSize: 11 }}>{s.facing ?? 0}°</span>
        </Row>
        <Row label="Keys">
          <select className="input" value={s.keyRate} onChange={(e) => setS({ ...s, keyRate: e.target.value as CaptureSettings["keyRate"] })}>
            <option value="reduced">Only keys that matter</option>
            <option value="every">Every frame</option>
          </select>
        </Row>
        <Row label="Re-run part">
          <select className="input" value={part} onChange={(e) => setPart(e.target.value as MocapPart)}>
            <option value="arms">Arms</option><option value="legs">Legs</option>
          </select>
          <input type="range" min={0} max={1} step={0.05} value={partSmooth} style={{ width: 90 }} title="Smoothing for that part" onChange={(e) => setPartSmooth(Number(e.target.value))} />
          <button className="btn ghost" title="Re-solve that part over the trimmed range with its own smoothing" onClick={() => setS({ ...s, reruns: [...(s.reruns ?? []).filter((r) => r.part !== part), { part, from: a, to: b, smoothing: partSmooth }] })}>Re-run</button>
          {!!s.reruns?.length && <button className="btn ghost" onClick={() => { const { reruns: _r, ...rest } = s; void _r; setS(rest as CaptureSettings); }}>Clear ({s.reruns.length})</button>}
        </Row>
        <Row label="Hands, face"><span className="muted" style={{ fontSize: 11 }}>Coming in the next stage</span></Row>
      </>}
      {res && "error" in res && <div className="muted" style={{ fontSize: 11 }}>{res.error}</div>}
      {solved?.warnings.length ? <div className="muted" style={{ fontSize: 11 }}>{solved.warnings.join(" ")}</div> : null}
      {note && <div className="muted" data-testid="capture-note" style={{ fontSize: 11, marginTop: 6 }}>{note}</div>}
    </Modal>
  );
}

/** The video frame with the tracked points drawn on it. */
function VideoView({ mediaId, track, frame, person }: { mediaId: string; track: PoseTrack; frame: number; person: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const want = useRef(0);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const id = ++want.current;
    void engine.getSourceFrame(mediaId, secondsToFlicks(track.start + frame / track.fps), { maxHeight: 360 }).then((bmp) => {
      if (id !== want.current) { bmp.close(); return; }
      setBad(false);
      const g = c.getContext("2d")!; c.width = 416; c.height = Math.round((416 * bmp.height) / bmp.width);
      g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
      track.frames[frame]?.poses.forEach((p, k) => {
        g.strokeStyle = k === person ? "#ff4040" : "rgba(255,255,255,0.5)"; g.lineWidth = 2;
        for (const [i, j] of POSE_CONNECTIONS) {
          if (p.vis[i]! < 0.3 || p.vis[j]! < 0.3) continue;
          g.beginPath(); g.moveTo(p.image[i * 3]! * c.width, p.image[i * 3 + 1]! * c.height); g.lineTo(p.image[j * 3]! * c.width, p.image[j * 3 + 1]! * c.height); g.stroke();
        }
      });
    }).catch(() => { if (id === want.current) setBad(true); });
  }, [mediaId, track, frame, person]);
  return (
    <div style={{ flex: "1 1 300px", minWidth: 0, position: "relative" }}>
      <canvas ref={ref} width={416} height={234} style={{ width: "100%", background: "#000", borderRadius: 6, display: "block" }} />
      {bad && <div className="muted" style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", fontSize: 11, textAlign: "center", padding: 8 }}>This frame couldn't be shown. The tracking is fine; scrub to another frame.</div>}
    </div>
  );
}

/** The solved body on the mannequin, seen at three-quarters with the floor and planted feet. */
function BodyView({ res, frame }: { res: import("@apex/contract").MocapResult | null; frame: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return; const g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height); g.fillStyle = "#1b1d22"; g.fillRect(0, 0, c.width, c.height);
    if (!res) return;
    const J = res.clip.joints[frame]; if (!J) return;
    const idx = new Map(res.clip.bones.map((n, i) => [n, i] as const));
    const hips = J[idx.get("Hips") ?? 0]!;
    const yaw = -0.6, cy = Math.cos(yaw), sy = Math.sin(yaw), sc = c.height / 2.3;
    const pr = (v: readonly number[]) => { const x = v[0]! - hips[0]!, z = v[2]! - hips[2]!; return [c.width / 2 + (x * cy + z * sy) * sc, c.height - 14 - v[1]! * sc] as const; };
    g.strokeStyle = "#444"; g.beginPath(); g.moveTo(0, c.height - 14); g.lineTo(c.width, c.height - 14); g.stroke();
    const planted = new Set(res.plants.filter((p) => frame >= p.start && frame <= p.end).map((p) => p.side));
    for (const bn of res.bones) {
      if (!bn.parent || /Hand.+\d|Eye|_End/.test(bn.name)) continue;
      const i = idx.get(bn.name), j = idx.get(bn.parent); if (i === undefined || j === undefined) continue;
      const foot = /^(Left|Right)(Foot|ToeBase)$/.test(bn.name) && planted.has(bn.name.startsWith("Left") ? "L" : "R");
      g.strokeStyle = foot ? "#ffb020" : "#5aa0ff"; g.lineWidth = 3;
      const p0 = pr(J[j]!), p1 = pr(J[i]!); g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.stroke();
    }
  }, [res, frame]);
  return <canvas ref={ref} width={416} height={234} style={{ flex: "1 1 300px", minWidth: 0, width: "100%", borderRadius: 6 }} />;
}

/** How sure the tracker was along the take (green sure, red unsure), with the playhead. */
function ConfidenceStrip({ res, n, frame }: { res: import("@apex/contract").MocapResult | null; n: number; frame: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c || !n) return; const g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height);
    if (res) {
      const C = res.confidence; const off = res.range[0];
      for (let t = 0; t < C.found.length; t++) {
        const v = C.found[t] ? Math.min(C.torso[t]!, C.armL[t]!, C.armR[t]!, C.legL[t]!, C.legR[t]!) : 0;
        g.fillStyle = `hsl(${Math.round(v * 120)}, 70%, 45%)`;
        g.fillRect(((t + off) / n) * c.width, 0, Math.ceil(c.width / n) + 1, c.height);
      }
    }
    g.fillStyle = "#fff"; g.fillRect((frame / n) * c.width - 1, 0, 2, c.height);
  }, [res, n, frame]);
  return <canvas ref={ref} width={840} height={8} title="How sure the tracker was: green sure, red unsure" style={{ width: "100%", height: 8, borderRadius: 3 }} />;
}
