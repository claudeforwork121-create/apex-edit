/**
 * Ask Apex troubleshooting checks. Each check looks at a snapshot of the project and the app and
 * reports what it found: a problem (with a one-click fix where there's a safe one), a warning, or
 * "looks fine" so the person knows what was ruled out. Fixes are project edits applied as one
 * undoable step.
 */
import type { Clip, Project, Sequence, Track } from "@apex/contract";
import { evaluate } from "@apex/contract";
import type { HelpAction } from "./articles";

export interface DiagContext {
  project: Project;
  sequence: Sequence;
  playhead: number; // flicks
  renderBackend?: "webgpu" | "webgl2";
  gpuName?: string;
  hardwareEncoders?: number;
  previewQuality?: string;
  errors: { at: number; message: string }[];
  now?: number;
}

export interface Finding {
  check: string;
  level: "problem" | "warning" | "ok";
  title: string;
  detail?: string;
  /** An undoable project edit that fixes it. */
  fix?: { label: string; edit: (d: Project) => void };
  action?: HelpAction;
}

type Check = (c: DiagContext) => Finding[];
const allClips = (tracks: Track[]) => tracks.flatMap((t) => t.clips.map((c) => ({ c, t })));
const at = (c: Clip, t: number) => c.start <= t && t < c.start + c.duration;
const name = (c: Clip) => c.name || c.type;
const list = (xs: string[], n = 3) => xs.slice(0, n).join(", ") + (xs.length > n ? ` and ${xs.length - n} more` : "");
const seqIn = (d: Project, id: string) => d.sequences.find((s) => s.id === id)!;

