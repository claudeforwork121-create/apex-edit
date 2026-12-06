import { useEditor, activeSequence } from "../state/store";
import { TITLE_TEMPLATES, templateTrackGroups, type TitleTemplate } from "../model/templates";
import { newTrack } from "../model/factory";
import { placeClip, clipEnd } from "../model/edit";
import { Icon } from "../ui/icons";

/** Insert a template at the playhead; each layer goes on the lowest track above existing content that's free. */
export function insertTemplate(tpl: TitleTemplate) {
  const st = useEditor.getState();
  const seq = activeSequence(st);
  const t = st.playhead;
  const clips = tpl.build(t, seq.settings);
  const groups = templateTrackGroups(tpl, clips);
  const ids: string[] = [];
  st.apply(`Add ${tpl.name}`, (d) => {
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    let from = 1; // keep V1 for footage
    for (const g of groups) {
      const start = Math.min(...g.map((c) => c.start)), end = Math.max(...g.map(clipEnd));
      let ti = q.videoTracks.findIndex((tr, i) => i >= from && !tr.locked && !tr.clips.some((c) => c.start < end && clipEnd(c) > start));
      if (ti < 0) { q.videoTracks.push(newTrack("video", q.videoTracks.length)); ti = q.videoTracks.length - 1; }
      for (const c of g) { placeClip(q.videoTracks[ti]!, c); ids.push(c.id); }
      from = ti + 1;
    }
  });
  st.set({ selectedClips: ids.slice(-1) });
  st.toast("success", `${tpl.name} added`, "Select a text layer and edit it in the Inspector.");
}

export function TitlesPanel() {
  return (
    <div className="panel-body">
      <div className="tpl-grid">
        {TITLE_TEMPLATES.map((tpl) => (
          <button key={tpl.id} className="tpl-card" onClick={() => insertTemplate(tpl)} title={`${tpl.description} — click to add at the playhead`}>
            <div className={`tpl-preview tpl-${tpl.id}`}><span>{tpl.id === "countdown" ? "3" : tpl.id === "slam-word" ? "SLAM" : tpl.id === "typewriter" ? "> Police._" : "Aa"}</span></div>
            <div className="tpl-name">{tpl.name}</div>
            <div className="tpl-desc">{tpl.description}</div>
          </button>
        ))}
      </div>
      <div className="muted" style={{ padding: "4px 10px 10px", fontSize: 11 }}><Icon name="text" size={12} /> Templates are normal text and shape clips with keyframes: change the words, font and colours in the Inspector.</div>
    </div>
  );
}
