import { useEffect, useRef, useState } from "react";
import type { PlaybackStats, SourcePlayer, Flicks } from "@apex/contract";
import { formatTimecode, rationalToNumber, frameDuration } from "@apex/contract";
import { useEditor, activeSequence } from "../state/store";
import { engine, startEngineSync } from "../engine";
import { run, seekTo, addAssetToTimeline } from "../commands";
import { Icon } from "../ui/icons";
import { useElementSize } from "../ui/common";
import { sequenceDuration } from "../model/edit";
import { MaskOverlay } from "./MaskOverlay";
import { TrackOverlay } from "./TrackOverlay";

let engineReady: Promise<void> | null = null;

function ProgramView({ visible }: { visible: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [wrapRef, size] = useElementSize<HTMLDivElement>();
  const [stats, setStats] = useState<PlaybackStats | null>(null);
  const [showStats, setShowStats] = useState(() => localStorage.getItem("showStats") === "1");
  const [safe, setSafe] = useState(false);
  const seqSettings = useEditor((s) => activeSequence(s).settings);

  useEffect(() => {
    if (!canvasRef.current || engineReady) return;
    engineReady = engine.init({ programCanvas: canvasRef.current }).then(() => startEngineSync()).catch((err) => {
      useEditor.getState().toast("error", "The playback engine failed to start", String(err));
    });
  }, []);

  useEffect(() => {
    if (size.width && size.height) void engineReady?.then(() => engine.resizeProgram(size.width, size.height, window.devicePixelRatio));
  }, [size.width, size.height]);

  useEffect(() => engine.on("stats", setStats), []);
  useEffect(() => {
    const t = () => setShowStats((v) => { localStorage.setItem("showStats", v ? "0" : "1"); return !v; });
    window.addEventListener("apex:toggle-stats", t);
    return () => window.removeEventListener("apex:toggle-stats", t);
  }, []);

  // Safe-area overlay rectangle (fit sequence frame into the canvas).
  const ar = seqSettings.width / seqSettings.height;
  const fw = Math.min(size.width, size.height * ar), fh = fw / ar;
  const fx = (size.width - fw) / 2, fy = (size.height - fh) / 2;
  const target = rationalToNumber(seqSettings.fps);

  return (
    <div ref={wrapRef} className="monitor-canvas-wrap" data-viewport="program" style={{ display: visible ? "block" : "none" }}
      onDoubleClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); else void wrapRef.current?.requestFullscreen(); }}
      onContextMenu={(e) => { e.preventDefault(); setSafe((v) => !v); }}>
      <canvas ref={canvasRef} />
      <div className="monitor-overlay">
        {safe && <>
          <div className="safe-area" style={{ left: fx + fw * 0.05, top: fy + fh * 0.05, width: fw * 0.9, height: fh * 0.9 }} />
          <div className="safe-area" style={{ left: fx + fw * 0.1, top: fy + fh * 0.1, width: fw * 0.8, height: fh * 0.8 }} />
        </>}
        <MaskOverlay frame={{ fx, fy, fw, fh, seqW: seqSettings.width, seqH: seqSettings.height }} />
        <TrackOverlay frame={{ fx, fy, fw, fh, seqW: seqSettings.width, seqH: seqSettings.height }} />
        {showStats && stats && (
          <div className="stats-hud">
            <div className={stats.fps >= target * 0.97 ? "good" : "bad"}>{stats.fps.toFixed(1)} / {target.toFixed(2).replace(/\.00$/, "")} fps</div>
            <div>dropped {stats.droppedFrames}</div>
            <div>decode {stats.decodeMsAvg.toFixed(1)} ms · render {stats.renderMsAvg.toFixed(1)} ms</div>
            <div>preview {Math.round(stats.previewScale * 100)}%{stats.gpuMemoryMB ? ` · ${Math.round(stats.gpuMemoryMB)} MB VRAM` : ""}</div>
          </div>
        )}
      </div>
    </div>
  );
}