export const CHECKS: Record<string, Check> = {
  offline: ({ project }) => {
    const off = project.media.filter((m) => m.offline);
    return off.length
      ? [{ check: "offline", level: "problem", title: `${off.length} file${off.length === 1 ? " is" : "s are"} offline`, detail: `${list(off.map((m) => m.name))}. Right-click in the Media panel → Relink and point at where the file is now.` }]
      : [{ check: "offline", level: "ok", title: `All ${project.media.length} media files are found` }];
  },

  "disabled-clips": ({ sequence, playhead }) => {
    const hit = allClips(sequence.videoTracks).filter(({ c }) => at(c, playhead) && !c.enabled);
    return hit.length
      ? [{ check: "disabled-clips", level: "problem", title: `${hit.length} clip${hit.length === 1 ? " is" : "s are"} disabled at the playhead`, detail: list(hit.map(({ c }) => name(c))),
        fix: { label: "Enable them", edit: (d) => { for (const t of seqIn(d, sequence.id).videoTracks) for (const c of t.clips) if (hit.some((h) => h.c.id === c.id)) c.enabled = true; } } }]
      : [{ check: "disabled-clips", level: "ok", title: "No disabled clips at the playhead" }];
  },

  "zero-opacity": ({ sequence, playhead }) => {
    const hit = allClips(sequence.videoTracks).filter(({ c }) => at(c, playhead) && "transform" in c && c.transform && evaluate(c.transform.opacity, playhead - c.start) <= 0.01);
    return hit.length
      ? [{ check: "zero-opacity", level: "problem", title: `${hit.length} clip${hit.length === 1 ? " has" : "s have"} opacity 0 here`, detail: `${list(hit.map(({ c }) => name(c)))}. If it's keyframed, check the opacity keys in the Inspector.`,
        fix: hit.every(({ c }) => !("transform" in c) || !c.transform?.opacity.keyframes?.length) ? { label: "Set opacity to 100%", edit: (d) => {
          for (const t of seqIn(d, sequence.id).videoTracks) for (const c of t.clips) if (hit.some((h) => h.c.id === c.id) && "transform" in c && c.transform) c.transform.opacity = { value: 1 };
        } } : undefined }]
      : [];
  },

  "playhead-empty": ({ sequence, playhead }) => {
    const any = allClips(sequence.videoTracks).some(({ c, t }) => at(c, playhead) && c.enabled && !t.muted);
    const hidden = sequence.videoTracks.filter((t) => t.muted && t.clips.some((c) => at(c, playhead)));
    if (hidden.length) return [{ check: "playhead-empty", level: "problem", title: `Track${hidden.length === 1 ? "" : "s"} ${list(hidden.map((t) => t.name))} ${hidden.length === 1 ? "is" : "are"} hidden`,
      detail: "The eye button on the track header is off, so its clips don't show.",
      fix: { label: "Show the track", edit: (d) => { for (const t of seqIn(d, sequence.id).videoTracks) if (hidden.some((h) => h.id === t.id)) t.muted = false; } } }];
    return any ? [] : [{ check: "playhead-empty", level: "warning", title: "There's no visible video clip at the playhead", detail: "Black is expected in a gap. Move the playhead onto a clip." }];
  },

  "scene-camera": ({ project, sequence, playhead }) => {
    const out: Finding[] = [];
    for (const { c } of allClips(sequence.videoTracks)) {
      if (c.type !== "scene3d" || !at(c, playhead)) continue;
      const sc = project.scenes.find((s) => s.id === c.sceneId);
      if (!sc) { out.push({ check: "scene-camera", level: "problem", title: `Scene clip "${name(c)}" points at a deleted scene` }); continue; }
      const cams = sc.objects.filter((o) => o.kind === "camera");
      if (!cams.length) out.push({ check: "scene-camera", level: "problem", title: `Scene "${sc.name}" has no camera`, detail: "Open it in the 3D editor and add one (or use Shots on a model).", action: { kind: "command", id: "scene.addCamera" } });
    }
    return out;
  },

  "scene-light": ({ project, sequence, playhead }) => {
    const out: Finding[] = [];
    for (const { c } of allClips(sequence.videoTracks)) {
      if (c.type !== "scene3d" || !at(c, playhead)) continue;
      const sc = project.scenes.find((s) => s.id === c.sceneId);
      if (!sc) continue;
      const lights = sc.objects.filter((o) => o.kind === "light");
      const amb = evaluate(sc.environment.ambient, 0);
      if (!lights.length && amb[0] + amb[1] + amb[2] < 0.05 && sc.environment.background.type !== "hdri")
        out.push({ check: "scene-light", level: "problem", title: `Scene "${sc.name}" has no lights`, detail: "Everything renders black. Add a light, an HDRI, or raise Ambient.", action: { kind: "command", id: "scene.addLight" } });
    }
    return out;
  },

  renderer: ({ renderBackend, gpuName }) => renderBackend === "webgl2"
    ? [{ check: "renderer", level: "warning", title: "Running on the WebGL2 fallback, not WebGPU", detail: `GPU: ${gpuName ?? "unknown"}. Preview is slower and some effects are simpler. Updating the NVIDIA driver usually brings WebGPU back.` }]
    : renderBackend ? [{ check: "renderer", level: "ok", title: `Rendering with WebGPU on ${gpuName ?? "the GPU"}` }] : [],

  "heavy-media": ({ project }) => {
    const heavy = project.media.filter((m) => m.kind === "video" && m.video && !m.proxyPath && (m.video.width * m.video.height >= 3840 * 2160 || m.video.fps.num / m.video.fps.den > 90 || m.video.codec === "hevc" && m.video.bitDepth > 8));
    return heavy.length
      ? [{ check: "heavy-media", level: "warning", title: `${heavy.length} heavy video file${heavy.length === 1 ? "" : "s"} without a proxy`, detail: `${list(heavy.map((m) => m.name))}. 4K, high frame rate or 10-bit HEVC decodes slowly: right-click → Create Proxy (½ res).` }]
      : [{ check: "heavy-media", level: "ok", title: "No heavy footage without proxies" }];
  },

  "preview-quality": ({ previewQuality }) => previewQuality === "full"
    ? [{ check: "preview-quality", level: "warning", title: "Preview quality is set to Full", detail: "Set it to Auto or ½ in the program monitor's quality menu; exports always use full quality." }]
    : [],

  "effects-heavy": ({ sequence, playhead }) => {
    const slow = new Set(["transform.stabilize", "utility.denoise", "blur.gaussian", "blur.radial", "blur.directional"]);
    const hit = allClips(sequence.videoTracks).filter(({ c }) => at(c, playhead) && (c.effects.length > 6 || c.effects.some((e) => e.enabled && slow.has(e.type))));
    return hit.length ? [{ check: "effects-heavy", level: "warning", title: "Heavy effects at the playhead", detail: `${list(hit.map(({ c }) => name(c)))} use stabilise, denoise, big blurs or many effects. Toggle them off while editing, or lower preview quality.` }] : [];
  },

  "big-scene": ({ project }) => {
    const heavy = project.scenes.map((s) => ({ s, tris: s.objects.reduce((n, o) => n + (o.kind === "model" ? project.media.find((m) => m.id === o.mediaId)?.model?.triangleCount ?? 0 : 0), 0) })).filter((x) => x.tris > 3_000_000);
    return heavy.length ? [{ check: "big-scene", level: "warning", title: `Heavy 3D scene${heavy.length === 1 ? "" : "s"}`, detail: heavy.map((x) => `${x.s.name}: ${(x.tris / 1e6).toFixed(1)}M triangles`).join("; ") + ". Hide models you don't need in the shot, or turn off ambient occlusion and soft shadows while editing." }] : [];
  },

  encoders: ({ hardwareEncoders }) => hardwareEncoders === 0
    ? [{ check: "encoders", level: "warning", title: "No hardware (NVENC) encoder found", detail: "Exports use the slower software encoders. Update the NVIDIA driver and restart Apex Edit." }]
    : hardwareEncoders ? [{ check: "encoders", level: "ok", title: `${hardwareEncoders} hardware encoder${hardwareEncoders === 1 ? "" : "s"} available` }] : [],

  "pathtrace-export": ({ project }) => {
    const pt = project.scenes.filter((s) => s.render.pathTraced?.enabled);
    return pt.length ? [{ check: "pathtrace-export", level: "warning", title: `Path-traced export is on for ${list(pt.map((s) => s.name))}`, detail: `At ${list(pt.map((s) => `${s.render.pathTraced!.samples} samples`))} each frame takes seconds. Lower samples for a draft export.` }] : [];
  },

  "muted-tracks": ({ sequence }) => {
    const m = sequence.audioTracks.filter((t) => t.muted && t.clips.length);
    return m.length
      ? [{ check: "muted-tracks", level: "problem", title: `Audio track${m.length === 1 ? "" : "s"} ${list(m.map((t) => t.name))} ${m.length === 1 ? "is" : "are"} muted`,
        fix: { label: "Unmute", edit: (d) => { for (const t of seqIn(d, sequence.id).audioTracks) if (m.some((x) => x.id === t.id)) t.muted = false; } } }]
      : [{ check: "muted-tracks", level: "ok", title: "No muted audio tracks" }];
  },

  "solo-tracks": ({ sequence }) => {
    const s = sequence.audioTracks.filter((t) => t.solo);
    return s.length ? [{ check: "solo-tracks", level: "warning", title: `Solo is on for ${list(s.map((t) => t.name))}`, detail: "Only soloed tracks are heard.",
      fix: { label: "Turn solo off", edit: (d) => { for (const t of seqIn(d, sequence.id).audioTracks) t.solo = false; } } }] : [];
  },

  "silent-clips": ({ sequence }) => {
    const hit = allClips(sequence.audioTracks).filter(({ c }) => c.type === "media" && c.audio && (c.audio.muted || evaluate(c.audio.gainDb, 0) <= -60));
    return hit.length ? [{ check: "silent-clips", level: "problem", title: `${hit.length} audio clip${hit.length === 1 ? " is" : "s are"} muted or turned all the way down`, detail: list(hit.map(({ c }) => name(c))),
      fix: hit.every(({ c }) => c.type === "media" && !c.audio?.gainDb.keyframes?.length) ? { label: "Unmute and set to 0 dB", edit: (d) => {
        for (const t of seqIn(d, sequence.id).audioTracks) for (const c of t.clips) if (c.type === "media" && c.audio && hit.some((h) => h.c.id === c.id)) { c.audio.muted = false; c.audio.gainDb = { value: 0 }; }
      } } : undefined }] : [];
  },

  "no-audio-clips": ({ sequence }) => allClips(sequence.audioTracks).length === 0
    ? [{ check: "no-audio-clips", level: "problem", title: "The sequence has no audio clips", detail: "Video clips' sound lives on the audio tracks; if it was deleted, drag the file in again." }]
    : [],

  "fps-mismatch": ({ project, sequence }) => {
    const seqFps = sequence.settings.fps.num / sequence.settings.fps.den;
    const used = new Set(allClips(sequence.videoTracks).map(({ c }) => (c.type === "media" ? c.mediaId : "")));
    const vfr = project.media.filter((m) => used.has(m.id) && m.video?.variableFrameRate);
    const odd = project.media.filter((m) => used.has(m.id) && m.video && !m.video.variableFrameRate && (() => { const f = m.video!.fps.num / m.video!.fps.den, r = f / seqFps; return Math.abs(r - Math.round(r)) > 0.01 && Math.abs(1 / r - Math.round(1 / r)) > 0.01; })());
    const out: Finding[] = [];
    if (vfr.length) out.push({ check: "fps-mismatch", level: "problem", title: `${vfr.length} clip${vfr.length === 1 ? " has" : "s have"} a variable frame rate`, detail: `${list(vfr.map((m) => m.name))}. Phone and OBS recordings drift out of sync; create a proxy or re-encode at a constant frame rate.` });
    if (odd.length) out.push({ check: "fps-mismatch", level: "warning", title: "Footage frame rate doesn't divide evenly into the sequence's", detail: `${list(odd.map((m) => `${m.name} (${(m.video!.fps.num / m.video!.fps.den).toFixed(2)} fps)`))} in a ${seqFps.toFixed(2)} fps sequence: motion can judder. Match the sequence to the footage, or use frame blending.` });
    return out;
  },

  "unlinked-audio": ({ sequence }) => {
    const vids = allClips(sequence.videoTracks).filter(({ c }) => c.type === "media");
    const loose = vids.filter(({ c }) => !c.linkGroup);
    return loose.length && sequence.audioTracks.some((t) => t.clips.length) ? [{ check: "unlinked-audio", level: "warning", title: `${loose.length} video clip${loose.length === 1 ? " isn't" : "s aren't"} linked to their audio`, detail: "Unlinked clips can be moved apart by accident. Select both and press Ctrl+L to link them." }] : [];
  },

  "model-missing-textures": ({ errors }) => {
    const tex = errors.filter((e) => /texture|\.png|\.jpe?g|\.tga|\.dds/i.test(e.message));
    return tex.length ? [{ check: "model-missing-textures", level: "problem", title: "Some model textures failed to load", detail: `${tex[tex.length - 1]!.message.slice(0, 160)}. Keep the textures folder next to the model, or import the original .zip.` }] : [];
  },

  "recent-errors": ({ errors, now = Date.now() }) => {
    const recent = errors.filter((e) => now - e.at < 30 * 60_000);
    return recent.length
      ? [{ check: "recent-errors", level: "warning", title: `${recent.length} error${recent.length === 1 ? "" : "s"} in the last 30 minutes`, detail: recent.slice(-3).map((e) => `• ${e.message.slice(0, 140)}`).join("\n") }]
      : [{ check: "recent-errors", level: "ok", title: "No errors in the last 30 minutes" }];
  },
};

/** Run the given checks (all of them when none are named); problems first, then warnings, then the all-clears. */
export function runChecks(ctx: DiagContext, ids?: string[]): Finding[] {
  const out: Finding[] = [];
  for (const id of ids ?? Object.keys(CHECKS)) {
    try { out.push(...(CHECKS[id]?.(ctx) ?? [])); } catch (e) { out.push({ check: id, level: "warning", title: `Couldn't run the ${id} check`, detail: String(e) }); }
  }
  const rank = { problem: 0, warning: 1, ok: 2 } as const;
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

