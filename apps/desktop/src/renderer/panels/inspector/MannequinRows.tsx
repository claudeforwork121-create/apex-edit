/** Height and build sliders for the built-in mannequin: changing one swaps in a mannequin with those proportions (poses and keys carry over, the bone names are the same). */
import { useEffect, useState } from "react";
import type { MediaAsset, ModelObject } from "@apex/contract";
import { MANNEQUIN_HEIGHT_RANGE, parseMannequinKey } from "@apex/contract";
import { mannequinAsset } from "../../commands";
import { useEditor } from "../../state/store";
import { Row } from "./props";

export function MannequinRows({ obj, asset }: { obj: ModelObject; asset: MediaAsset | undefined }) {
  const p = asset?.path ? parseMannequinKey(asset.path) : null;
  const [h, setH] = useState(p?.height ?? 1.8);
  const [b, setB] = useState(p?.build ?? 0.5);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (p) { setH(p.height); setB(p.build); } }, [p?.height, p?.build]);
  if (!p) return null;
  const commit = async (height: number, build: number) => {
    if (Math.abs(height - p.height) < 0.005 && Math.abs(build - p.build) < 0.005) return;
    setBusy(true);
    try {
      const next = await mannequinAsset({ height, build });
      const ed = useEditor.getState();
      ed.apply("Mannequin proportions", (d) => { for (const sc of d.scenes) { const o = sc.objects.find((x) => x.id === obj.id); if (o?.kind === "model") o.mediaId = next.id; } });
    } catch (err) { useEditor.getState().toast("error", "Couldn't change the mannequin", `${String((err as Error).message ?? err)} The mannequin keeps its old proportions; try the slider again.`); setH(p.height); setB(p.build); }
    finally { setBusy(false); }
  };
  return (
    <>
      <Row label="Height">
        <input type="range" data-testid="mannequin-height" min={MANNEQUIN_HEIGHT_RANGE[0] * 100} max={MANNEQUIN_HEIGHT_RANGE[1] * 100} step={1} value={Math.round(h * 100)} disabled={busy} style={{ flex: 1 }}
          title="Standing height" onChange={(e) => setH(Number(e.target.value) / 100)} onPointerUp={() => void commit(h, b)} onKeyUp={() => void commit(h, b)} />
        <span className="muted" style={{ width: 52, textAlign: "right" }}>{h.toFixed(2)} m</span>
      </Row>
      <Row label="Build">
        <input type="range" data-testid="mannequin-build" min={0} max={100} step={1} value={Math.round(b * 100)} disabled={busy} style={{ flex: 1 }}
          title="Slim to broad: shoulder and hip width and thickness" onChange={(e) => setB(Number(e.target.value) / 100)} onPointerUp={() => void commit(h, b)} onKeyUp={() => void commit(h, b)} />
        <span className="muted" style={{ width: 52, textAlign: "right" }}>{busy ? "Updating…" : b < 0.34 ? "Slim" : b > 0.66 ? "Broad" : "Average"}</span>
      </Row>
    </>
  );
}
