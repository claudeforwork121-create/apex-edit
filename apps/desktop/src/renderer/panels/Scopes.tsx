import { useEffect, useRef } from "react";
import { engine } from "../engine";
import { useEditor } from "../state/store";

const KINDS = ["waveform", "vectorscope", "histogram", "parade"] as const;

/** GPU video scopes from the engine, refreshed ~8×/s while visible. */
export function Scopes() {
  const refs = useRef<Record<string, HTMLCanvasElement | null>>({});
  const playhead = useEditor((s) => s.playhead);
  const project = useEditor((s) => s.project);
  const busy = useRef(false);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      if (busy.current || !alive) return;
      busy.current = true;
      try {
        const res = await engine.getScopes([...KINDS]);
        for (const k of KINDS) {
          const bmp = res[k]; const c = refs.current[k];
          if (!bmp) continue;
          if (c) { c.width = bmp.width; c.height = bmp.height; c.getContext("2d")?.drawImage(bmp, 0, 0); }
          bmp.close();
        }
      } catch { /* scopes are best-effort */ } finally { busy.current = false; }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 125);
    return () => { alive = false; clearInterval(id); };
  }, [playhead, project]);

  return (
    <div className="panel">
      <div className="panel-head"><span className="panel-title">Scopes</span></div>
      <div className="scopes">
        {KINDS.map((k) => (
          <div key={k} className="scope">
            <canvas ref={(el) => { refs.current[k] = el; }} />
            <span className="lbl">{k === "parade" ? "RGB parade" : k}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
