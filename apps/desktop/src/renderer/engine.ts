/** The one Engine instance for this window, kept in sync with the project store. */
import createEngine from "apex-engine";
import type { Engine } from "@apex/contract";
import { useEditor } from "./state/store";

export const engine: Engine = createEngine();

let synced = false;

/** Wire store ⇄ engine. Call once after engine.init(). */
export function startEngineSync() {
  if (synced) return;
  synced = true;
  let last = useEditor.getState().project;
  engine.setProject(last);
  engine.setActiveSequence(last.activeSequenceId);
  useEditor.subscribe((s) => {
    if (s.project !== last) {
      const seqChanged = s.project.activeSequenceId !== last.activeSequenceId;
      last = s.project;
      engine.setProject(s.project);
      if (seqChanged) engine.setActiveSequence(s.project.activeSequenceId);
    }
  });

  let pending = 0;
  let rafId = 0;
  engine.on("time", (t) => {
    pending = t;
    if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; useEditor.setState({ playhead: pending }); });
  });
  engine.on("state", (st) => useEditor.setState({ playing: st === "playing" || st === "buffering" }));
  engine.on("warning", (w) => useEditor.getState().toast("warning", w.message));
  engine.on("error", (e) => useEditor.getState().toast("error", e.fatal ? `Engine error: ${e.message}` : e.message));
}
