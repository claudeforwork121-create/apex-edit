/** Audio mixer: one channel strip per audio track plus the master meter. */
import { useEffect, useRef } from "react";
import type { Track } from "@apex/contract";
import { useEditor, activeSequence } from "../state/store";
import { engine } from "../engine";
import { findTrack } from "../model/edit";
import { newTrack } from "../model/factory";
import { Icon } from "../ui/icons";
import { ScrubNumber } from "../ui/common";

const fmtDb = (db: number) => (db <= -60 ? "-∞" : `${db > 0 ? "+" : ""}${db.toFixed(1)}`);

function Strip({ track, index }: { track: Track; index: number }) {
  const set = (label: string, fn: (t: Track) => void, merge?: string) => useEditor.getState().apply(label, (d) => {
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    const r = findTrack(q, track.id); if (r) fn(r.track);
  }, merge);
  const gain = track.gainDb ?? 0;
  const pan = track.pan ?? 0;
  const key = useRef(`mix-${track.id}-${Date.now()}`);
  return (
    <div className={`mix-strip ${track.muted ? "muted-track" : ""}`}>
      <div className="mix-name" title={track.name}>{track.name}</div>
      <div className="mix-pan">
        <input type="range" min={-1} max={1} step={0.01} value={pan} title={`Pan ${Math.round(pan * 100)}`}
          onPointerDown={() => { key.current = `pan-${track.id}-${Date.now()}`; }}
          onDoubleClick={() => set("Reset pan", (t) => { t.pan = 0; })}
          onChange={(e) => set("Track pan", (t) => { t.pan = Number(e.target.value); }, key.current)} />
        <span className="muted">{pan === 0 ? "C" : pan < 0 ? `L${Math.round(-pan * 100)}` : `R${Math.round(pan * 100)}`}</span>
      </div>
      <div className="mix-fader">
        <input type="range" className="vertical" min={-60} max={12} step={0.1} value={gain} title="Track volume (double-click to reset)"
          onPointerDown={() => { key.current = `gain-${track.id}-${Date.now()}`; }}
          onDoubleClick={() => set("Reset volume", (t) => { t.gainDb = 0; })}
          onChange={(e) => set("Track volume", (t) => { t.gainDb = Number(e.target.value); }, key.current)} />
        <div className="mix-scale"><span>+12</span><span>0</span><span>-12</span><span>-24</span><span>-60</span></div>
      </div>
      <ScrubNumber value={gain} step={0.1} min={-60} max={12} decimals={1} width={52} unit="dB"
        onBegin={() => { key.current = `gain-${track.id}-${Date.now()}`; }}
        onChange={(v) => set("Track volume", (t) => { t.gainDb = v; }, key.current)} />
      <div className="mix-buttons">
        <button className={`icon-btn small ${track.muted ? "active" : ""}`} title="Mute" onClick={() => set("Mute track", (t) => { t.muted = !t.muted; })}>M</button>
        <button className={`icon-btn small ${track.solo ? "active" : ""}`} title="Solo" onClick={() => set("Solo track", (t) => { t.solo = !t.solo; })}>S</button>
      </div>
      <div className="mix-db muted">{fmtDb(gain)}</div>
      <span className="muted" style={{ fontSize: 10 }}>A{index + 1}</span>
    </div>
  );
}

function MasterStrip() {
  const fill = useRef<(HTMLDivElement | null)[]>([]);
  const peakText = useRef<HTMLSpanElement>(null);
  useEffect(() => engine.on("meters", (lv, pk) => {
    for (let i = 0; i < 2; i++) { const f = fill.current[i]; if (f) f.style.height = `${Math.max(0, Math.min(1, ((lv[i] ?? lv[0] ?? -120) + 60) / 60)) * 100}%`; }
    if (peakText.current) { const p = Math.max(pk[0] ?? -120, pk[1] ?? -120); peakText.current.textContent = p <= -60 ? "-∞" : p.toFixed(1); peakText.current.style.color = p >= -0.1 ? "var(--err)" : ""; }
  }), []);
  return (
    <div className="mix-strip master">
      <div className="mix-name">Master</div>
      <div className="mix-master-meter">
        {[0, 1].map((i) => <div key={i} className="meter"><div className="fill" ref={(el) => { fill.current[i] = el; }} style={{ height: 0, ["--h" as string]: "100%" }} /></div>)}
      </div>
      <div className="mix-db">peak <span ref={peakText}>-∞</span> dB</div>
    </div>
  );
}

export function Mixer() {
  const tracks = useEditor((s) => activeSequence(s).audioTracks);
  return (
    <div className="panel-body mixer">
      <div className="mix-strips">
        {tracks.map((t, i) => <Strip key={t.id} track={t} index={i} />)}
        <button className="mix-add" title="Add audio track" onClick={() => useEditor.getState().apply("Add audio track", (d) => { const q = d.sequences.find((x) => x.id === d.activeSequenceId)!; q.audioTracks.push(newTrack("audio", q.audioTracks.length)); })}><Icon name="plus" /></button>
        <MasterStrip />
      </div>
      <div className="muted" style={{ padding: "6px 10px", fontSize: 11 }}>Clip volume: drag the yellow line on an audio clip. Ctrl+click it to add a keyframe, Alt+click a keyframe to remove it.</div>
    </div>
  );
}
