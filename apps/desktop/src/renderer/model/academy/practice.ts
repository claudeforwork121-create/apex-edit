/**
 * Apex Academy practice projects: generated "shot cards" (PNG stills) and a music bed (WAV),
 * imported through the normal pipeline and laid out on a fresh timeline.
 */
import type { MediaAsset, Project } from "@apex/contract";
import { secondsToFlicks } from "@apex/contract";
import { useEditor } from "../../state/store";
import { engine } from "../../engine";
import { clipsForAsset, newProject, newTextClip, newTrack } from "../factory";

export type PracticeKind = "none" | "shots" | "long" | "music" | "edit" | "blank";

const ed = () => useEditor.getState();
const S = secondsToFlicks;

const PALETTE: [string, string][] = [
  ["#1d3557", "Shot 1 · Wide"], ["#6a040f", "Shot 2 · Close-up"], ["#2d6a4f", "Shot 3 · Over the shoulder"],
  ["#7b2cbf", "Shot 4 · Drone"], ["#b5651d", "Shot 5 · Detail"], ["#264653", "Shot 6 · Reaction"],
];

async function folder(): Promise<string> {
  const base = await window.apex.getAutosaveDir();
  return window.apex.pathResolve(base, "..", "Apex Academy");
}

/** A 1920×1080 PNG card with a big label and a grid, so cuts and moves are easy to see. */
async function shotCard(color: string, label: string, n: number): Promise<Uint8Array> {
  const c = new OffscreenCanvas(1920, 1080); const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 1920, 1080); grad.addColorStop(0, color); grad.addColorStop(1, "#0b0b0b");
  g.fillStyle = grad; g.fillRect(0, 0, 1920, 1080);
  g.strokeStyle = "rgba(255,255,255,0.12)"; g.lineWidth = 2;
  for (let x = 0; x <= 1920; x += 160) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 1080); g.stroke(); }
  for (let y = 0; y <= 1080; y += 160) { g.beginPath(); g.moveTo(0, y); g.lineTo(1920, y); g.stroke(); }
  g.fillStyle = "rgba(255,255,255,0.9)"; g.font = "700 120px Inter, Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(label, 960, 500);
  g.font = "500 48px Inter, Arial, sans-serif"; g.fillStyle = "rgba(255,255,255,0.6)"; g.fillText(`Apex Academy practice card ${n}`, 960, 640);
  const blob = await c.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
}

/** A 16 s, 120 BPM music bed: kick on every beat, a bass note per bar, a hat on the off-beats. Stereo 48 kHz 16-bit. */
export function musicWav(seconds = 16): Uint8Array {
  const sr = 48000, n = Math.floor(seconds * sr); const data = new Int16Array(n * 2);
  const beat = 0.5; const bass = [55, 55, 65.41, 49];
  for (let i = 0; i < n; i++) {
    const t = i / sr; const b = t % beat; const bar = Math.floor(t / (beat * 4)) % 4;
    const kick = Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-b * 30)) * b) * Math.exp(-b * 9) * 0.6;
    const off = (t + beat / 2) % beat; const hat = (Math.random() * 2 - 1) * Math.exp(-off * 60) * 0.12;
    const bs = Math.sin(2 * Math.PI * bass[bar]! * t) * 0.18 * (0.6 + 0.4 * Math.exp(-((t % (beat * 4)) * 2)));
    const fade = Math.min(1, t / 0.05, (seconds - t) / 0.3);
    const v = Math.max(-1, Math.min(1, (kick + hat + bs) * fade));
    data[i * 2] = data[i * 2 + 1] = Math.round(v * 32767);
  }
  const bytes = new Uint8Array(44 + data.byteLength); const dv = new DataView(bytes.buffer);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
  w(0, "RIFF"); dv.setUint32(4, 36 + data.byteLength, true); w(8, "WAVE"); w(12, "fmt "); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 2, true); dv.setUint32(24, sr, true); dv.setUint32(28, sr * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  w(36, "data"); dv.setUint32(40, data.byteLength, true); bytes.set(new Uint8Array(data.buffer), 44);
  return bytes;
}

async function writeAndImport(files: { name: string; bytes: Uint8Array }[]): Promise<MediaAsset[]> {
  const dir = await folder(); const out: MediaAsset[] = [];
  for (const f of files) {
    const path = await window.apex.pathResolve(dir, f.name);
    if (!(await window.apex.fileExists(path))) await window.apex.writeBinaryFile(path, f.bytes);
    out.push(await engine.importFile(path));
  }
  return out;
}

/**
 * Replace the current project with a practice project (asks to save unsaved work first).
 * Resolves false if the user cancelled.
 */
export async function openPractice(kind: PracticeKind, lessonTitle: string): Promise<boolean> {
  if (kind === "none") return true;
  if (ed().dirty) {
    const choice = await window.apex.askSaveChanges(ed().project.name);
    if (choice === "cancel") return false;
    if (choice === "save") {
      const { saveProjectCmd } = await import("../../commands");
      if (!(await saveProjectCmd(false))) return false;
    }
  }
  const p: Project = newProject(`Academy · ${lessonTitle}`);
  const q = p.sequences[0]!;
  const need = kind === "blank" ? 0 : kind === "long" ? 1 : kind === "music" ? 2 : 4;
  const cards = await Promise.all(PALETTE.slice(0, need).map(([c, l], i) => shotCard(c, l, i + 1)));
  const files = cards.map((bytes, i) => ({ name: `practice-shot-${i + 1}.png`, bytes }));
  if (kind === "music" || kind === "edit") files.push({ name: "practice-music.wav", bytes: musicWav(16) });
  const assets = files.length ? await writeAndImport(files) : [];
  p.media.push(...assets);
  const shots = assets.filter((a) => a.kind === "image"); const music = assets.find((a) => a.kind === "audio");
  if (kind === "long" && shots[0]) {
    const v = clipsForAsset(shots[0], 0).video!; v.duration = S(10); q.videoTracks[0]!.clips.push(v);
  } else if (kind === "shots" || kind === "music" || kind === "edit") {
    let t = 0;
    for (const a of shots) { const v = clipsForAsset(a, t).video!; v.duration = S(kind === "edit" ? 4 : 3); q.videoTracks[0]!.clips.push(v); t += v.duration; }
    if (music) {
      const m = clipsForAsset(music, 0).audio!; while (q.audioTracks.length < 1) q.audioTracks.push(newTrack("audio", 0));
      q.audioTracks[0]!.clips.push(m);
    }
    if (kind === "edit") {
      while (q.videoTracks.length < 2) q.videoTracks.push(newTrack("video", q.videoTracks.length));
      q.videoTracks[1]!.clips.push({ ...newTextClip(S(0.5), "OPERATION NIGHTFALL"), duration: S(3) });
    }
  }
  ed().loadProject(p, null);
  return true;
}
