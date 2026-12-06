import { useState } from "react";
import { MediaBin } from "./MediaBin";
import { SoundLibrary } from "./SoundLibrary";

/** Left column: project media and the sound effects / music library. */
export function LeftPanel() {
  const [tab, setTab] = useState<"media" | "sounds">(() => (localStorage.getItem("leftTab") === "sounds" ? "sounds" : "media"));
  const pick = (t: "media" | "sounds") => { setTab(t); localStorage.setItem("leftTab", t); };
  const tabs = (
    <div className="panel-tabs">
      <button className={`panel-tab ${tab === "media" ? "active" : ""}`} onClick={() => pick("media")}>Media</button>
      <button className={`panel-tab ${tab === "sounds" ? "active" : ""}`} onClick={() => pick("sounds")}>Sounds</button>
    </div>
  );
  return tab === "media" ? <MediaBin header={tabs} /> : (
    <div className="panel">
      <div className="panel-head">{tabs}</div>
      <SoundLibrary />
    </div>
  );
}
