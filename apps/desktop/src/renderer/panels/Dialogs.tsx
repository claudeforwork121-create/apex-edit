import { useEffect, useMemo, useRef, useState } from "react";
import { AskApexDialog } from "./AskApex";
import type { ExportJob, ExportProgress, ExportHandle, SequenceSettings, EncoderInfo } from "@apex/contract";
import { COMMON_FRAME_RATES, formatTimecode, rationalToNumber, flicksToSeconds } from "@apex/contract";
import { useEditor, activeSequence } from "../state/store";
import { engine } from "../engine";
import { Modal } from "../ui/common";
import { SHORTCUTS, shortcutFor, formatCombo } from "../shortcuts";
import { COMMANDS } from "../commands";
import { sequenceDuration, setClipSpeed, findClip } from "../model/edit";

/* ---------------- Export ---------------- */

const encoderCodec = (id: string): EncoderInfo["codec"] =>
  /hevc|265/.test(id) ? "hevc" : /av1/.test(id) ? "av1" : /prores/.test(id) ? "prores" : /dnx/.test(id) ? "dnxhr" : /vp9/.test(id) ? "vp9" : "h264";

type VideoJob = NonNullable<ExportJob["video"]>;
type AudioJob = NonNullable<ExportJob["audio"]>;

function ExportDialog() {
  const close = () => useEditor.getState().openDialog("export", false);
  const seq = useEditor(activeSequence);
  const presets = useMemo(() => engine.listExportPresets(), []);
  const caps = useMemo(() => engine.getCapabilities(), []);
  const encoders: EncoderInfo[] = caps.encoders.length ? caps.encoders : [
    { id: "hevc_nvenc", label: "HEVC (NVIDIA NVENC)", codec: "hevc", hardware: true, containers: ["mp4", "mov", "mkv"], maxWidth: 8192, maxHeight: 8192, maxFps: 240, tenBit: true, alpha: false },
    { id: "h264_nvenc", label: "H.264 (NVIDIA NVENC)", codec: "h264", hardware: true, containers: ["mp4", "mov", "mkv"], maxWidth: 4096, maxHeight: 4096, maxFps: 240, tenBit: false, alpha: false },
    { id: "av1_nvenc", label: "AV1 (NVIDIA NVENC)", codec: "av1", hardware: true, containers: ["mp4", "mkv", "webm"], maxWidth: 8192, maxHeight: 8192, maxFps: 240, tenBit: true, alpha: false },
    { id: "prores_ks", label: "Apple ProRes", codec: "prores", hardware: false, containers: ["mov"], maxWidth: 8192, maxHeight: 8192, maxFps: 240, tenBit: true, alpha: true },
    { id: "libx264", label: "H.264 (CPU, x264)", codec: "h264", hardware: false, containers: ["mp4", "mov", "mkv"], maxWidth: 8192, maxHeight: 8192, maxFps: 240, tenBit: true, alpha: false },
  ];
  const dur = sequenceDuration(seq);
  const [presetId, setPresetId] = useState(presets[0]?.id ?? "custom");
  const initial = presets[0]?.job;
  const [video, setVideo] = useState<VideoJob>(() => ({
    ...(initial?.video ?? { encoderId: encoders[0]!.id, container: "mp4", rateControl: { mode: "vbr", bitrateKbps: 100000 }, tenBit: false, preset: "quality", keyframeIntervalSec: 1, colorSpace: "rec709" }),
    width: seq.settings.width, height: seq.settings.height, fps: seq.settings.fps,
  } as VideoJob));
  const [audio, setAudio] = useState<AudioJob>(initial?.audio ?? { codec: "aac", bitrateKbps: 320, sampleRate: 48000, channels: 2 });
  const [range, setRange] = useState<"all" | "inout">(seq.inPoint !== undefined || seq.outPoint !== undefined ? "inout" : "all");
  const [path, setPath] = useState("");
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<{ outputPath: string; sizeBytes: number; durationSec: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const handle = useRef<ExportHandle | null>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const t0 = useRef(0);

  const encoder = encoders.find((e) => e.id === video.encoderId) ?? encoders[0]!;
  // Presets name the ideal encoder (e.g. NVENC). If this machine doesn't have it, show and
  // use the best available one for the same codec, so the dialog matches what gets encoded.
  useEffect(() => {
    if (encoders.some((e) => e.id === video.encoderId)) return;
    const wanted = encoderCodec(video.encoderId);
    const sameCodec = encoders.filter((e) => e.codec === wanted);
    const pick = sameCodec.find((e) => e.hardware) ?? sameCodec[0] ?? encoders.find((e) => e.hardware) ?? encoders[0];
    if (pick) setVideo((v) => ({ ...v, encoderId: pick.id, container: pick.containers.includes(v.container) ? v.container : pick.containers[0]!, tenBit: v.tenBit && pick.tenBit }));
  }, [video.encoderId, encoders]);
  const start = range === "inout" ? seq.inPoint ?? 0 : 0;
  const end = range === "inout" ? seq.outPoint ?? dur : dur;
  const estMB = video.rateControl.mode === "cq" ? null : ((video.rateControl.bitrateKbps + audio.bitrateKbps) * flicksToSeconds(end - start)) / 8 / 1000;

  useEffect(() => {
    void (async () => {
      const base = useEditor.getState().projectPath?.replace(/[\\/][^\\/]*$/, "") ?? await window.apex.getDefaultExportDir();
      setPath(await window.apex.pathResolve(base, `${seq.name}.${video.container}`));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyPreset = (id: string) => {
    setPresetId(id);
    const p = presets.find((x) => x.id === id); if (!p) return;
    if (p.job.video) setVideo({ ...p.job.video });
    if (p.job.audio) setAudio({ ...p.job.audio });
    setPath((old) => old.replace(/\.[a-z0-9]+$/i, `.${p.job.video?.container ?? "mp4"}`));
  };

  const browse = async () => {
    const p = await window.apex.saveFileDialog({ title: "Export to", defaultPath: path, filters: [{ name: video.container.toUpperCase(), extensions: [video.container] }] });
    if (p) setPath(p);
  };

  const startExport = async () => {
    setError(null); setResult(null);
    if (!path) { await browse(); return; }
    if (end <= start) { setError("The export range is empty. Put some clips on the timeline first."); return; }
    if (await window.apex.fileExists(path) && !window.confirm(`${path.split(/[\\/]/).pop()} already exists. Replace it?`)) return;
    const job: ExportJob = { sequenceId: seq.id, outputPath: path, range: { start, end }, video, audio, useProxies: false, temporalSamples: 1 };
    t0.current = performance.now();
    setProgress({ framesDone: 0, framesTotal: 1, fps: 0, etaSec: 0, phase: "preparing" });
    try {
      handle.current = engine.startExport(job, (p) => {
        setProgress(p);
        if (p.preview && previewRef.current) {
          const c = previewRef.current; c.width = p.preview.width; c.height = p.preview.height;
          c.getContext("2d")?.drawImage(p.preview, 0, 0); p.preview.close();
        }
      });
      const r = await handle.current.done;
      setResult(r);
      useEditor.getState().toast("success", "Export finished", r.outputPath);
    } catch (err) {
      const msg = String((err as Error).message ?? err);
      if (!/cancel/i.test(msg)) setError(msg);
    } finally {
      handle.current = null; setProgress(null);
    }
  };

  const busy = !!progress;
  const pct = progress ? Math.round((progress.framesDone / Math.max(1, progress.framesTotal)) * 100) : 0;
  const rateMode = video.rateControl.mode;

  return (
    <Modal title="Export" onClose={() => { if (!busy) close(); }} width={680}
      footer={busy
        ? <button className="btn danger" onClick={() => handle.current?.cancel()}>Cancel export</button>
        : <>
          {result && <button className="btn" onClick={() => void window.apex.showItemInFolder(result.outputPath)}>Show in folder</button>}
          <button className="btn" onClick={close}>Close</button>
          <button className="btn primary" onClick={() => void startExport()}>Export</button>
        </>}>
      {busy ? (
        <div>
          <canvas ref={previewRef} style={{ width: "100%", aspectRatio: `${video.width}/${video.height}`, background: "#000", borderRadius: 6, marginBottom: 10 }} />
          <div className="progress"><div style={{ width: `${pct}%` }} /></div>
          <div className="form-row" style={{ marginTop: 8, justifyContent: "space-between" }}>
            <span>{progress!.phase === "rendering" ? `Frame ${progress!.framesDone.toLocaleString()} of ${progress!.framesTotal.toLocaleString()}` : progress!.phase}</span>
            <span className="muted">{progress!.fps.toFixed(1)} fps · {Math.ceil(progress!.etaSec)} s left · {pct}%</span>
          </div>
        </div>
      ) : (
        <div className="form-grid">
          <label>Preset</label>
          <select className="input" value={presetId} onChange={(e) => applyPreset(e.target.value)}>
            {presets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            <option value="custom">Custom</option>
          </select>

          <label>Save to</label>
          <div className="form-row"><input className="input" style={{ flex: 1 }} value={path} onChange={(e) => setPath(e.target.value)} /><button className="btn" onClick={() => void browse()}>Browse…</button></div>

          <label>Range</label>
          <div className="form-row">
            <select className="input" value={range} onChange={(e) => setRange(e.target.value as "all" | "inout")}>
              <option value="all">Entire sequence</option>
              <option value="inout" disabled={seq.inPoint === undefined && seq.outPoint === undefined}>In to Out</option>
            </select>
            <span className="muted">{formatTimecode(start, seq.settings.fps)} → {formatTimecode(end, seq.settings.fps)} ({flicksToSeconds(end - start).toFixed(1)} s)</span>
          </div>

          <label>Encoder</label>
          <select className="input" value={video.encoderId} onChange={(e) => { setPresetId("custom"); const enc = encoders.find((x) => x.id === e.target.value)!; setVideo({ ...video, encoderId: enc.id, container: enc.containers.includes(video.container) ? video.container : enc.containers[0]!, tenBit: video.tenBit && enc.tenBit }); }}>
            {encoders.map((e) => <option key={e.id} value={e.id}>{e.label}{e.hardware ? "  ⚡" : ""}</option>)}
          </select>

          <label>Container</label>
          <select className="input" value={video.container} onChange={(e) => { setPresetId("custom"); const c = e.target.value as VideoJob["container"]; setVideo({ ...video, container: c }); setPath((p) => p.replace(/\.[a-z0-9]+$/i, `.${c}`)); }}>
            {encoder.containers.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}
          </select>

          <label>Resolution</label>
          <div className="form-row">
            <select className="input" value={`${video.width}x${video.height}`} onChange={(e) => { setPresetId("custom"); const [w, h] = e.target.value.split("x").map(Number); setVideo({ ...video, width: w!, height: h! }); }}>
              {[[seq.settings.width, seq.settings.height], [7680, 4320], [3840, 2160], [2560, 1440], [1920, 1080], [1280, 720], [1080, 1920], [1080, 1080]].filter((v, i, a) => a.findIndex((x) => x[0] === v[0] && x[1] === v[1]) === i).map(([w, h]) => <option key={`${w}x${h}`} value={`${w}x${h}`}>{w}×{h}{w === seq.settings.width && h === seq.settings.height ? " (sequence)" : ""}</option>)}
            </select>
            {(video.width > encoder.maxWidth || video.height > encoder.maxHeight) && <span style={{ color: "var(--warn)" }}>Too large for this encoder</span>}
          </div>

          <label>Frame rate</label>
          <select className="input" value={`${video.fps.num}/${video.fps.den}`} onChange={(e) => { setPresetId("custom"); const [n, d] = e.target.value.split("/").map(Number); setVideo({ ...video, fps: { num: n!, den: d! } }); }}>
            {COMMON_FRAME_RATES.map((r) => <option key={r.label} value={`${r.fps.num}/${r.fps.den}`}>{r.label} fps{r.fps.num === seq.settings.fps.num && r.fps.den === seq.settings.fps.den ? " (sequence)" : ""}</option>)}
          </select>

          <label>Rate control</label>
          <div className="form-row">
            <select className="input" value={rateMode} onChange={(e) => { setPresetId("custom"); const m = e.target.value; setVideo({ ...video, rateControl: m === "cq" ? { mode: "cq", quality: 23 } : { mode: m as "vbr" | "cbr", bitrateKbps: 80000 } }); }}>
              <option value="vbr">VBR (target bitrate)</option><option value="cbr">CBR (constant bitrate)</option><option value="cq">Constant quality</option>
            </select>
            {video.rateControl.mode === "cq"
              ? <><input className="input" type="number" min={0} max={51} style={{ width: 64 }} value={video.rateControl.quality} onChange={(e) => setVideo({ ...video, rateControl: { mode: "cq", quality: Number(e.target.value) } })} /><span className="muted">lower = better</span></>
              : <><input className="input" type="number" min={500} step={1000} style={{ width: 90 }} value={video.rateControl.bitrateKbps / 1000} onChange={(e) => setVideo({ ...video, rateControl: { ...video.rateControl as { mode: "vbr" | "cbr"; bitrateKbps: number }, bitrateKbps: Number(e.target.value) * 1000 } })} /><span className="muted">Mbps</span></>}
          </div>

          <label>Encoder preset</label>
          <select className="input" value={video.preset} onChange={(e) => setVideo({ ...video, preset: e.target.value as VideoJob["preset"] })}>
            <option value="fastest">Fastest</option><option value="fast">Fast</option><option value="balanced">Balanced</option><option value="quality">Quality</option><option value="best">Best (slowest)</option>
          </select>

          <label>10-bit</label>
          <label className="check"><input type="checkbox" disabled={!encoder.tenBit} checked={video.tenBit} onChange={(e) => setVideo({ ...video, tenBit: e.target.checked })} />{encoder.tenBit ? "Higher color precision (HDR-ready)" : "Not supported by this encoder"}</label>

          <label>Audio</label>
          <div className="form-row">
            <select className="input" value={audio.codec} onChange={(e) => setAudio({ ...audio, codec: e.target.value as AudioJob["codec"] })}>
              <option value="aac">AAC</option><option value="opus">Opus</option><option value="mp3">MP3</option><option value="flac">FLAC</option><option value="pcm_s16le">PCM 16-bit</option><option value="pcm_s24le">PCM 24-bit</option>
            </select>
            {!audio.codec.startsWith("pcm") && audio.codec !== "flac" && <><input className="input" type="number" min={64} max={512} step={32} style={{ width: 70 }} value={audio.bitrateKbps} onChange={(e) => setAudio({ ...audio, bitrateKbps: Number(e.target.value) })} /><span className="muted">kbps</span></>}
          </div>

          <label>Estimate</label>
          <span className="muted">{estMB !== null ? `~${estMB > 1000 ? `${(estMB / 1000).toFixed(2)} GB` : `${Math.round(estMB)} MB`}` : "depends on content"} · {Math.round((end - start) / (705600000 * video.fps.den / video.fps.num)).toLocaleString()} frames at {rationalToNumber(video.fps).toFixed(2).replace(/\.00$/, "")} fps</span>
        </div>
      )}
      {error && <div className="toast error" style={{ marginTop: 12, position: "static", maxWidth: "none" }}><div>Export failed</div><div className="detail">{error}</div></div>}
      {result && !busy && <div className="toast success" style={{ marginTop: 12, position: "static", maxWidth: "none" }}><div>Exported {result.outputPath.split(/[\\/]/).pop()}</div><div className="detail">{(result.sizeBytes / 1e6).toFixed(1)} MB · {((performance.now() - t0.current) / 1000).toFixed(1)} s</div></div>}
    </Modal>
  );
}

/* ---------------- Sequence settings ---------------- */

const RES_PRESETS: [string, number, number][] = [
  ["8K UHD", 7680, 4320], ["4K DCI", 4096, 2160], ["4K UHD", 3840, 2160], ["1440p", 2560, 1440], ["1080p", 1920, 1080], ["720p", 1280, 720],
  ["Vertical 4K", 2160, 3840], ["Vertical 1080", 1080, 1920], ["Square 1080", 1080, 1080],
];

function SequenceSettingsDialog() {
  const close = () => useEditor.getState().openDialog("sequenceSettings", false);
  const seq = useEditor(activeSequence);
  const projectName = useEditor((s) => s.project.name);
  const [name, setName] = useState(seq.name);
  const [pname, setPname] = useState(projectName);
  const [s, setS] = useState<SequenceSettings>(seq.settings);
  const save = () => {
    useEditor.getState().apply("Sequence settings", (d) => {
      d.name = pname.trim() || d.name;
      const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
      q.name = name.trim() || q.name; q.settings = s;
    });
    close();
  };
  return (
    <Modal title="Project & Sequence Settings" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="form-grid">
        <label>Project name</label><input className="input" value={pname} onChange={(e) => setPname(e.target.value)} />
        <label>Sequence name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        <label>Resolution</label>
        <div className="form-row">
          <select className="input" value={RES_PRESETS.find((r) => r[1] === s.width && r[2] === s.height)?.[0] ?? "custom"} onChange={(e) => { const r = RES_PRESETS.find((x) => x[0] === e.target.value); if (r) setS({ ...s, width: r[1], height: r[2] }); }}>
            {RES_PRESETS.map((r) => <option key={r[0]} value={r[0]}>{r[0]} ({r[1]}×{r[2]})</option>)}
            <option value="custom">Custom</option>
          </select>
          <input className="input" type="number" style={{ width: 70 }} value={s.width} onChange={(e) => setS({ ...s, width: Math.max(16, Math.round(Number(e.target.value) / 2) * 2) })} />×
          <input className="input" type="number" style={{ width: 70 }} value={s.height} onChange={(e) => setS({ ...s, height: Math.max(16, Math.round(Number(e.target.value) / 2) * 2) })} />
        </div>
        <label>Frame rate</label>
        <select className="input" value={`${s.fps.num}/${s.fps.den}`} onChange={(e) => { const [n, d] = e.target.value.split("/").map(Number); setS({ ...s, fps: { num: n!, den: d! } }); }}>
          {COMMON_FRAME_RATES.map((r) => <option key={r.label} value={`${r.fps.num}/${r.fps.den}`}>{r.label} fps</option>)}
        </select>
        <label>Color space</label>
        <select className="input" value={s.colorSpace} onChange={(e) => setS({ ...s, colorSpace: e.target.value as SequenceSettings["colorSpace"] })}>
          <option value="rec709">Rec.709 (SDR)</option><option value="rec2020">Rec.2020 (SDR wide gamut)</option><option value="rec2020-pq">Rec.2020 PQ (HDR10)</option><option value="rec2020-hlg">Rec.2020 HLG (HDR)</option>
        </select>
        <label>Audio sample rate</label>
        <select className="input" value={s.sampleRate} onChange={(e) => setS({ ...s, sampleRate: Number(e.target.value) })}>
          <option value={44100}>44.1 kHz</option><option value={48000}>48 kHz</option><option value={96000}>96 kHz</option>
        </select>
      </div>
      <p className="muted" style={{ marginTop: 12 }}>Changing the frame rate keeps clip timing exact; cuts are re-snapped to the new frame grid on the next edit.</p>
    </Modal>
  );
}

/* ---------------- Speed / duration ---------------- */

function SpeedDialog() {
  const close = () => useEditor.getState().openDialog("speed", false);
  const seq = useEditor(activeSequence);
  const sel = useEditor((s) => s.selectedClips);
  const ref = sel.map((id) => findClip(seq, id)).find((r) => r?.clip.type === "media");
  const clip = ref?.clip.type === "media" ? ref.clip : null;
  const [pct, setPct] = useState(clip ? Math.abs(clip.speed) * 100 : 100);
  const [reverse, setReverse] = useState(clip ? clip.speed < 0 : false);
  const [ripple, setRipple] = useState(true);
  useEffect(() => { if (!clip) useEditor.getState().openDialog("speed", false); }, [clip]);
  if (!clip) return null;
  const save = () => {
    const speed = (reverse ? -1 : 1) * Math.max(1, pct) / 100;
    useEditor.getState().apply("Speed / duration", (d) => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
      for (const id of sel) {
        const r = findClip(q, id); if (!r || r.clip.type !== "media") continue;
        const m = useEditor.getState().project.media.find((a) => a.id === (r.clip as { mediaId: string }).mediaId);
        setClipSpeed(q, id, speed, m, ripple);
      }
    });
    close();
  };
  return (
    <Modal title="Speed / Duration" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" onClick={save}>Apply</button></>}>
      <div className="form-grid">
        <label>Speed</label>
        <div className="form-row"><input className="input" type="number" min={1} max={10000} value={pct} onChange={(e) => setPct(Number(e.target.value))} style={{ width: 90 }} />%
          {[25, 50, 100, 200, 400].map((p) => <button key={p} className="btn ghost" onClick={() => setPct(p)}>{p}%</button>)}</div>
        <label>New duration</label>
        <span className="timecode">{formatTimecode(Math.round(clip.duration * Math.abs(clip.speed) / (pct / 100)), seq.settings.fps)}</span>
        <label>Reverse</label><label className="check"><input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} />Play backwards</label>
        <label>Ripple</label><label className="check"><input type="checkbox" checked={ripple} onChange={(e) => setRipple(e.target.checked)} />Shift later clips</label>
      </div>
    </Modal>
  );
}

/* ---------------- Shortcuts / about / preferences ---------------- */

function ShortcutsDialog() {
  const close = () => useEditor.getState().openDialog("shortcuts", false);
  const [q, setQ] = useState("");
  const groups = new Map<string, { label: string; keys: string }[]>();
  const seen = new Set<string>();
  for (const [, cmd] of Object.entries(SHORTCUTS)) {
    if (seen.has(cmd)) continue; seen.add(cmd);
    const label = COMMANDS[cmd]?.label ?? cmd;
    const keys = Object.entries(SHORTCUTS).filter(([, c]) => c === cmd).map(([k]) => formatCombo(k)).join("  /  ");
    if (q && !(label + keys).toLowerCase().includes(q.toLowerCase())) continue;
    const g = cmd.split(".")[0]!;
    groups.set(g, [...(groups.get(g) ?? []), { label, keys }]);
  }
  const extra = [
    { label: "3D: Move / Rotate / Scale gizmo", keys: "W / E / R" }, { label: "3D: Frame selection", keys: "F" }, { label: "3D: Toggle local/world", keys: "X" },
    { label: "Source monitor: Insert / Overwrite", keys: ", / ." }, { label: "Timeline: zoom at cursor", keys: "Ctrl+Wheel" }, { label: "Timeline: scroll sideways", keys: "Shift+Wheel" },
    { label: "Drag clip without its linked audio", keys: "Alt+Drag" }, { label: "Ripple trim", keys: "Shift+Drag edge" }, { label: "Insert instead of overwrite on drop", keys: "Ctrl+Drop" },
  ];
  return (
    <Modal title="Keyboard Shortcuts" onClose={close} width={620}>
      <input className="input" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: "100%", marginBottom: 8 }} autoFocus />
      <div className="shortcut-table">
        {[...groups.entries()].map(([g, list]) => [
          <div key={g} className="shortcut-group">{g}</div>,
          ...list.flatMap((x) => [<span key={x.label}>{x.label}</span>, <kbd key={x.label + "k"}>{x.keys}</kbd>]),
        ])}
        <div className="shortcut-group">Mouse & 3D</div>
        {extra.filter((x) => !q || (x.label + x.keys).toLowerCase().includes(q.toLowerCase())).flatMap((x) => [<span key={x.label}>{x.label}</span>, <kbd key={x.label + "k"}>{x.keys}</kbd>])}
      </div>
    </Modal>
  );
}

function AboutDialog() {
  const close = () => useEditor.getState().openDialog("about", false);
  const caps = engine.getCapabilities();
  return (
    <Modal title="About Apex Edit" onClose={close}>
      <p><strong>Apex Edit</strong> {window.apex.versions.app} — 4K/120fps video editor with a 3D animation layer.</p>
      <p className="muted">Electron {window.apex.versions.electron} · Chromium {window.apex.versions.chrome} · Node {window.apex.versions.node}</p>
      <p className="muted">GPU: {caps.gpuName} · {caps.renderBackend.toUpperCase()}<br />Hardware encoders: {caps.encoders.filter((e) => e.hardware).map((e) => e.label).join(", ") || "none detected"}</p>
      <p className="muted">Press {shortcutFor("edit.shortcuts")} for keyboard shortcuts.</p>
      <p className="muted" style={{ fontSize: 11 }}>Motion capture: Google MediaPipe Tasks Vision 1.3.0 and the Pose Landmarker (heavy) model, Apache License 2.0, downloaded on first use. Test motion in the proof run: CMU Graphics Lab Motion Capture Database.</p>
    </Modal>
  );
}

function PreferencesDialog() {
  const close = () => useEditor.getState().openDialog("preferences", false);
  const [autosaveMin, setAutosaveMin] = useState(() => Number(localStorage.getItem("autosaveMinutes") ?? "2"));
  const [proxies, setProxies] = useState(() => localStorage.getItem("useProxies") === "1");
  const save = () => {
    localStorage.setItem("autosaveMinutes", String(autosaveMin));
    localStorage.setItem("useProxies", proxies ? "1" : "0");
    engine.setUseProxies(proxies);
    window.dispatchEvent(new CustomEvent("apex:prefs-changed"));
    close();
  };
  return (
    <Modal title="Preferences" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="form-grid">
        <label>Autosave every</label>
        <div className="form-row"><input className="input" type="number" min={0} max={60} style={{ width: 70 }} value={autosaveMin} onChange={(e) => setAutosaveMin(Number(e.target.value))} /> minutes (0 = off)</div>
        <label>Use proxies for playback</label>
        <label className="check"><input type="checkbox" checked={proxies} onChange={(e) => setProxies(e.target.checked)} />Play lower-res proxy files when available (export always uses originals)</label>
      </div>
    </Modal>
  );
}

export function Dialogs() {
  const d = useEditor((s) => s.dialogs);
  return (
    <>
      {d.export && <ExportDialog />}
      {(d.sequenceSettings || d.projectSettings) && <SequenceSettingsDialog />}
      {d.speed && <SpeedDialog />}
      {d.shortcuts && <ShortcutsDialog />}
      {d.about && <AboutDialog />}
      {d.preferences && <PreferencesDialog />}
      {d.ask && <AskApexDialog />}
    </>
  );
}
