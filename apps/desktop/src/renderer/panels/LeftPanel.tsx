import { useState } from "react";
import { MediaBin } from "./MediaBin";
import { SoundLibrary } from "./SoundLibrary";
import { Mixer } from "./Mixer";
import { TitlesPanel } from "./TitlesPanel";

/** Left column: project media and the sound effects / music library. */
export function LeftPanel() {
  const [tab, setTab] = useState<"media" | "sounds" | "titles" | "mixer">(() => { const v = localStorage.getItem("leftTab"); return v === "sounds" || v === "mixer" || v === "titles" ? v : "media"; });
  const pick = (t: "media" | "sounds" | "titles" | "mixer") => { setTab(t); localStorage.setItem("leftTab", t); };
  const tabs = (
    <div className="panel-tabs">
      <button className={`panel-tab ${tab === "media" ? "active" : ""}`} onClick={() => pick("media")}>Media</button>
      <button className={`panel-tab ${tab === "sounds" ? "active" : ""}`} onClick={() => pick("sounds")}>Sounds</button>
      <button className={`panel-tab ${tab === "titles" ? "active" : ""}`} onClick={() => pick("titles")}>Titles</button>
      <button className={`panel-tab ${tab === "mixer" ? "active" : ""}`} onClick={() => pick("mixer")}>Mixer</button>
    </div>
  );
  return tab === "media" ? <MediaBin header={tabs} /> : (
    <div className="panel">
      <div className="panel-head">{tabs}</div>
      {tab === "sounds" ? <SoundLibrary /> : tab === "titles" ? <TitlesPanel /> : <Mixer />}
    </div>
  );
}
