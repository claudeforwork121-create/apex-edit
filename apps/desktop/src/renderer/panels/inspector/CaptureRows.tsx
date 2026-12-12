/**
 * Inspector → Animation: Capture from video… (opens the review window) and the character's
 * takes, with switching between them.
 */
import { useState } from "react";
import type { MediaAsset, ModelObject } from "@apex/contract";
import { Row } from "./props";
import { CaptureWindow } from "./CaptureWindow";
import { deleteTake, switchTake } from "../../model/mocap-capture";

type Apply = (label: string, fn: (o: ModelObject) => void) => void;

export function CaptureRows({ obj, asset, apply }: { obj: ModelObject; asset: MediaAsset | undefined; apply: Apply }) {
  const [open, setOpen] = useState(false);
  if (!asset?.model?.bones?.length) return null;
  const takes = obj.takes ?? [];
  return (
    <>
      <Row label="Capture">
        <button className="btn" data-testid="capture-open" title="Film yourself and put the motion on this character" onClick={() => setOpen(true)}>Capture from video…</button>
      </Row>
      {takes.length > 0 && (
        <Row label="Take">
          <select className="input" style={{ flex: 1 }} data-testid="take-switch" value="" onChange={(e) => { const id = e.target.value; if (id) apply("Switch take", (o) => switchTake(o, id)); }}>
            <option value="">{obj.takeName ?? "Take 1"} (showing)</option>
            {takes.map((t) => <option key={t.id} value={t.id}>Switch to {t.name}</option>)}
          </select>
          <select className="input" style={{ width: 28 }} title="Delete a take" value="" onChange={(e) => { const id = e.target.value; if (id) apply("Delete take", (o) => deleteTake(o, id)); }}>
            <option value="">…</option>
            {takes.map((t) => <option key={t.id} value={t.id}>Delete {t.name}</option>)}
          </select>
        </Row>
      )}
      {open && <CaptureWindow obj={obj} asset={asset} apply={apply} onClose={() => setOpen(false)} />}
    </>
  );
}