function SourceView({ visible }: { visible: boolean }) {
  const mediaId = useEditor((s) => s.sourceMediaId);
  const asset = useEditor((s) => s.project.media.find((m) => m.id === s.sourceMediaId));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [wrapRef, size] = useElementSize<HTMLDivElement>();
  const player = useRef<SourcePlayer | null>(null);
  const [t, setT] = useState<Flicks>(0);
  const [inOut, setInOut] = useState<{ in?: Flicks; out?: Flicks }>({});
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    let alive = true;
    setInOut({}); setT(0); setPlaying(false);
    if (!mediaId || !canvasRef.current) return;
    void engineReady?.then(() => engine.openSource(canvasRef.current!, mediaId)).then((p) => {
      if (!p) return;
      if (!alive) { p.dispose(); return; }
      player.current = p;
      p.onTime(setT);
      if (wrapRef.current) p.resize(wrapRef.current.clientWidth, wrapRef.current.clientHeight, devicePixelRatio);
    }).catch((err) => useEditor.getState().toast("error", "Can't open in source monitor", String(err)));
    return () => { alive = false; player.current?.dispose(); player.current = null; };
  }, [mediaId, wrapRef]);

  useEffect(() => { player.current?.resize(size.width, size.height, devicePixelRatio); }, [size.width, size.height]);
  useEffect(() => { if (!visible) { player.current?.pause(); setPlaying(false); } }, [visible]);

  const fps = asset?.video?.fps ?? { num: 30, den: 1 };
  const toggle = () => { if (!player.current) return; if (playing) player.current.pause(); else player.current.play(); setPlaying(!playing); };
  const insert = (mode: "insert" | "overwrite") => {
    if (!asset) return;
    const start = inOut.in ?? 0;
    const end = inOut.out ?? asset.duration;
    const st = useEditor.getState();
    addAssetToTimeline(asset, st.playhead, 0, 0, mode);
    // Apply source in/out to the clips we just placed.
    const ids = useEditor.getState().selectedClips;
    useEditor.getState().apply("Set source range", (d) => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
      for (const tr of [...q.videoTracks, ...q.audioTracks]) for (const c of tr.clips) if (ids.includes(c.id) && c.type === "media") {
        const oldDur = c.duration;
        c.sourceIn = start; c.duration = Math.max(frameDuration(fps), end - start);
        if (mode === "insert") for (const o of tr.clips) if (o.start >= c.start + oldDur && o.id !== c.id) o.start += c.duration - oldDur;
      }
    });
  };

  // Local keys while the source tab is visible.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "i" && !e.ctrlKey) { setInOut((v) => ({ ...v, in: t })); e.stopImmediatePropagation(); e.preventDefault(); }
      else if (e.key === "o" && !e.ctrlKey) { setInOut((v) => ({ ...v, out: t })); e.stopImmediatePropagation(); e.preventDefault(); }
      else if (e.key === " ") { toggle(); e.stopImmediatePropagation(); e.preventDefault(); }
      else if (e.key === ",") { insert("insert"); e.stopImmediatePropagation(); }
      else if (e.key === ".") { insert("overwrite"); e.stopImmediatePropagation(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return (
    <div style={{ display: visible ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div ref={wrapRef} className="monitor-canvas-wrap" data-viewport="source">
        <canvas ref={canvasRef} />
        {!asset && <div className="empty-state" style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>Double-click a clip in the Media panel to preview it here.</div>}
      </div>
      <div className="transport">
        <span className="timecode">{formatTimecode(t, fps)}</span>
        <span className="spacer" />
        <button className="icon-btn" title="Mark In (I)" onClick={() => setInOut((v) => ({ ...v, in: t }))}>{"{"}</button>
        <button className="icon-btn play" title="Play (Space)" onClick={toggle}><Icon name={playing ? "pause" : "play"} /></button>
        <button className="icon-btn" title="Mark Out (O)" onClick={() => setInOut((v) => ({ ...v, out: t }))}>{"}"}</button>
        <span className="spacer" />
        <button className="btn" disabled={!asset} title="Insert (,)" onClick={() => insert("insert")}>Insert</button>
        <button className="btn" disabled={!asset} title="Overwrite (.)" onClick={() => insert("overwrite")}>Overwrite</button>
        <span className="muted" style={{ marginLeft: 6 }}>{inOut.in !== undefined || inOut.out !== undefined ? `${formatTimecode(inOut.in ?? 0, fps)} → ${formatTimecode(inOut.out ?? asset?.duration ?? 0, fps)}` : ""}</span>
      </div>
    </div>
  );
}

export function Monitor() {
  const tab = useEditor((s) => s.monitorTab);
  const set = useEditor((s) => s.set);
  const playhead = useEditor((s) => s.playhead);
  const playing = useEditor((s) => s.playing);
  const seq = useEditor(activeSequence);
  const sourceName = useEditor((s) => s.project.media.find((m) => m.id === s.sourceMediaId)?.name);
  const [quality, setQuality] = useState<"auto" | "full" | "half" | "quarter">(() => (localStorage.getItem("previewQuality") as "auto") ?? "auto");
  const [loop, setLoop] = useState(false);
  const [vol, setVol] = useState(1);
  const dur = sequenceDuration(seq);

  useEffect(() => { void engineReady?.then(() => engine.setPreviewQuality(quality)); localStorage.setItem("previewQuality", quality); }, [quality]);
  // HDR preview: only meaningful for PQ/HLG sequences on a display running in HDR.
  const hdrSeq = seq.settings.colorSpace === "rec2020-pq" || seq.settings.colorSpace === "rec2020-hlg";
  const hdrDisplay = useHdrDisplay();
  const [hdrWanted, setHdrWanted] = useState(() => localStorage.getItem("hdrPreview") !== "off");
  const [hdrOn, setHdrOn] = useState(false);
  useEffect(() => {
    localStorage.setItem("hdrPreview", hdrWanted ? "on" : "off");
    void engineReady?.then(() => setHdrOn(engine.setHdrPreview?.(hdrWanted && hdrSeq && hdrDisplay) ?? false));
  }, [hdrWanted, hdrSeq, hdrDisplay]);
  useEffect(() => {
    void engineReady?.then(() => engine.setLoop(loop ? { start: seq.inPoint ?? 0, end: seq.outPoint ?? dur } : null));
  }, [loop, seq.inPoint, seq.outPoint, dur]);
  useEffect(() => { void engineReady?.then(() => engine.setMasterVolume(vol)); }, [vol]);

  return (
    <div className="monitor">
      <div className="panel-head">
        <div className="panel-tabs">
          <button className={`panel-tab ${tab === "program" ? "active" : ""}`} onClick={() => set({ monitorTab: "program" })}>Program</button>
          <button className={`panel-tab ${tab === "source" ? "active" : ""}`} onClick={() => set({ monitorTab: "source" })}>Source{sourceName ? `: ${sourceName}` : ""}</button>
        </div>
        <span className="spacer" />
        {tab === "program" && <>
          <span className="muted">{seq.settings.width}×{seq.settings.height} · {rationalToNumber(seq.settings.fps).toFixed(2).replace(/\.00$/, "")} fps</span>
          {hdrSeq && (
            <button className={`btn small hdr-toggle ${hdrOn ? "active" : ""}`} onClick={() => setHdrWanted(!hdrWanted)}
              title={!hdrDisplay ? "This display isn't in HDR mode, so the HDR sequence is tone-mapped to SDR. Turn on HDR in your display settings to preview highlights."
                : hdrOn ? "Showing HDR highlights on this display. Click to preview the SDR tone-mapped version instead."
                : hdrWanted ? "HDR preview needs the WebGPU renderer, so the sequence is tone-mapped to SDR." : "Showing the SDR tone-mapped version. Click to preview in HDR."}>
              {hdrOn ? "HDR" : "SDR"}
            </button>
          )}
          <select className="input" value={quality} onChange={(e) => setQuality(e.target.value as typeof quality)} title="Preview resolution">
            <option value="auto">Auto</option><option value="full">Full</option><option value="half">1/2</option><option value="quarter">1/4</option>
          </select>
        </>}
      </div>
      <ProgramView visible={tab === "program"} />
      <SourceView visible={tab === "source"} />
      {tab === "program" && (
        <div className="transport">
          <span className="timecode big">{formatTimecode(playhead, seq.settings.fps)}</span>
          <span className="spacer" />
          <button className="icon-btn" title="Go to start (Home)" onClick={() => void seekTo(0)}><Icon name="toStart" /></button>
          <button className="icon-btn" title="Previous frame (←)" onClick={() => run("transport.prevFrame")}><Icon name="stepBack" /></button>
          <button className="icon-btn play" title="Play / Pause (Space)" onClick={() => run("transport.play")}><Icon name={playing ? "pause" : "play"} /></button>
          <button className="icon-btn" title="Next frame (→)" onClick={() => run("transport.nextFrame")}><Icon name="stepFwd" /></button>
          <button className="icon-btn" title="Go to end (End)" onClick={() => run("transport.end")}><Icon name="toEnd" /></button>
          <button className={`icon-btn ${loop ? "active" : ""}`} title="Loop In/Out" onClick={() => setLoop(!loop)}><Icon name="loop" /></button>
          <span className="spacer" />
          <Icon name="speaker" size={14} />
          <input type="range" min={0} max={1.5} step={0.01} value={vol} onChange={(e) => setVol(Number(e.target.value))} style={{ width: 70 }} title="Preview volume" />
          <span className="timecode muted" style={{ minWidth: 110, textAlign: "right" }}>{formatTimecode(dur, seq.settings.fps)}</span>
        </div>
      )}
    </div>
  );
}

/** Whether the window's display is currently showing HDR (CSS dynamic-range media query). */
function useHdrDisplay(): boolean {
  const q = typeof matchMedia === "function" ? matchMedia("(dynamic-range: high)") : null;
  const [hdr, setHdr] = useState(() => !!q?.matches);
  useEffect(() => {
    if (!q) return;
    const on = () => setHdr(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return hdr;
}
