/**
 * Apex Academy curriculum: basic to pro. Each lesson opens a practice project (or uses the
 * current one), then a coach card walks through steps; each step's `check` reads the real
 * editor state and the lesson moves on by itself when it passes. `show` does the step for
 * the learner ("Show me"), using the same commands as the UI.
 */
import type { Clip, MediaClip, Sequence, TextClip } from "@apex/contract";
import { flicksToSeconds, secondsToFlicks, solveAssembly, type AssemblyDoc } from "@apex/contract";
import type { EditorState } from "../../state/store";
import { useEditor } from "../../state/store";
import { useLayout } from "../../state/layout";
import { openSection } from "../../ui/sections";
import type { CadUiState } from "../../panels/cad/cad-state";
import type { PracticeKind } from "./practice";

export interface Ctx {
  s: EditorState;
  /** Editor state when this step started (for "did something change" checks). */
  base: EditorState;
  cad: CadUiState;
  baseCad: CadUiState;
  /** The project's main sequence id when the lesson started. */
  mainSequenceId: string;
}

export interface Step {
  text: string;
  hint?: string;
  check: (c: Ctx) => boolean;
  /** "Show me": do this step for the learner. */
  show?: () => void | Promise<void>;
  /** Can be skipped without losing the lesson (needs your own media, a model, speech…). */
  optional?: boolean;
}

export interface Lesson {
  id: string;
  track: TrackId;
  title: string;
  minutes: number;
  goal: string;
  practice: PracticeKind;
  intro: string;
  steps: Step[];
  outro: string;
  /** Related Ask Apex article ids. */
  articles?: string[];
}

export type TrackId = "basics" | "cutting" | "audio" | "graphics" | "animation" | "look" | "threeD" | "cad" | "delivery" | "pro";
export const TRACKS: { id: TrackId; title: string; level: "Basic" | "Intermediate" | "Advanced" | "Pro" }[] = [
  { id: "basics", title: "Getting around", level: "Basic" },
  { id: "cutting", title: "Cutting", level: "Basic" },
  { id: "audio", title: "Sound", level: "Basic" },
  { id: "graphics", title: "Titles and layers", level: "Intermediate" },
  { id: "animation", title: "Animation and speed", level: "Intermediate" },
  { id: "look", title: "Look: effects, colour, transitions", level: "Intermediate" },
  { id: "threeD", title: "3D scenes", level: "Advanced" },
  { id: "cad", title: "CAD parts and assemblies", level: "Advanced" },
  { id: "delivery", title: "Delivery", level: "Advanced" },
  { id: "pro", title: "Pro workflow", level: "Pro" },
];

/* ---------------- helpers ---------------- */

const S = secondsToFlicks;
const ed = () => useEditor.getState();
const run = async (id: string) => { const m = await import("../../commands"); m.run(id); };
const seek = async (sec: number) => { const m = await import("../../commands"); await m.seekTo(S(sec)); ed().set({ playhead: S(sec) }); };

export const seqOf = (s: EditorState): Sequence => s.project.sequences.find((q) => q.id === s.project.activeSequenceId) ?? s.project.sequences[0]!;
const vClips = (s: EditorState): Clip[] => seqOf(s).videoTracks.flatMap((t) => t.clips);
const aClips = (s: EditorState): Clip[] => seqOf(s).audioTracks.flatMap((t) => t.clips);
const allClips = (s: EditorState): Clip[] => [...vClips(s), ...aClips(s)];
const v1 = (s: EditorState): Clip[] => seqOf(s).videoTracks[0]?.clips ?? [];
const end = (c: Clip) => c.start + c.duration;
const frame = (s: EditorState) => { const f = seqOf(s).settings.fps; return S(f.den / f.num); };
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const media = (s: EditorState) => vClips(s).filter((c): c is MediaClip => c.type === "media");
const texts = (s: EditorState) => vClips(s).filter((c): c is TextClip => c.type === "text");
const byId = (s: EditorState, id: string) => allClips(s).find((c) => c.id === id);
const kf = (a: { keyframes?: { v: unknown }[] } | undefined, n = 1) => (a?.keyframes?.length ?? 0) >= n;
const distinctKf = (a: { keyframes?: { v: unknown }[] } | undefined) => !!a?.keyframes && a.keyframes.length >= 2 && new Set(a.keyframes.map((k) => JSON.stringify(k.v))).size >= 2;
const seqDur = (s: EditorState) => Math.max(0, ...allClips(s).map(end));
const selectFirst = (pred: (c: Clip) => boolean) => { const c = allClips(ed()).find(pred); if (c) ed().set({ selectedClips: [c.id] }); return c; };
const edit = (label: string, fn: (q: Sequence) => void) => ed().apply(label, (d) => { const q = d.sequences.find((x) => x.id === d.activeSequenceId); if (q) fn(q); });
const exportedToast = (s: EditorState) => s.toasts.some((t) => t.message === "Export finished");
const dupMedia = (s: EditorState) => { const ids = media(s).map((x) => x.mediaId); return ids.length !== new Set(ids).size; };
const demo = () => import("../../panels/cad/cad-demo");
const linkage = () => import("../../panels/cad/linkage-demo");
const asmOf = (c: Ctx): AssemblyDoc | undefined => c.s.project.assemblies?.find((a) => a.id === c.cad.activeAssemblyId);
const revolutes = (a?: AssemblyDoc) => a?.mates.filter((m) => m.type === "revolute" && !m.suppressed).length ?? 0;
const sceneOf = (s: EditorState) => s.project.scenes.find((x) => x.id === s.editingSceneId) ?? s.project.scenes[0];

/* ---------------- curriculum ---------------- */

