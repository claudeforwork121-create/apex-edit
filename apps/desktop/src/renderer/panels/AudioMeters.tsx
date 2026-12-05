import { useEffect, useRef } from "react";
import { engine } from "../engine";

const dbToPct = (db: number) => Math.max(0, Math.min(1, (db + 60) / 60));

/** Stereo level meters fed by engine "meters" events (direct DOM writes, no re-render per update). */
export function AudioMeters() {
  const fills = useRef<(HTMLDivElement | null)[]>([]);
  const peaks = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => engine.on("meters", (levels, pk) => {
    for (let i = 0; i < 2; i++) {
      const f = fills.current[i], p = peaks.current[i];
      const l = dbToPct(levels[i] ?? levels[0] ?? -120), q = dbToPct(pk[i] ?? pk[0] ?? -120);
      if (f) { f.style.height = `${l * 100}%`; f.style.setProperty("--h", `${100 / Math.max(l, 0.001)}%`); }
      if (p) { p.style.bottom = `${q * 100}%`; p.style.background = (pk[i] ?? -120) >= -0.1 ? "#ff4d5a" : "#fff"; }
    }
  }), []);
  return (
    <div className="meters" title="Audio levels (dBFS)">
      {[0, 1].map((i) => (
        <div key={i} className="meter">
          <div className="fill" ref={(el) => { fills.current[i] = el; }} style={{ height: 0 }} />
          <div className="peak" ref={(el) => { peaks.current[i] = el; }} style={{ bottom: 0 }} />
        </div>
      ))}
    </div>
  );
}
