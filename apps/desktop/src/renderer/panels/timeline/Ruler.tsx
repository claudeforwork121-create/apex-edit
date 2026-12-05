import { useEffect, useRef } from "react";
import type { Sequence } from "@apex/contract";
import { FLICKS_PER_SECOND, formatTimecode, rationalToNumber } from "@apex/contract";

const MARKER_COLORS = ["#4c8dff", "#3ecf8e", "#ffb547", "#ff5c6c", "#b77cff", "#41d1e0", "#ff8a3d", "#e8e8e8"];
export const markerColor = (i: number) => MARKER_COLORS[i % MARKER_COLORS.length]!;

/** Choose a tick spacing (seconds) that gives readable labels at the current zoom. */
function tickStep(pxPerSecond: number, fps: number): { major: number; minor: number } {
  const steps = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const major = steps.find((s) => s * pxPerSecond >= 90) ?? 3600;
  const minor = steps.slice().reverse().find((s) => s < major && s * pxPerSecond >= 8) ?? major;
  return { major, minor };
}

export function Ruler({ seq, width, pxPerSecond, scrollX }: { seq: Sequence; width: number; pxPerSecond: number; scrollX: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c || width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const h = 28;
    c.width = Math.round(width * dpr); c.height = h * dpr; c.style.width = `${width}px`; c.style.height = `${h}px`;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, h);
    const fps = rationalToNumber(seq.settings.fps);
    const { major, minor } = tickStep(pxPerSecond, fps);
    const t0 = scrollX / pxPerSecond, t1 = (scrollX + width) / pxPerSecond;

    // In/out range
    if (seq.inPoint !== undefined || seq.outPoint !== undefined) {
      const a = ((seq.inPoint ?? 0) / FLICKS_PER_SECOND) * pxPerSecond - scrollX;
      const b = seq.outPoint !== undefined ? (seq.outPoint / FLICKS_PER_SECOND) * pxPerSecond - scrollX : width;
      g.fillStyle = "rgba(76,141,255,0.25)"; g.fillRect(a, 18, b - a, 10);
    }

    g.strokeStyle = "#3a3f49"; g.lineWidth = 1;
    g.beginPath();
    for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) {
      const x = Math.round(t * pxPerSecond - scrollX) + 0.5;
      g.moveTo(x, h - 6); g.lineTo(x, h);
    }
    g.stroke();
    g.strokeStyle = "#5c616c"; g.fillStyle = "#9aa0ac"; g.font = "10.5px Inter, Segoe UI, sans-serif";
    g.beginPath();
    for (let t = Math.floor(t0 / major) * major; t <= t1 + major; t += major) {
      const x = Math.round(t * pxPerSecond - scrollX) + 0.5;
      g.moveTo(x, h - 12); g.lineTo(x, h);
      const label = formatTimecode(Math.round(t * FLICKS_PER_SECOND), seq.settings.fps);
      g.fillText(major >= 1 ? label.slice(0, 8) : label, x + 3, 11);
    }
    g.stroke();

    for (const m of seq.markers) {
      const x = (m.t / FLICKS_PER_SECOND) * pxPerSecond - scrollX;
      if (x < -10 || x > width + 10) continue;
      g.fillStyle = markerColor(m.color);
      g.beginPath(); g.moveTo(x - 5, 14); g.lineTo(x + 5, 14); g.lineTo(x + 5, 20); g.lineTo(x, 25); g.lineTo(x - 5, 20); g.closePath(); g.fill();
    }
  }, [seq, width, pxPerSecond, scrollX]);
  return <canvas ref={ref} />;
}
