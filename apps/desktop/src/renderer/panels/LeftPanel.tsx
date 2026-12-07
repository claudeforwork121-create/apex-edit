import { useEffect, useState } from "react";
import { MediaBin } from "./MediaBin";
import { SoundLibrary } from "./SoundLibrary";
import { Mixer } from "./Mixer";
import { TitlesPanel } from "./TitlesPanel";
import { CaptionsPanel } from "./CaptionsPanel";

/** Left column: project media and the sound effects / music library. */
export function LeftPanel() {
  type Tab = "media" | "sounds" | "titles" | "captions" | "mixer";
  const [tab, setTab] = useState<Tab>(() => { const v = localStorage.getItem("leftTab"); return v === "sounds" || v === "mixer" || v === "titles" || v === "captions" ? v : "media"; });
  const pick = (t: Tab) => { setTab(t); localStorage.setItem("leftTab", t); };
  // Ask Apex can open a tab here.
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<{ panel: string; tab: string }>).detail; if (d.panel === "left" && ["media", "sounds", "titles", "captions", "mixer"].includes(d.tab)) pick(d.tab as Tab); };
    window.addEventListener("apex:open-tab", on);
    return () => window.removeEventListener("apex:open-tab", on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const tabs = (
    <div className="panel-tabs">
      <button className={`panel-tab ${tab === "media" ? "active" : ""}`} onClick={() => pick("media")}>Media</button>
      <button className={`panel-tab ${tab === "sounds" ? "active" : ""}`} onClick={() => pick("sounds")}>Sounds</button>
      <button className={`panel-tab ${tab === "titles" ? "active" : ""}`} onClick={() => pick("titles")}>Titles</button>
      <button className={`panel-tab ${tab === "captions" ? "active" : ""}`} onClick={() => pick("captions")}>Captions</button>
      <button className={`panel-tab ${tab === "mixer" ? "active" : ""}`} onClick={() => pick("mixer")}>Mixer</button>
    </div>
  );
  return tab === "media" ? <MediaBin header={tabs} /> : (
    <div className="panel">
      <div className="panel-head">{tabs}</div>
      {tab === "sounds" ? <SoundLibrary /> : tab === "titles" ? <TitlesPanel /> : tab === "captions" ? <CaptionsPanel /> : <Mixer />}
    </div>
  );
}
