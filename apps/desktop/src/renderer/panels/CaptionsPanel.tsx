/**
 * Captions: local speech-to-text (Whisper), SRT import/export, punch-style
 * word groups with per-speaker colours. Captions are text clips on a
 * "Captions" track, so they stay editable.
 */
import { useState } from "react";
import type { Color, Sequence, TextClip } from "@apex/contract";
import { flicksToSeconds, constant } from "@apex/contract";
import { useEditor, activeSequence } from "../state/store";
import { engine } from "../engine";
import { sequenceDuration } from "../model/edit";
import { CAPTION_STYLES, SPEAKER_COLORS, captionClips, cuesToWords, groupWords, parseSRT, placeCaptions, toSRT, type CaptionStyle, type Cue } from "../model/captions";
import { transcribe, WHISPER_MODELS } from "../model/transcribe";
import { colorToCss } from "../ui/common";

const LANGS: [string, string][] = [["", "Detect automatically"], ["en", "English"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["ru", "Russian"], ["pt", "Portuguese"], ["it", "Italian"], ["ja", "Japanese"], ["zh", "Chinese"], ["ko", "Korean"], ["uk", "Ukrainian"], ["pl", "Polish"]];

const captionTracks = (seq: Sequence) => seq.videoTracks.filter((t) => t.name.startsWith("Captions"));

function addCues(cues: Cue[], origin: number, style: CaptionStyle, regroup: boolean, label: string) {
  const st = useEditor.getState();
  const seq = activeSequence(st);
  const grouped = regroup ? groupWords(cuesToWords(cues), style) : cues;
  const clips = captionClips(grouped, origin, style, seq);
  st.apply(label, (d) => {
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    const n = captionTracks(q).length;
    const id = placeCaptions(q, clips);
    const tr = q.videoTracks.find((t) => t.id === id)!;
    if (n) tr.name = `Captions ${n + 1}`;
  });
  st.toast("success", `${clips.length} captions added`, "They're text clips on the Captions track: click one to edit its words, colour or timing.");
}

export function CaptionsPanel() {
  const seq = useEditor((s) => activeSequence(s));
  const selected = useEditor((s) => s.selectedClips);
  const [model, setModel] = useState(() => localStorage.getItem("whisperModel") ?? WHISPER_MODELS[0]!.id);
  const [lang, setLang] = useState(() => localStorage.getItem("whisperLang") ?? "");
  const [styleId, setStyleId] = useState(() => localStorage.getItem("captionStyle") ?? "punch");
  const [range, setRange] = useState<"all" | "inout">("all");
  const [busy, setBusy] = useState<{ stage: string; fraction: number } | null>(null);
  const style = CAPTION_STYLES.find((s) => s.id === styleId) ?? CAPTION_STYLES[0]!;
  const hasInOut = seq.inPoint !== undefined && seq.outPoint !== undefined && seq.outPoint > seq.inPoint;
  const tracks = captionTracks(seq);
  const selectedCaptions = tracks.flatMap((t) => t.clips).filter((c): c is TextClip => c.type === "text" && selected.includes(c.id));

  const run = async () => {
    const st = useEditor.getState();
    const start = range === "inout" && hasInOut ? seq.inPoint! : 0;
    const end = range === "inout" && hasInOut ? seq.outPoint! : sequenceDuration(seq);
    if (end - start <= 0) { st.toast("warning", "Nothing to transcribe", "Add clips with sound to the timeline first."); return; }
    try {
      setBusy({ stage: "Mixing audio", fraction: 0 });
      const audio = await engine.renderAudio(start, end, { sampleRate: 16000, onProgress: (f) => setBusy({ stage: "Mixing audio", fraction: f }) });
      let peak = 0; for (let i = 0; i < audio.length; i += 64) peak = Math.max(peak, Math.abs(audio[i]!));
      if (peak < 1e-4) { st.toast("warning", "No sound found", "The timeline is silent in that range."); return; }
      const r = await transcribe(audio, model, lang || null, (stage, f) => setBusy({ stage: stage === "download" ? "Downloading speech model (first time only)" : "Transcribing", fraction: f }));
      if (!r.words.length) { st.toast("warning", "No speech recognised"); return; }
      addCues(groupWords(r.words, style), start, style, false, "Add captions");
    } catch (e) {
      st.toast("error", "Transcription failed", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const importSrt = async () => {
    const [p] = await window.apex.openFileDialog({ title: "Import captions", filters: [{ name: "Subtitles", extensions: ["srt"] }] });
    if (!p) return;
    const cues = parseSRT(await window.apex.readTextFile(p));
    if (!cues.length) { useEditor.getState().toast("warning", "No captions found in that file"); return; }
    addCues(cues, 0, style, style.maxWords <= 4, "Import captions");
  };

  const exportSrt = async () => {
    const clips = tracks.flatMap((t) => t.clips).filter((c): c is TextClip => c.type === "text");
    if (!clips.length) return;
    const p = await window.apex.saveFileDialog({ title: "Export captions", defaultPath: `${seq.name}.srt`, filters: [{ name: "Subtitles", extensions: ["srt"] }] });
    if (!p) return;
    await window.apex.writeTextFile(p, toSRT(clips));
    useEditor.getState().toast("success", "Captions exported", p);
  };

  const recolor = (c: Color) => useEditor.getState().apply("Caption colour", (d) => {
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    for (const t of captionTracks(q)) for (const clip of t.clips) if (clip.type === "text" && selected.includes(clip.id)) clip.fill = constant(c);
  });

  return (
    <div className="panel-body captions">
      <div className="cap-row"><label>Style</label>
        <select className="input" value={styleId} onChange={(e) => { setStyleId(e.target.value); localStorage.setItem("captionStyle", e.target.value); }}>
          {CAPTION_STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>
      <div className="cap-row"><label>Speech model</label>
        <select className="input" value={model} onChange={(e) => { setModel(e.target.value); localStorage.setItem("whisperModel", e.target.value); }}>
          {WHISPER_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </div>
      <div className="cap-row"><label>Language</label>
        <select className="input" value={lang} onChange={(e) => { setLang(e.target.value); localStorage.setItem("whisperLang", e.target.value); }}>
          {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      <div className="cap-row"><label>Range</label>
        <select className="input" value={hasInOut ? range : "all"} onChange={(e) => setRange(e.target.value as "all" | "inout")}>
          <option value="all">Whole sequence</option>
          <option value="inout" disabled={!hasInOut}>In to out marks{hasInOut ? ` (${flicksToSeconds(seq.outPoint! - seq.inPoint!).toFixed(1)} s)` : ""}</option>
        </select>
      </div>
      <button className="btn primary" style={{ width: "100%", marginTop: 8 }} disabled={!!busy} onClick={() => void run()}>
        {busy ? "Working…" : "Transcribe and add captions"}
      </button>
      {busy && (
        <div className="cap-progress">
          <div className="muted">{busy.stage} · {Math.round(busy.fraction * 100)}%</div>
          <div className="bar"><div style={{ width: `${Math.round(busy.fraction * 100)}%` }} /></div>
        </div>
      )}
      <div className="muted" style={{ fontSize: 11, margin: "6px 0 10px" }}>Speech is recognised on this computer. The model downloads once and is then reused offline.</div>
      <div style={{ display: "flex", gap: 6 }}>
        <button className="btn" style={{ flex: 1 }} onClick={() => void importSrt()}>Import SRT…</button>
        <button className="btn" style={{ flex: 1 }} disabled={!tracks.some((t) => t.clips.length)} onClick={() => void exportSrt()}>Export SRT…</button>
      </div>
      <div className="cap-row" style={{ marginTop: 12 }}><label>Speaker colour</label>
        <div style={{ display: "flex", gap: 6 }}>
          {SPEAKER_COLORS.map((c, i) => (
            <button key={i} className="swatch" style={{ background: colorToCss(c) }} disabled={!selectedCaptions.length}
              title={selectedCaptions.length ? `Colour the ${selectedCaptions.length} selected caption(s)` : "Select captions on the timeline first"} onClick={() => recolor(c)} />
          ))}
        </div>
      </div>
      <div className="muted" style={{ fontSize: 11 }}>Select captions on the timeline, then pick a colour to mark who is speaking.</div>
    </div>
  );
}
