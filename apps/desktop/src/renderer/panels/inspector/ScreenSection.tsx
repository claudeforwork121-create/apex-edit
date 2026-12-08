/** Screen: show a picture or clip from the media bin on a model's screen faces (TVs, monitors, phones, billboards). */
import type { ModelObject, ScreenContent } from "@apex/contract";
import { flicksToSeconds, secondsToFlicks } from "@apex/contract";
import { useEditor } from "../../state/store";
import { Section, Row, type PropContext } from "./props";

type Apply = (label: string, fn: (o: ModelObject) => void) => void;

export function ScreenSection({ obj, ctx, apply }: { obj: ModelObject; ctx: PropContext; apply: Apply }) {
  const media = useEditor((s) => s.project.media).filter((m) => m.kind === "image" || m.kind === "video");
  const sc: ScreenContent = obj.screen ?? {};
  const asset = media.find((m) => m.id === sc.mediaId);
  const isVideo = asset?.kind === "video";
  const set = (label: string, p: Partial<ScreenContent>) => apply(label, (o) => { o.screen = { ...(o.screen ?? {}), ...p }; if (!o.screen.mediaId) delete o.screen; });
  const num = (v: number, on: (n: number) => void, step: number, min: number, max: number, w = 64, testid?: string) => (
    <input className="input" type="number" data-testid={testid} step={step} min={min} max={max} style={{ width: w }} value={Number(v.toFixed(3))} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) on(Math.max(min, Math.min(max, n))); }} />
  );
  return (
    <Section title="Screen" defaultOpen={!!obj.screen} remember="screen">
      <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>Show a picture or clip on this model's screen. Built-in TVs, monitors, phones and billboards are ready; on your own models, name the faces (or their material) "Screen", or type the name below.</div>
      <Row label="Shows">
        <select className="input" data-testid="screen-media" style={{ flex: 1 }} value={sc.mediaId ?? ""} onChange={(e) => set("Screen picture", { mediaId: e.target.value || undefined })}>
          <option value="">Nothing (screen off)</option>
          {media.map((m) => <option key={m.id} value={m.id}>{m.kind === "video" ? "▶ " : ""}{m.name}</option>)}
        </select>
      </Row>
      {!media.length && <div className="muted" style={{ fontSize: 11, margin: "2px 0 6px" }}>Import an image or video into the media bin first.</div>}
      {sc.mediaId && <>
        <Row label="Faces named">
          <input className="input" data-testid="screen-target" style={{ flex: 1 }} placeholder="screen" value={sc.target ?? ""} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => set("Screen faces", { target: e.target.value || undefined })} />
        </Row>
        <Row label="Fit">
          <select className="input" value={sc.fit ?? "cover"} onChange={(e) => set("Screen fit", { fit: e.target.value as "cover" | "stretch" })}>
            <option value="cover">Fill (crop edges)</option>
            <option value="stretch">Stretch to fit</option>
          </select>
        </Row>
        <Row label="Brightness">
          <input type="range" min={0} max={4} step={0.05} value={sc.brightness ?? 1} style={{ flex: 1 }} onChange={(e) => set("Screen brightness", { brightness: Number(e.target.value) })} />
          <span className="muted" style={{ width: 40, textAlign: "right", fontSize: 11 }}>{Math.round((sc.brightness ?? 1) * 100)}%</span>
        </Row>
        {isVideo && <>
          <Row label="Starts at">
            {num(flicksToSeconds(sc.start ?? 0), (n) => set("Screen clip start", { start: secondsToFlicks(n) }), 0.05, 0, 36000, 64, "screen-start")}
            <span className="muted">s</span>
            <button className="btn" title="Start the clip at the playhead" onClick={() => set("Screen clip start", { start: ctx.local })}>Here</button>
          </Row>
          <Row label="From clip time">{num(sc.offset ?? 0, (n) => set("Screen clip offset", { offset: n }), 0.1, 0, 36000)}<span className="muted">s</span></Row>
          <Row label="Speed">{num(sc.speed ?? 1, (n) => set("Screen clip speed", { speed: n }), 0.05, 0.05, 8)}<span className="muted">×</span></Row>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, margin: "4px 0" }}>
            <input type="checkbox" checked={sc.loop ?? true} onChange={(e) => set("Screen clip loop", { loop: e.target.checked })} /> Loop the clip
          </label>
          <div className="muted" style={{ fontSize: 11 }}>The clip plays silently on the screen, frame-exact in renders; add it to the timeline too if you want its sound.</div>
        </>}
      </>}
    </Section>
  );
}
