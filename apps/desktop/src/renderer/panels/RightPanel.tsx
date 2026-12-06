import { useState } from "react";
import { Inspector } from "./inspector/Inspector";
import { HistoryPanel } from "./HistoryPanel";

/** Right column: Inspector and undo History. */
export function RightPanel() {
  const [tab, setTab] = useState<"inspector" | "history">("inspector");
  const tabs = (
    <div className="panel-tabs">
      <button className={`panel-tab ${tab === "inspector" ? "active" : ""}`} onClick={() => setTab("inspector")}>Inspector</button>
      <button className={`panel-tab ${tab === "history" ? "active" : ""}`} onClick={() => setTab("history")}>History</button>
    </div>
  );
  return tab === "inspector" ? <Inspector header={tabs} /> : (
    <div className="panel"><div className="panel-head">{tabs}</div><HistoryPanel /></div>
  );
}