export const LESSONS: Lesson[] = [
  /* ===== Getting around ===== */
  {
    id: "tour", track: "basics", title: "Tour the workspaces", minutes: 2, practice: "none",
    goal: "Know the four workspaces, Ask Apex and the shortcut list.",
    intro: "Apex Edit has four workspaces along the top: Edit, Color, 3D and CAD. Let's visit each one.",
    steps: [
      { text: "Click **Color** at the top (or press **Ctrl+2**). This is where you grade and watch the scopes.", check: (c) => c.s.workspace === "color", show: () => run("view.color") },
      { text: "Now open **3D** (**Ctrl+3**): scenes, cameras, characters and maps live here.", check: (c) => c.s.workspace === "scene", show: () => run("view.scene") },
      { text: "Open **CAD** (**Ctrl+4**): the Part Studio for exact, machinable parts.", check: (c) => c.s.workspace === "cad", show: () => run("view.cad") },
      { text: "Back to **Edit** (**Ctrl+1**), where most of the work happens.", check: (c) => c.s.workspace === "edit", show: () => run("view.edit") },
      { text: "Click **Ask** (or press **F1**). Type a question in plain words; it also checks your project when something's wrong.", check: (c) => c.s.dialogs.ask, show: () => run("help.ask") },
      { text: "Close Ask (Esc), then press **Ctrl+Alt+K** to see every keyboard shortcut.", check: (c) => c.s.dialogs.shortcuts && !c.s.dialogs.ask, show: async () => { ed().openDialog("ask", false); await run("edit.shortcuts"); } },
    ],
    outro: "That's the map. Everything else in the Academy happens in one of these places.",
    articles: ["shortcuts"],
  },
  {
    id: "layout", track: "basics", title: "Arrange your workspace", minutes: 2, practice: "none",
    goal: "Pop a section out into its own window, minimize one, and make the app look how you like.",
    intro: "Every section has a slim title bar with – (minimize), ⧉ (pop out) and ⋯ (more). Right-click the bar for every option.",
    steps: [
      { text: "On the **Inspector**'s title bar, click **–**. It becomes a tab on the strip along the bottom.", check: () => useLayout.getState().sections.inspector.mode === "minimized", show: () => useLayout.getState().setMode("inspector", "minimized") },
      { text: "Click the **Inspector** tab at the bottom to bring it back.", check: () => useLayout.getState().sections.inspector.mode === "docked", show: () => openSection("inspector") },
      { text: "Click **⧉** on the **Program monitor**: it opens in its own window. Drag it anywhere, even to another screen; close it to dock it back.", optional: true, check: () => useLayout.getState().sections.monitor.mode === "popped", show: () => useLayout.getState().setMode("monitor", "popped") },
      { text: "Open **View → Customize…** and try a theme, accent color or UI size.", optional: true, check: () => useLayout.getState().customizeOpen, show: () => useLayout.getState().set({ customizeOpen: true }) },
    ],
    outro: "Your arrangement is remembered. Save it under a name in Customize → Layouts, or switch to Edit, Animate or Physics any time.",
    articles: ["layout"],
  },
  {
    id: "transport", track: "basics", title: "Play, scrub and jump", minutes: 3, practice: "shots",
    goal: "Move around a timeline quickly with the keyboard.",
    intro: "A practice timeline with four shots is open. Editors rarely use the mouse to move around; these keys do it faster.",
    steps: [
      { text: "Press **Space** to play.", check: (c) => c.s.playing, show: () => run("transport.play") },
      { text: "Press **Space** again to stop.", check: (c) => !c.s.playing, show: () => run("transport.play") },
      { text: "Press **Home** to jump to the start.", check: (c) => c.s.playhead === 0 && c.base.playhead !== 0, show: () => run("transport.start"), hint: "If the playhead was already at 0, press Space for a moment first, then Home." },
      { text: "Press **↓** (down arrow) to jump to the next cut. **↑** goes back.", check: (c) => c.s.playhead > 0 && v1(c.s).some((x) => near(x.start, c.s.playhead, frame(c.s))), show: () => run("transport.nextEdit") },
      { text: "Press **→** to step one frame (**Shift+→** jumps a second).", check: (c) => c.s.playhead > c.base.playhead, show: () => run("transport.nextFrame") },
      { text: "Press **Shift+Z** to fit the whole timeline in view; **+** and **−** zoom.", check: (c) => c.s.pxPerSecond !== c.base.pxPerSecond, show: () => run("view.zoomFit") },
    ],
    outro: "Space, Home/End, ↑/↓ for cuts, ←/→ for frames, J/K/L for shuttle. You'll use these all day.",
  },
  {
    id: "import", track: "basics", title: "Import, organise and save", minutes: 3, practice: "none",
    goal: "Bring your own footage in and keep the project safe.",
    intro: "This lesson uses your current project. Have a video, photo or audio file handy.",
    steps: [
      { text: "Press **Ctrl+I** and pick a video, image or audio file (or drag files onto the Media panel).", check: (c) => c.s.project.media.length > c.base.project.media.length, show: () => run("file.import") },
      { text: "Drag it from **Media** onto the timeline (or double-click it in Media).", check: (c) => allClips(c.s).length > allClips(c.base).length, hint: "Clips land at the playhead. Linked video and audio arrive together." },
      { text: "Press **Ctrl+S** to save the project.", check: (c) => !!c.s.projectPath && !c.s.dirty, show: () => run("file.save"), hint: "Autosave keeps a recovery copy too; Ctrl+S makes the real file." },
    ],
    outro: "3D models import with Ctrl+Shift+I, and a .zip (a Sketchfab download, say) unpacks itself.",
    articles: ["import", "save"],
  },

  /* ===== Cutting ===== */
  {
    id: "split", track: "cutting", title: "Cut with S and ripple delete", minutes: 3, practice: "long",
    goal: "Split a clip, take out the middle and close the gap in one keypress.",
    intro: "One 10-second shot is on the timeline. You'll remove seconds 2 to 5.",
    steps: [
      { text: "Click the time ruler at about **2 seconds** to put the playhead there.", check: (c) => near(c.s.playhead, S(2), S(0.25)), show: () => seek(2) },
      { text: "Press **S** to split the clip at the playhead.", check: (c) => v1(c.s).length >= 2, show: () => run("clip.split") },
      { text: "Move to about **5 seconds** and press **S** again.", check: (c) => v1(c.s).length >= 3 && v1(c.s).some((x) => near(x.start, S(5), S(0.3))), show: async () => { await seek(5); await run("clip.split"); } },
      { text: "Click the middle piece to select it.", check: (c) => c.s.selectedClips.some((id) => { const x = byId(c.s, id); return !!x && x.start > S(1) && end(x) < S(6); }), show: () => { selectFirst((x) => x.start > S(1) && end(x) < S(6)); } },
      { text: "Press **Shift+Delete**: the piece goes and everything after it slides back.", check: (c) => v1(c.s).length === 2 && near(seqDur(c.s), S(7), S(0.4)), show: () => run("edit.rippleDelete"), hint: "Plain Delete leaves a gap; Alt+Backspace closes a gap at the playhead." },
    ],
    outro: "S splits, Shift+Delete ripple-deletes. With nothing selected, S cuts every track under the playhead.",
    articles: ["split", "gaps"],
  },
  {
    id: "trim", track: "cutting", title: "Trim with Q, W and the Ripple tool", minutes: 3, practice: "shots",
    goal: "Shorten clips from the keyboard and with the Ripple tool.",
    intro: "Four 3-second shots. Trimming means taking frames off a clip's start or end.",
    steps: [
      { text: "Put the playhead in the middle of **Shot 2** and press **Q**: the clip's start trims to the playhead.", check: (c) => v1(c.s).some((x) => { const b = byId(c.base, x.id); return !!b && x.duration < b.duration && x.start > b.start; }) || v1(c.s).some((x) => x.type === "media" && x.sourceIn > 0), show: async () => { const sh = v1(ed())[1]; if (sh) { await seek(flicksToSeconds(sh.start + sh.duration / 2)); await run("clip.trimStart"); } } },
      { text: "Move into another shot and press **W** to trim its end to the playhead.", check: (c) => v1(c.s).some((x) => { const b = byId(c.base, x.id); return !!b && x.duration < b.duration && x.start === b.start; }), show: async () => { const sh = v1(ed())[2]; if (sh) { await seek(flicksToSeconds(sh.start + sh.duration / 2)); await run("clip.trimEnd"); } } },
      { text: "Press **B** for the **Ripple** tool, then drag a clip's edge: the clips after it move with it.", check: (c) => c.s.tool === "ripple" && seqDur(c.s) !== seqDur(c.base), show: async () => { await run("tool.ripple"); edit("Ripple trim", (q) => { const cs = q.videoTracks[0]!.clips; const c0 = cs[0]; if (!c0) return; const d = S(1); c0.duration -= d; for (const x of cs.slice(1)) x.start -= d; }); }, hint: "Pick the tool first (B), then drag the right edge of any shot left or right." },
      { text: "Press **V** to go back to the Selection tool.", check: (c) => c.s.tool === "select", show: () => run("tool.select") },
    ],
    outro: "Q and W are the fastest trims there are. Y is the Slip tool (moves footage inside a clip), H the hand.",
    articles: ["trim"],
  },
  {
    id: "marks", track: "cutting", title: "Shuttle, markers, in and out", minutes: 2, practice: "shots",
    goal: "Review footage at speed and mark what matters.",
    intro: "J, K and L are the editor's transport: back, stop, forward (press again to go faster).",
    steps: [
      { text: "Press **L** to play forward. Press it again to go 2×.", check: (c) => c.s.playing, show: () => run("transport.l") },
      { text: "Press **K** to stop.", check: (c) => !c.s.playing, show: () => run("transport.k") },
      { text: "Press **M** to drop a marker at the playhead.", check: (c) => seqOf(c.s).markers.length > seqOf(c.base).markers.length, show: () => run("sequence.addMarker") },
      { text: "Press **I** at one spot and **O** further on: an in/out range (export and captions can use it).", check: (c) => seqOf(c.s).inPoint !== undefined && seqOf(c.s).outPoint !== undefined, show: async () => { await seek(1); await run("sequence.markIn"); await seek(7); await run("sequence.markOut"); } },
      { text: "Press **Ctrl+Shift+X** to clear in and out.", check: (c) => seqOf(c.s).inPoint === undefined && seqOf(c.s).outPoint === undefined, show: () => run("sequence.clearInOut") },
    ],
    outro: "Markers are great for beats: drop them while the music plays, then cut to them.",
    articles: ["markers"],
  },
  {
    id: "history", track: "cutting", title: "Duplicate, undo and History", minutes: 2, practice: "shots",
    goal: "Experiment freely: every change can be undone.",
    intro: "Nothing you do in Apex Edit is permanent until you want it to be.",
    steps: [
      { text: "Click a shot, then press **Ctrl+D** to duplicate it.", check: (c) => dupMedia(c.s) || allClips(c.s).length > allClips(c.base).length, show: () => { const last = v1(ed())[v1(ed()).length - 1]; if (last) ed().set({ selectedClips: [last.id] }); return run("edit.duplicate"); }, hint: "The copy lands right after the clip. Duplicating the last shot is easiest to see." },
      { text: "Press **Ctrl+Z** to undo that.", check: (c) => c.s.past.length < c.base.past.length, show: () => run("edit.undo") },
      { text: "Press **Ctrl+Shift+Z** to redo it.", check: (c) => c.s.past.length > c.base.past.length && c.s.future.length < c.base.future.length, show: () => run("edit.redo") },
      { text: "Open the **History** tab (next to the Inspector) and click an older line to jump back to it.", check: (c) => c.s.past.length < c.base.past.length, show: () => run("edit.undo"), hint: "History lists every step by name; jumping back is just a bigger undo." },
    ],
    outro: "Autosave and crash recovery have your back too: after a crash the welcome screen offers to recover.",
    articles: ["undo"],
  },

  /* ===== Sound ===== */
  {
    id: "audio", track: "audio", title: "Music, volume and fades", minutes: 4, practice: "music",
    goal: "Set levels and fade music out cleanly.",
    intro: "Two shots and a music bed on A1. Good sound matters more than most picture tricks.",
    steps: [
      { text: "Click the **music clip** on A1 to select it.", check: (c) => c.s.selectedClips.some((id) => aClips(c.s).some((x) => x.id === id)), show: () => { const a = aClips(ed())[0]; if (a) ed().set({ selectedClips: [a.id] }); } },
      { text: "In the Inspector's **Audio** section, lower the **Volume** a few dB.", check: (c) => aClips(c.s).some((x) => x.type === "media" && !!x.audio && (x.audio.gainDb.value < -0.5 || kf(x.audio.gainDb))), show: () => edit("Volume", (q) => { const a = q.audioTracks[0]?.clips[0]; if (a?.type === "media" && a.audio) a.audio.gainDb.value = -4; }) },
      { text: "Fade it out: near the end, turn on the volume **stopwatch** to add a keyframe, then move to the very end and drag Volume down to −40 dB.", check: (c) => aClips(c.s).some((x) => x.type === "media" && !!x.audio?.gainDb.keyframes && x.audio.gainDb.keyframes.length >= 2 && x.audio.gainDb.keyframes[x.audio.gainDb.keyframes.length - 1]!.v <= x.audio.gainDb.keyframes[0]!.v - 10),
        show: () => edit("Fade out", (q) => { const a = q.audioTracks[0]?.clips[0]; if (a?.type === "media" && a.audio) { const v = a.audio.gainDb.value; a.audio.gainDb.keyframes = [{ id: "fo1", t: a.duration - S(2), v, interp: "linear" }, { id: "fo2", t: a.duration, v: -60, interp: "linear" }]; } }),
        hint: "The volume line on the clip shows the fade (rubber band). Keyframes sit at clip-local times." },
      { text: "Mute track A1 with the **M** button in its header…", check: (c) => !!seqOf(c.s).audioTracks[0]?.muted, show: () => edit("Mute A1", (q) => { q.audioTracks[0]!.muted = true; }) },
      { text: "…and unmute it.", check: (c) => seqOf(c.s).audioTracks[0]?.muted === false, show: () => edit("Unmute A1", (q) => { q.audioTracks[0]!.muted = false; }) },
    ],
    outro: "The Mixer tab has every track's fader and meters; the Sounds tab is your sound-effects library.",
    articles: ["audio-volume", "sounds"],
  },

  /* ===== Titles and layers ===== */
  {
    id: "titles", track: "graphics", title: "Titles", minutes: 3, practice: "shots",
    goal: "Add and style text.",
    intro: "Text clips sit on a video track above your footage.",
    steps: [
      { text: "Press **T** to add a title at the playhead.", check: (c) => texts(c.s).length > texts(c.base).length, show: () => run("clip.addText") },
      { text: "With it selected, type your own words in the Inspector's **Text** box.", check: (c) => texts(c.s).some((t) => t.text.trim() && t.text !== "Title"), show: () => edit("Edit text", (q) => { for (const tr of q.videoTracks) for (const x of tr.clips) if (x.type === "text" && x.text === "Title") { x.text = "OPERATION NIGHTFALL"; x.name = x.text; } }) },
      { text: "Change its size or colour.", check: (c) => texts(c.s).some((t) => t.font.size.value !== 160 || kf(t.font.size) || t.fill.value.slice(0, 3).some((v) => v !== 1)), show: () => edit("Title style", (q) => { for (const tr of q.videoTracks) for (const x of tr.clips) if (x.type === "text") x.font.size.value = 120; }) },
      { text: "Open the **Titles** tab on the left and double-click a template (lower thirds, callouts…).", optional: true, check: (c) => texts(c.s).length > texts(c.base).length },
    ],
    outro: "Typewriter reveal, outlines and shadows are all in the Text section. Templates stay editable.",
    articles: ["text", "text-animation"],
  },
  {
    id: "layers", track: "graphics", title: "Layers, opacity and blend modes", minutes: 3, practice: "shots",
    goal: "Stack shots and blend them.",
    intro: "Higher video tracks draw on top of lower ones.",
    steps: [
      { text: "Add a video track: right-click a track header → **Add Video Track**.", check: (c) => seqOf(c.s).videoTracks.length > seqOf(c.base).videoTracks.length, show: () => run("sequence.addVideoTrack") },
      { text: "Drag **Shot 4** from Media onto the new top track, over Shot 1.", check: (c) => seqOf(c.s).videoTracks.slice(1).some((t) => t.clips.some((x) => x.type === "media")), show: () => edit("Layer", (q) => { const src = q.videoTracks[0]!.clips[3] ?? q.videoTracks[0]!.clips[0]; if (src) { while (q.videoTracks.length < 2) q.videoTracks.push({ ...q.videoTracks[0]!, id: "v2", name: "V2", clips: [] }); q.videoTracks[1]!.clips.push({ ...structuredClone(JSON.parse(JSON.stringify(src))), id: `layer-${Date.now()}`, start: 0 }); } }) },
      { text: "Select it and lower its **Opacity** in the Inspector's Transform section.", check: (c) => seqOf(c.s).videoTracks.slice(1).some((t) => t.clips.some((x) => "transform" in x && !!x.transform && (x.transform.opacity.value < 1 || kf(x.transform.opacity)))), show: () => edit("Opacity", (q) => { const x = q.videoTracks[1]?.clips[0]; if (x && "transform" in x && x.transform) x.transform.opacity.value = 0.5; }) },
      { text: "Try a **Blend mode** such as Screen or Overlay.", check: (c) => seqOf(c.s).videoTracks.slice(1).some((t) => t.clips.some((x) => "transform" in x && !!x.transform && x.transform.blendMode !== "normal")), show: () => edit("Blend", (q) => { const x = q.videoTracks[1]?.clips[0]; if (x && "transform" in x && x.transform) x.transform.blendMode = "screen"; }) },
    ],
    outro: "Adjustment layers (a clip that applies its effects to everything below) come up in the Look track.",
    articles: ["tracks"],
  },
  {
    id: "captions", track: "graphics", title: "Captions", minutes: 3, practice: "none",
    goal: "Caption speech automatically, coloured by speaker.",
    intro: "This lesson uses your current project: you need a clip with someone talking on the timeline.",
    steps: [
      { text: "Open the **Captions** tab on the left, pick a style and click **Generate** (or import an .srt).", optional: true,
        check: (c) => seqOf(c.s).videoTracks.some((t) => t.name === "Captions" && t.clips.length > 0), hint: "Speech is transcribed on your computer. Speaker detection colours each voice." },
      { text: "Click a caption and fix any word in the Inspector: captions are ordinary text clips.", optional: true, check: (c) => JSON.stringify(seqOf(c.s).videoTracks.find((t) => t.name === "Captions")?.clips.map((x) => x.type === "text" ? x.text : "")) !== JSON.stringify(seqOf(c.base).videoTracks.find((t) => t.name === "Captions")?.clips.map((x) => x.type === "text" ? x.text : "")) },
    ],
    outro: "Captions export as .srt too, and the same speakers drive 3D characters' lip-sync.",
    articles: ["captions", "speakers"],
  },

  /* ===== Animation and speed ===== */
  {
    id: "keyframes", track: "animation", title: "Keyframes", minutes: 4, practice: "shots",
    goal: "Animate a slow push-in with two keyframes.",
    intro: "A keyframe stores a value at a time; Apex Edit fills in the frames between.",
    steps: [
      { text: "Select **Shot 1**. In the Inspector's **Transform** section, click the **stopwatch** next to **Scale**.", check: (c) => media(c.s).some((x) => kf(x.transform?.scale)), show: async () => { await seek(0); edit("Key scale", (q) => { const x = q.videoTracks[0]!.clips[0]; if (x && "transform" in x && x.transform) x.transform.scale.keyframes = [{ id: "k1", t: 0, v: [1, 1], interp: "linear" }]; }); } },
      { text: "Move the playhead later in the same clip and set Scale to **120%**: a second keyframe appears.", check: (c) => media(c.s).some((x) => distinctKf(x.transform?.scale)), show: () => edit("Key scale", (q) => { const x = q.videoTracks[0]!.clips[0]; if (x && "transform" in x && x.transform) x.transform.scale.keyframes = [...(x.transform.scale.keyframes ?? [{ id: "k1", t: 0, v: [1, 1], interp: "linear" as const }]), { id: "k2", t: x.duration - S(0.2), v: [1.2, 1.2], interp: "linear" }]; }) },
      { text: "Animate **Position** too, for a drifting push.", check: (c) => media(c.s).some((x) => distinctKf(x.transform?.position)), show: () => edit("Key position", (q) => { const x = q.videoTracks[0]!.clips[0]; if (x && "transform" in x && x.transform) x.transform.position.keyframes = [{ id: "p1", t: 0, v: [0, 0], interp: "linear" }, { id: "p2", t: x.duration - S(0.2), v: [-80, 30], interp: "linear" }]; }) },
      { text: "Open the **graph editor** (the curve button by the keyframes) and make a key ease in or out.", optional: true, check: (c) => media(c.s).some((x) => [x.transform?.scale, x.transform?.position].some((a) => a?.keyframes?.some((k) => k.interp === "bezier"))) },
    ],
    outro: "Anything with a stopwatch can be keyframed: effect settings, volume, text size, 3D objects.",
    articles: ["keyframes"],
  },
  {
    id: "speed", track: "animation", title: "Speed changes and speed ramps", minutes: 3, practice: "shots",
    goal: "Speed a shot up, then ramp it.",
    intro: "Speed ramps (fast–slow–fast) are a signature of action edits.",
    steps: [
      { text: "Select a shot and press **Ctrl+R** for **Speed / Duration**.", check: (c) => c.s.dialogs.speed, show: () => { selectFirst((x) => x.type === "media"); return run("clip.speed"); } },
      { text: "Set it to **200%** and apply.", check: (c) => media(c.s).some((x) => x.speed !== 1), show: () => { ed().openDialog("speed", false); edit("Speed", (q) => { const x = q.videoTracks[0]!.clips[0]; if (x?.type === "media") { x.speed = 2; x.duration = Math.round(x.duration / 2); } }); } },
      { text: "Select a shot and pick a preset in the Inspector's **Speed ramp** section (or key it yourself).", check: (c) => media(c.s).some((x) => kf(x.speedRamp, 2)), show: () => edit("Speed ramp", (q) => { const x = q.videoTracks[0]!.clips[1]; if (x?.type === "media") x.speedRamp = { value: 1, keyframes: [{ id: "r1", t: 0, v: 2, interp: "bezier" }, { id: "r2", t: Math.round(x.duration / 2), v: 0.3, interp: "bezier" }, { id: "r3", t: x.duration, v: 2, interp: "bezier" }] }; }) },
    ],
    outro: "Turn on frame blending or optical flow in the clip settings for smooth slow motion.",
    articles: ["speed", "speed-ramp"],
  },

  /* ===== Look ===== */
  {
    id: "effects", track: "look", title: "Effects, colour and Looks", minutes: 4, practice: "shots",
    goal: "Add an effect, grade colour and apply a one-click Look.",
    intro: "Effects stack top to bottom on each clip; every setting can be keyframed.",
    steps: [
      { text: "Select a shot. In the Inspector's **Effects** section click **+** and add any effect.", check: (c) => vClips(c.s).some((x) => x.effects.length > (byId(c.base, x.id)?.effects.length ?? 0)), show: () => edit("Add effect", (q) => { const x = q.videoTracks[0]!.clips[0]; if (x) x.effects.push({ id: `fx${Date.now()}`, type: "color.basic", enabled: true, params: { exposure: { value: 0.2 }, contrast: { value: 15 } } }); }) },
      { text: "Go to **Color** (**Ctrl+2**) and adjust the grade while watching the scopes.", check: (c) => c.s.workspace === "color", show: () => run("view.color") },
      { text: "Pick a **Look** from the Effects section's **+ Look** menu (night vision, thermal…).", check: (c) => vClips(c.s).some((x) => x.effects.length >= (byId(c.base, x.id)?.effects.length ?? 0) + 3), hint: "A Look is a stack of normal effects, so you can tweak each one.", show: async () => { await run("view.edit"); const { LOOKS } = await import("../looks"); const look = LOOKS.find((l) => l.id === "thermal") ?? LOOKS[0]!; edit(`Look: ${look.label}`, (q) => { const x = q.videoTracks[0]!.clips[1] ?? q.videoTracks[0]!.clips[0]; if (x) x.effects.push(...look.build(q.settings.width / q.settings.height)); }); } },
      { text: "Press **Ctrl+1**, then add an **adjustment layer** above the shots to grade them all at once.", check: (c) => vClips(c.s).some((x) => x.type === "adjustment"), show: async () => { await run("view.edit"); await run("clip.addAdjustment"); } },
    ],
    outro: "Masks (+ Mask) limit any effect stack to a shape; the tracker can make a mask follow something.",
    articles: ["effects", "looks", "color", "adjustment"],
  },
  {
    id: "transitions", track: "look", title: "Transitions", minutes: 2, practice: "shots",
    goal: "Blend between shots.",
    intro: "Hard cuts are usually best; transitions are for changes of time or place.",
    steps: [
      { text: "Put the playhead on a cut between two shots and press **Ctrl+T**.", check: (c) => vClips(c.s).some((x) => !!x.transitionIn), show: async () => { const sh = v1(ed())[1]; if (sh) await seek(flicksToSeconds(sh.start)); await run("clip.addTransition"); } },
      { text: "Select the clip after the cut and change the transition's length or type in the Inspector.", show: () => edit("Transition length", (q) => { for (const x of q.videoTracks[0]!.clips) if (x.transitionIn) x.transitionIn.duration = Math.round(x.transitionIn.duration * 2); }), check: (c) => vClips(c.s).some((x) => { const b = byId(c.base, x.id); return !!x.transitionIn && !!b?.transitionIn && (x.transitionIn.duration !== b.transitionIn.duration || x.transitionIn.type !== b.transitionIn.type); }) },
    ],
    outro: "Whips, glitches and flashes live in the same list.",
    articles: ["transitions"],
  },
  {
    id: "masks", track: "look", title: "Masks", minutes: 3, practice: "shots",
    goal: "Limit an effect to part of the frame.",
    intro: "A mask cuts a clip to a shape, with soft edges.",
    steps: [
      { text: "Select a shot and choose **Ellipse** in the Effects section's **+ Mask** menu.", show: async () => { const { maskPreset } = await import("../../panels/MaskOverlay"); edit("Add Ellipse mask", (q) => { const x = q.videoTracks[0]!.clips[0]; if (x) x.effects.push({ id: `mask${Date.now()}`, type: "utility.mask", enabled: true, params: maskPreset("ellipse", q.settings.width / q.settings.height) }); }); }, check: (c) => vClips(c.s).some((x) => x.effects.some((f) => f.type === "utility.mask")) },
      { text: "Soften it: raise **Feather** in the mask settings (or drag the mask's handles in the monitor).", show: () => edit("Mask feather", (q) => { for (const x of q.videoTracks[0]!.clips) for (const f of x.effects) if (f.type === "utility.mask") { const k = Object.keys(f.params).find((n) => /feather/i.test(n)); if (k) f.params[k] = { value: 60 }; else f.params.feather = { value: 60 }; } }), check: (c) => vClips(c.s).some((x) => x.effects.some((f) => f.type === "utility.mask" && JSON.stringify(f.params) !== JSON.stringify(byId(c.base, x.id)?.effects.find((g) => g.id === f.id)?.params))) },
    ],
    outro: "Put a shot on a higher track with a mask to reveal only part of it: the base of most composites.",
    articles: ["masks"],
  },

  /* ===== 3D ===== */
  {
    id: "scene", track: "threeD", title: "Your first 3D scene", minutes: 4, practice: "blank",
    goal: "Make a scene with a camera and a light, and put it on the timeline.",
    intro: "3D scenes are clips like any other: edit them into your timeline.",
    steps: [
      { text: "Open **3D** (**Ctrl+3**): a new scene is made and placed on the timeline for you.", check: (c) => c.s.workspace === "scene" && c.s.project.scenes.length > 0, show: () => run("view.scene") },
      { text: "Add a **camera** (the camera button in the scene toolbar).", check: (c) => (sceneOf(c.s)?.objects.filter((o) => o.kind === "camera").length ?? 0) > (sceneOf(c.base)?.objects.filter((o) => o.kind === "camera").length ?? 0), show: () => run("scene.addCamera") },
      { text: "Add a **light**.", check: (c) => (sceneOf(c.s)?.objects.filter((o) => o.kind === "light").length ?? 0) > (sceneOf(c.base)?.objects.filter((o) => o.kind === "light").length ?? 0), show: () => run("scene.addLight") },
      { text: "Bring in a model: **Ctrl+Shift+I** for your own file, or the **Maps**/**Assets** tabs.", optional: true, check: (c) => (sceneOf(c.s)?.objects.some((o) => o.kind === "model")) ?? false },
      { text: "Press **Ctrl+1**: the scene is a clip on your timeline.", check: (c) => c.s.workspace === "edit" && vClips(c.s).some((x) => x.type === "scene3d"), show: () => run("view.edit") },
    ],
    outro: "Right-drag orbits, middle-drag pans, the wheel zooms. W/E/R switch move/rotate/scale gizmos.",
    articles: ["3d-start", "3d-maps", "3d-assets"],
  },
  {
    id: "camera", track: "threeD", title: "Animate a camera move", minutes: 4, practice: "none",
    goal: "Keyframe a camera dolly.",
    intro: "Uses the scene from the previous lesson (or any scene with a camera).",
    steps: [
      { text: "In **3D**, select the camera and turn on **Auto-key** (**Shift+K**).", check: (c) => c.s.autoKey, show: () => run("scene.toggleAutoKey") },
      { text: "Move the scene playhead, then drag the camera: Apex Edit keys its position.", show: () => ed().apply("Camera move", (d) => { const sc = d.scenes.find((x) => x.id === ed().editingSceneId) ?? d.scenes[0]; const cam = sc?.objects.find((o) => o.kind === "camera"); if (cam && sc) { const p = cam.transform.position.value; cam.transform.position.keyframes = [{ id: "c1", t: 0, v: p, interp: "bezier" }, { id: "c2", t: Math.min(sc.duration, S(4)), v: [p[0] - 2, p[1], p[2] - 2], interp: "bezier" }]; } }), check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "camera" && distinctKf(o.transform.position))), hint: "Use the move gizmo (W). Each change at a new time makes a keyframe." },
      { text: "Look through it: pick the camera as the view in the viewport's camera menu.", optional: true, check: (c) => c.s.sceneViewCamera !== "editor" },
    ],
    outro: "The Animation editor (timeline under the viewport) shows every key; the graph editor shapes the motion.",
    articles: ["3d-cameras", "3d-camera-shots"],
  },
  {
    id: "characters", track: "threeD", title: "Characters: posing, ragdolls and lip-sync", minutes: 5, practice: "none",
    goal: "Pose a rigged character, hit it with physics and make it talk.",
    intro: "Needs a rigged character model in a scene (Mixamo, VRM, or any glTF/FBX with bones).",
    steps: [
      { text: "Select the character and open its **Bones** in the Inspector; rotate a bone with the gizmo and key the pose.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && JSON.stringify(o).includes("\"poses\"") && JSON.stringify(o) !== JSON.stringify(c.base.project.scenes.find((b) => b.id === sc.id)?.objects.find((x) => x.id === o.id)))) },
      { text: "In **Physics**, set the character to **Ragdoll** and add a hit: bake to see it fall (try the cartoon launch for over-the-top hits).", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && JSON.stringify(o).includes("ragdoll"))) },
      { text: "In **Lip-sync**, pick a dialogue clip and click **Analyse**: the mouth follows the voice.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && JSON.stringify(o).includes("morph"))) },
    ],
    outro: "Speaker detection can tell each character which voice is theirs.",
    articles: ["3d-posing", "3d-physics", "3d-face"],
  },
  {
    id: "touch-physics", track: "threeD", title: "Things that touch, squish and swing", minutes: 6, practice: "none",
    goal: "Pose with real joints, make models collide, throw something soft, and give a character flesh and hair that move.",
    intro: "Needs a scene with a rigged character and any other model (a prop, a slice of pizza, a cushion).",
    steps: [
      { text: "Select the character, click **Pose bones**, press **W** and pull a hand: knees and elbows only bend their natural way. Press **P** on a hand to pin it (red diamond), then pull the hips.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && Object.keys(o.poses).length > 0)) },
      { text: "Drag another model into the character: it stops at contact and slides along. Hold **Alt** to pass through. (**Models collide** is in the scene's Physics section.)", optional: true, check: () => true },
      { text: "Select the prop and turn on **Physics → Soft body**. Click **Paint properties**, pick **Stiffness**, and paint the parts that should stay firm red.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && !!o.softBody?.enabled)) },
      { text: "Click **Drag to throw** and drag from the prop (Shift-drag for spin), then play: it flies, lands and flops.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && !!o.softBody?.velocity)) },
      { text: "On the character, turn on **Soft flesh**; paint cheeks and belly soft and jiggly. Keyframe a fist (any prop with Rigid body → Kinematic) into the face: it dents and springs back.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && !!o.flesh?.enabled)) },
      { text: "Under **Spring chains**, add a hair, ponytail or strap chain (or select any bone and add it): it droops and swings when the body moves.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && !!o.springs?.length)) },
    ],
    outro: "Everything here bakes with the rest of the physics, so renders and exports show exactly what you saw. Memory (soft bodies) decides whether dents stay: 0 springs back like flesh, 1 keeps them like clay.",
    articles: ["3d-posing", "3d-collide", "3d-soft", "3d-flesh"],
  },
  {
    id: "my-moves", track: "threeD", title: "Copy motion and build your moves", minutes: 5, practice: "none",
    goal: "Copy a walk onto your character, save it as a move, then reuse it bigger, faster and in place.",
    intro: "Needs a scene with a rigged humanoid (Mixamo, VRM or similar) and the mannequin or a motion capture file to copy from.",
    steps: [
      { text: "Select your character, open **Animation** and click **Copy from…**. Pick the mannequin or your motion capture file and a clip, then click **Bake**.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && Object.values(o.poses ?? {}).some((p) => (p.rotation.keyframes?.length ?? 0) > 2))) },
      { text: "Open **My moves**, click **Save as move…**, give it a name and click **Save move**.", optional: true, check: () => true },
      { text: "Move the playhead on, set **Repeat** to 3 and **Size** to bigger, then click your move. Try **In place** for moves that shouldn't travel, and **[** and **]** to hop between keys and tweak a pose.", optional: true, check: () => true },
    ],
    outro: "Copied motion and moves are plain keyframes, so anything you change stays editable. Your moves work on any character, whatever its skeleton.",
    articles: ["3d-moves", "3d-posing"],
  },
  {
    id: "capture-moves", track: "threeD", title: "Capture your own moves", minutes: 6, practice: "none",
    goal: "Film yourself, track the video, check the result and put it on your character as a new take.",
    intro: "Needs a scene with a rigged humanoid and a short video of you: phone on a tripod, whole body in frame, about 3 to 4 m away, one action per take.",
    steps: [
      { text: "Import your video. Select your character, open **Animation** and click **Capture from video…**. The first time, click **Download engine** (about 40 MB, once).", optional: true, check: () => true },
      { text: "Pick your video and click **Track**. The readout shows how many frames a second your computer tracks. You only track once; every setting after this is instant.", optional: true, check: () => true },
      { text: "Scrub through: your video with the tracked points on the left, the solved body on the right. Red patches in the strip under the scrubber are where the tracker was unsure.", optional: true, check: () => true },
      { text: "Trim the start and end, set **Smoothing**, keep **Lock feet** on for walks, and pick **In place** or **Moving**. If arms jitter in one part, trim to it and **Re-run** the arms with more smoothing.", optional: true, check: () => true },
      { text: "Click **Apply as new take**. The character's earlier animation is kept: switch between takes under **Take** in the Animation section.", optional: true, check: (c) => c.s.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && (o.takes?.length ?? 0) > 0)) },
    ],
    outro: "Captured motion is ordinary keys, so you can fix any frame by hand, save it to My moves or copy it onto another character.",
    articles: ["3d-capture", "3d-moves"],
  },

  /* ===== CAD ===== */
  {
    id: "cad-first", track: "cad", title: "Your first part", minutes: 5, practice: "none",
    goal: "Sketch, dimension and extrude a 50 × 30 × 10 mm block.",
    intro: "The Part Studio works like Onshape: sketch on a plane, dimension it, then turn it into a solid.",
    steps: [
      { text: "Open **CAD** (**Ctrl+4**) and click **New Part Studio**.", check: (c) => c.s.workspace === "cad" && (c.s.project.parts?.length ?? 0) > 0, show: async () => { await run("view.cad"); const m = await import("../../panels/cad/PartStudio"); if (!ed().project.parts?.length) m.newPartStudio(); } },
      { text: "Click **Sketch** (**Shift+S**), press **R** and click two opposite corners.", show: async () => (await demo()).demoRectangle(), check: (c) => (c.s.project.parts ?? []).some((p) => p.features.some((f) => f.type === "sketch" && f.curves.filter((x) => x.type === "line").length >= 4)) },
      { text: "Press **D**, click the bottom line, type **50** and press Enter.", show: async () => (await demo()).demoDimension("h", 50), check: (c) => (c.s.project.parts ?? []).some((p) => p.features.some((f) => f.type === "sketch" && f.constraints.some((k) => k.type === "distance" && near(k.value, 50, 1e-6)))) },
      { text: "Dimension a side **30**, then click **Done**.", show: async () => (await demo()).demoDimension("v", 30, true), check: (c) => !c.cad.sketchId && (c.s.project.parts ?? []).some((p) => p.features.some((f) => f.type === "sketch" && f.constraints.some((k) => k.type === "distance" && near(k.value, 30, 1e-6)))) },
      { text: "Click **Extrude** (**Shift+E**), type **10** for the depth and press Enter.", show: async () => (await demo()).demoExtrude(10), check: (c) => (c.cad.build?.bodies ?? []).some((b) => near(b.volume, 15000, 1e-3)), hint: "The volume shows bottom-left: 15000 mm³ when it's exact." },
    ],
    outro: "Blue sketch lines can still move; add dimensions and constraints until they turn white (fully defined).",
    articles: ["cad-start", "cad-sketch"],
  },
  {
    id: "cad-finish", track: "cad", title: "Holes, fillets and STEP export", minutes: 5, practice: "none",
    goal: "Finish the block and export it for machining.",
    intro: "Continues with your block from the previous lesson.",
    steps: [
      { text: "Click the block's top face, press **Shift+S**, press **P** and click where a hole goes. Click **Done**.", show: async () => (await demo()).demoHoleSketch(), check: (c) => (c.s.project.parts ?? []).some((p) => p.features.filter((f) => f.type === "sketch").length >= 2) },
      { text: "Click **Hole** (**Shift+H**), set the diameter and press Enter.", show: async () => (await demo()).demoHole(6), check: (c) => (c.s.project.parts ?? []).some((p) => p.features.some((f) => f.type === "hole")) && !Object.keys(c.cad.build?.errors ?? {}).length },
      { text: "Click **Fillet** (**Shift+F**), click a few edges, set the radius, press Enter.", show: async () => (await demo()).demoFillet(2), check: (c) => (c.s.project.parts ?? []).some((p) => p.features.some((f) => f.type === "fillet" && f.edges.length > 0)) && !Object.keys(c.cad.build?.errors ?? {}).length },
      { text: "Click **Export STEP** and save it. Apex Edit reads the file back to check it matches.", show: async () => { const m = await import("../../panels/cad/PartStudio"); await m.exportActive("step"); }, check: (c) => !!c.cad.lastExport && c.cad.lastExport.format === "step" && c.cad.lastExport.at !== c.baseCad.lastExport?.at },
    ],
    outro: "STEP keeps exact geometry for CNC and CAD; Export STL is for slicers; Send to 3D drops the part into a scene.",
    articles: ["cad-features", "cad-export"],
  },
  {
    id: "cad-linkage", track: "cad", title: "A moving linkage", minutes: 8, practice: "none",
    goal: "Assemble a four-bar linkage, drive its crank and animate it.",
    intro: "Assemblies join Part Studios with mates. This lesson adds four practice links to your project (a base with a post, a crank, a coupler and a rocker) and turns them into a working mechanism.",
    steps: [
      { text: "Click **Show me** to add the four practice links as Part Studios (Link base, Crank, Coupler, Rocker).", show: async () => (await linkage()).addLinkageParts(), check: (c) => ["Link base", "Crank", "Coupler", "Rocker"].every((n) => (c.s.project.parts ?? []).some((p) => p.name === n)) },
      { text: "Click **+ Assembly**, then **Insert** (**I**) each link: **Link base** first (it becomes the fixed anchor), then Crank, Coupler and Rocker.", show: async () => (await linkage()).demoInsertLinks(), check: (c) => (asmOf(c)?.instances.length ?? 0) >= 4 },
      { text: "Click **Revolute** (**Shift+R**), click the hole rim at the base's left end, then a hole rim on the Crank and click **Add**. Join Crank to Coupler and Coupler to Rocker the same way.", show: async () => (await linkage()).demoChain(), check: (c) => revolutes(asmOf(c)) >= 3, hint: "Flip (on by default) stacks each link on top of the last." },
      { text: "Close the loop: a **Revolute** from the Rocker's free hole to the top of the base's post. The chain folds to fit and the status reads **1 degree of freedom**.", show: async () => (await linkage()).demoCloseLoop(),
        check: (c) => { const a = asmOf(c); if (!a || revolutes(a) < 4) return false; const s = solveAssembly(a); return (s.closing?.length ?? 0) > 0 && !Object.values(s.status).includes("conflict") && s.dof === 1; } },
      { text: "Double-click the crank's mate, tick **Drive**, set the angle to **90** and click **Apply**. The other links follow.", show: async () => (await linkage()).demoDrive(90), check: (c) => !!asmOf(c)?.mates.some((m) => m.drive && m.type !== "fastened") },
      { text: "Click ◆ on the crank's mate, drag the time slider to **2 s**, set the angle **360°** higher and press **Play**.", show: async () => (await linkage()).demoAnimate(), check: (c) => !!asmOf(c)?.mates.some((m) => m.drive && distinctKf(m.value)) },
    ],
    outro: "Swap the rocker for a Slider mate and you have a slider-crank (an engine's piston). Send to 3D keeps the mates, so the linkage animates in a scene too.",
    articles: ["cad-assembly", "cad-linkage"],
  },

  /* ===== Delivery ===== */
  {
    id: "export", track: "delivery", title: "Export your video", minutes: 3, practice: "shots",
    goal: "Render an MP4.",
    intro: "Presets pick sensible settings for YouTube, archives and more.",
    steps: [
      { text: "Click **Export** (top right, or **Ctrl+M**).", check: (c) => c.s.dialogs.export, show: () => run("file.export") },
      { text: "Pick a preset, choose where to save and click **Export**. Wait for it to finish.", check: (c) => exportedToast(c.s), hint: "Hardware encoders (NVENC and friends) are used when your computer has them." },
    ],
    outro: "Set in and out points first to export just a range. Ctrl+Shift+E exports the current frame as a PNG.",
    articles: ["export"],
  },
  {
    id: "settings", track: "delivery", title: "4K, 120 fps and HDR", minutes: 2, practice: "none",
    goal: "Set up a sequence for high-end delivery.",
    intro: "Uses your current project.",
    steps: [
      { text: "Open **Sequence Settings** (File → Project Settings).", check: (c) => c.s.dialogs.sequenceSettings, show: () => run("sequence.settings") },
      { text: "Set **3840 × 2160** at **120 fps** and apply.", show: () => { ed().openDialog("sequenceSettings", false); edit("Sequence settings", (q) => { q.settings.width = 3840; q.settings.height = 2160; q.settings.fps = { num: 120, den: 1 }; }); }, check: (c) => seqOf(c.s).settings.width === 3840 && seqOf(c.s).settings.fps.num / seqOf(c.s).settings.fps.den >= 119 },
      { text: "Delivering HDR? Choose **Rec.2020 PQ** or **HLG** as the colour space.", optional: true, check: (c) => /pq|hlg/.test(seqOf(c.s).settings.colorSpace) },
    ],
    outro: "Turn on proxies in Preferences if 4K plays slowly: export always uses the originals.",
    articles: ["sequence-settings", "hdr", "proxies"],
  },

  /* ===== Pro ===== */
  {
    id: "nesting", track: "pro", title: "Nested sequences and multicam", minutes: 4, practice: "shots",
    goal: "Group clips into one, and cut between camera angles.",
    intro: "Nesting turns several clips into one clip you can move, scale or grade as a unit.",
    steps: [
      { text: "Select two shots (click one, **Shift+click** the other).", check: (c) => c.s.selectedClips.length >= 2, show: () => { const cs = v1(ed()).slice(0, 2).map((x) => x.id); ed().set({ selectedClips: cs }); } },
      { text: "Press **Alt+N** to nest them.", check: (c) => vClips(c.s).some((x) => x.type === "sequence"), show: () => run("clip.nest") },
      { text: "Double-click the nested clip to open it.", check: (c) => c.s.project.activeSequenceId !== c.mainSequenceId, show: () => { selectFirst((x) => x.type === "sequence"); return run("sequence.openNested"); } },
      { text: "Press **Alt+↑** to go back to the main sequence.", check: (c) => c.s.project.activeSequenceId === c.mainSequenceId, show: () => run("sequence.parent") },
      { text: "Have several camera angles? Select them and press **Alt+M** for a multicam clip, then **1–9** to cut between angles while it plays.", optional: true, check: (c) => c.s.project.sequences.some((q) => q.multicam) },
    ],
    outro: "Multicam syncs angles by their sound automatically.",
    articles: ["nest", "multicam"],
  },
  {
    id: "capstone", track: "pro", title: "Capstone: a 30-second cinematic edit", minutes: 15, practice: "edit",
    goal: "Put it all together in the reference style.",
    intro: "Four shots, a title and a 120 BPM music bed. Cut it like an action trailer: fast cuts on the beat, a speed ramp, a moody look, a fade.",
    steps: [
      { text: "Cut to the beat: get to at least **8 shots** on V1 (split with S, duplicate with Ctrl+D, trim with Q/W).", check: (c) => v1(c.s).length >= 8, hint: "At 120 BPM a beat is 0.5 s: put markers on beats with M while it plays, then cut to them." },
      { text: "Rename the title to your own operation name.", check: (c) => texts(c.s).some((t) => t.text !== "OPERATION NIGHTFALL" && t.text.trim().length > 0) },
      { text: "Give a shot a speed ramp or speed change.", check: (c) => media(c.s).some((x) => x.speed !== 1 || kf(x.speedRamp, 2)) },
      { text: "Set the mood with a **Look** (+ Look) or your own grade.", check: (c) => vClips(c.s).some((x) => x.effects.length >= 1) || vClips(c.s).some((x) => x.type === "adjustment") },
      { text: "Fade the music out at the end.", check: (c) => aClips(c.s).some((x) => x.type === "media" && kf(x.audio?.gainDb, 2)) },
      { text: "Add one transition where the story jumps.", check: (c) => vClips(c.s).some((x) => !!x.transitionIn) },
      { text: "Export it.", check: (c) => exportedToast(c.s), show: () => run("file.export") },
    ],
    outro: "That's the whole workflow. Keep going with your own footage, and press F1 whenever you're stuck.",
    articles: ["export"],
  },
];

export const lessonById = (id: string): Lesson | undefined => LESSONS.find((l) => l.id === id);
export const nextLesson = (id: string): Lesson | undefined => { const i = LESSONS.findIndex((l) => l.id === id); return i >= 0 ? LESSONS[i + 1] : undefined; };
