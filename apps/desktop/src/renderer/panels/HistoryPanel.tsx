import { useEditor } from "../state/store";

/** Undo history: click any step to jump there (later steps stay available to redo). */
export function HistoryPanel() {
  const past = useEditor((s) => s.past);
  const future = useEditor((s) => s.future);
  const travel = useEditor((s) => s.travel);
  // Oldest first: [Open] + past labels, current position, then future (redo) labels.
  const rows = [
    ...past.map((p, i) => ({ label: p.label, offset: i - past.length })),
    ...future.map((f, i) => ({ label: f.label, offset: i + 1 })),
  ];
  return (
    <div className="panel-body history">
      <div className={`history-row ${past.length === 0 ? "current" : ""}`} onClick={() => travel(-past.length)}>Project opened</div>
      {rows.map((r, i) => {
        // A past entry's label describes the edit that led AWAY from that state; show it on the state after it.
        const target = r.offset < 0 ? r.offset + 1 : r.offset;
        const current = target === 0;
        return (
          <div key={i} className={`history-row ${current ? "current" : ""} ${r.offset > 0 ? "redo" : ""}`} onClick={() => travel(target)} title={r.offset > 0 ? "Redo up to here" : "Undo back to here"}>
            {r.label}
          </div>
        );
      })}
      {past.length === 0 && future.length === 0 && <div className="empty-state">Edits you make show up here. Click one to jump back to it.</div>}
    </div>
  );
}
