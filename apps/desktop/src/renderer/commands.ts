/**
 * Every user action lives here, keyed by command id. Menus, keyboard shortcuts,
 * toolbar buttons and context menus all call `run(id)` so they behave the same.
 */
import { isZip, pickArchiveImports } from "./model/archive-import";
import { useLayout, SECTIONS, BUILTIN_LAYOUTS } from "./state/layout";
import { openSection, applyLayoutNamed } from "./ui/sections";
import { produce } from "immer";
import type { Project, Flicks, MediaAsset, Clip, Color } from "@apex/contract";
import { PROJECT_FORMAT_VERSION, secondsToFlicks, snapToFrame, mannequinParams, type MannequinParams } from "@apex/contract";
import { mannequinFileName } from "./model/mannequin";
import { useEditor, activeSequence, frameFlicks, getState } from "./state/store";
import { engine } from "./engine";
import {
  newProject, newSequence, newTrack, clipsForAsset, newTextClip, newSolidClip, newAdjustmentClip, newScene,
  newSceneClip, newCamera, newLight, newEmpty, newModelObject, newId,
} from "./model/factory";
import {
  splitAt, deleteClips, expandLinked, findClip, placeClip, sequenceDuration, trimClip, clipEnd, closeGapAt, allTracks,
} from "./model/edit";

import { createMulticam, cutToAngle, nestClips } from "./model/nesting";
import { onsetEnvelope, syncOffset } from "./model/av-sync";

const PROJECT_FILTER = [{ name: "Apex Edit Project", extensions: ["apex"] }];

/* ------------------------------------------------------------------ */
/* Nested sequences & multicam                                        */
/* ------------------------------------------------------------------ */

function nestCmd() {
  const s = ed();
  if (!s.selectedClips.length) { s.toast("info", "Select clips to nest first"); return; }
  const ids = selectedSet();
  let nid: string | null = null;
  s.apply("Nest", (d) => { nid = nestClips(d, d.activeSequenceId, ids); });
  if (nid) { ed().set({ selectedClips: [] }); ed().toast("success", "Nested into a new sequence", "Double-click it to open; Alt+Up goes back."); }
}

async function multicamCmd() {
  const s = ed(), q = seq();
  const ids = selectedSet();
  const cams = allTracks(q).flatMap((t) => t.clips).filter((c) => ids.has(c.id) && c.type === "media" && c.stream === "video");
  if (cams.length < 2) { s.toast("info", "Select two or more camera clips", "Each becomes one angle; their sound is used to sync them."); return; }
  // Sync by sound: each camera's own audio (linked clip, else the media's audio) against the first.
  const offsets = new Map<string, number>();
  let synced = 0;
  if (engine.getAudioSamples) {
    try {
      const SR = 4000, envs = await Promise.all(cams.map(async (c) => {
        if (c.type !== "media") return null;
        const asset = s.project.media.find((m) => m.id === c.mediaId);
        if (!asset?.audio) return null;
        const len = c.duration * (c.speed || 1);
        return onsetEnvelope(await engine.getAudioSamples!(c.mediaId, c.sourceIn, c.sourceIn + len, { sampleRate: SR }), SR);
      }));
      const ref = envs[0];
      cams.forEach((c, i) => {
        const e = envs[i];
        if (i === 0) { offsets.set(c.id, 0); return; }
        const r = ref && e ? syncOffset(ref, e) : null;
        if (r && r.score > 0.15) { offsets.set(c.id, r.offset); synced++; }
        else offsets.set(c.id, (c.start - cams[0]!.start) / 705_600_000); // keep timeline spacing
      });
    } catch { offsets.clear(); }
  }
  let mid: string | null = null;
  ed().apply("Create Multicam", (d) => { mid = createMulticam(d, d.activeSequenceId, ids, offsets.size ? offsets : undefined); });
  if (!mid) { ed().toast("warning", "Couldn't make a multicam clip from that selection"); return; }
  ed().set({ selectedClips: [] });
  ed().toast("success", `Multicam: ${cams.length} cameras`, synced ? `${synced} of ${cams.length - 1} synced by sound. Press 1–${Math.min(9, cams.length)} to cut.` : `Lined up by timeline position (no matching sound found). Press 1–${Math.min(9, cams.length)} to cut.`);
}

function angleCmd(n: number) {
  const s = ed();
  if (s.workspace !== "edit") return;
  // Only record an undo step when there was a multicam clip to cut.
  const probe = produce(s.project, (d) => { cutToAngle(d, d.activeSequenceId, s.playhead, n, frameFlicks(s)); });
  if (probe === s.project) return;
  s.apply(`Cut to camera ${n + 1}`, (d) => { cutToAngle(d, d.activeSequenceId, ed().playhead, n, frameFlicks(ed())); });
}

function parentSequence(): string | null {
  const s = ed(), id = s.project.activeSequenceId;
  const p = s.project.sequences.find((q) => q.id !== id && allTracks(q).some((t) => t.clips.some((c) => c.type === "sequence" && c.sequenceId === id)));
  return p?.id ?? null;
}


const ed = () => useEditor.getState();
const seq = () => activeSequence(ed());

/* ------------------------------------------------------------------ */
/* Clipboard                                                          */
/* ------------------------------------------------------------------ */

let clipboard: { clips: { clip: Clip; kind: "video" | "audio"; trackIndex: number }[]; origin: Flicks } | null = null;

/* ------------------------------------------------------------------ */
/* File                                                               */
/* ------------------------------------------------------------------ */

async function confirmDiscard(): Promise<boolean> {
  if (!ed().dirty) return true;
  const choice = await window.apex.askSaveChanges(ed().project.name);
  if (choice === "save") return saveProjectCmd(false);
  if (choice === "discard") void window.apex.removeAutosave(ed().project.id).catch(() => undefined);
  return choice === "discard";
}

export async function newProjectCmd() {
  if (!(await confirmDiscard())) return;
  ed().loadProject(newProject(), null);
}

export async function openProjectPath(path: string, opts: { recovered?: boolean } = {}) {
  try {
    const text = await window.apex.readTextFile(path);
    const p = JSON.parse(text) as Project;
    if (typeof p !== "object" || !p || !Array.isArray(p.sequences) || !p.sequences.length) throw new Error("Not a valid Apex Edit project.");
    if (p.formatVersion > PROJECT_FORMAT_VERSION) throw new Error("This project was saved by a newer version of Apex Edit.");
    // Relink media saved relative to the project file, and flag anything missing.
    const dir = path.replace(/[\\/][^\\/]*$/, "");
    const media: MediaAsset[] = [];
    for (const m of p.media) {
      if (await window.apex.fileExists(m.path)) { media.push({ ...m, offline: false }); continue; }
      if (m.relativePath) {
        const candidate = await window.apex.pathResolve(dir, m.relativePath);
        if (await window.apex.fileExists(candidate)) { media.push({ ...m, path: candidate, offline: false }); continue; }
      }
      media.push({ ...m, offline: true });
    }
    ed().loadProject({ ...p, media }, opts.recovered ? null : path);
    if (opts.recovered) useEditor.setState({ dirty: true });
    else await window.apex.addRecentProject(path, p.name);
    const offline = media.filter((m) => m.offline).length;
    if (offline) ed().toast("warning", `${offline} media file${offline > 1 ? "s are" : " is"} offline`, "Right-click them in the Media panel to relink.");
    else ed().toast("success", `Opened ${p.name}`);
    // Re-register media with the engine so it can decode them.
    for (const m of media) if (!m.offline) void engine.relink(m.id, m.path).catch(() => undefined);
  } catch (err) {
    ed().toast("error", "Couldn't open project", String((err as Error).message ?? err));
  }
}

export async function openProjectCmd() {
  if (!(await confirmDiscard())) return;
  const [path] = await window.apex.openFileDialog({ title: "Open Project", filters: PROJECT_FILTER });
  if (path) await openProjectPath(path);
}

async function serialize(path: string): Promise<string> {
  const p = ed().project;
  const dir = path.replace(/[\\/][^\\/]*$/, "");
  const media = await Promise.all(p.media.map(async (m) => ({ ...m, relativePath: await window.apex.pathRelative(dir, m.path) })));
  return JSON.stringify({ ...p, media }, null, 1);
}

export async function saveProjectCmd(saveAs = false): Promise<boolean> {
  let path = ed().projectPath;
  if (!path || saveAs) {
    path = await window.apex.saveFileDialog({ title: "Save Project", defaultPath: `${ed().project.name}.apex`, filters: PROJECT_FILTER });
    if (!path) return false;
    if (!path.toLowerCase().endsWith(".apex")) path += ".apex";
    const name = path.split(/[\\/]/).pop()!.replace(/\.apex$/i, "");
    useEditor.setState((s) => ({ project: produce(s.project, (d) => { d.name = name; }) }));
  }
  try {
    await window.apex.writeTextFile(path, await serialize(path));
    ed().markSaved(path);
    void window.apex.removeAutosave(ed().project.id).catch(() => undefined);
    await window.apex.addRecentProject(path, ed().project.name);
    ed().toast("success", "Saved");
    return true;
  } catch (err) {
    ed().toast("error", "Save failed", String(err));
    return false;
  }
}

export async function autosave() {
  const s = ed();
  if (!s.dirty) return;
  try {
    const dir = await window.apex.getAutosaveDir();
    const path = await window.apex.pathResolve(dir, `${s.project.id}.apex`);
    await window.apex.writeTextFile(path, await serialize(path));
  } catch (err) {
    console.warn("autosave failed", err);
  }
}

/** Replace each .zip with the files worth importing from inside it. */
export async function expandArchives(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    if (!isZip(p)) { out.push(p); continue; }
    const name = p.split(/[\\/]/).pop();
    if (!window.apex.extractArchive) { ed().toast("error", `Couldn't open ${name}`, "Zip import isn't available in this build."); continue; }
    try {
      const { files } = await window.apex.extractArchive(p);
      const picked = pickArchiveImports(files, engine.getCapabilities().importExtensions);
      if (!picked.length) ed().toast("warning", `Nothing to import in ${name}`, "It has no video, audio, images or 3D models Apex Edit can open.");
      out.push(...picked);
    } catch (err) {
      ed().toast("error", `Couldn't unpack ${name}`, String((err as Error).message ?? err));
    }
  }
  return out;
}

export async function importPaths(paths: string[], placeAt?: { trackIndex: number; kind: "video" | "audio"; t: Flicks }) {
  const imported: MediaAsset[] = [];
  paths = await expandArchives(paths);
  for (const p of paths) {
    try {
      const asset = await engine.importFile(p);
      imported.push(asset);
    } catch (err) {
      ed().toast("error", `Couldn't import ${p.split(/[\\/]/).pop()}`, String((err as Error).message ?? err));
    }
  }
  if (!imported.length) return;
  ed().apply(`Import ${imported.length} file${imported.length > 1 ? "s" : ""}`, (d) => {
    for (const a of imported) if (!d.media.some((m) => m.id === a.id)) d.media.push(a);
  });
  ed().set({ selectedMediaIds: imported.map((a) => a.id) });
  if (placeAt) for (const a of imported) {
    const t: Flicks = placeAt.t;
    addAssetToTimeline(a, t, placeAt.kind === "video" ? placeAt.trackIndex : 0, placeAt.kind === "audio" ? placeAt.trackIndex : 0);
    placeAt = { ...placeAt, t: t + (a.duration || secondsToFlicks(5)) };
  }
  ed().toast("success", `Imported ${imported.length} file${imported.length > 1 ? "s" : ""}`);
}

export async function importCmd(models = false) {
  const caps = engine.getCapabilities().importExtensions;
  const filters = models
    ? [{ name: "3D Models & CAD", extensions: [...caps.model3d, "zip"] }]
    : [
      { name: "All Media", extensions: [...caps.video, ...caps.audio, ...caps.image, ...caps.model3d, "zip"] },
      { name: "Video", extensions: caps.video }, { name: "Audio", extensions: caps.audio },
      { name: "Images", extensions: caps.image }, { name: "3D Models & CAD", extensions: caps.model3d }, { name: "Zip archives", extensions: ["zip"] },
    ];
  const paths = await window.apex.openFileDialog({ title: models ? "Import 3D Model" : "Import Media", filters, multi: true });
  if (paths.length) await importPaths(paths);
}

/** Put an asset on the timeline. 3D models go into a new scene clip. */
export function addAssetToTimeline(asset: MediaAsset, t: Flicks, videoTrack = 0, audioTrack = 0, mode: "overwrite" | "insert" = "overwrite") {
  if (asset.kind === "model3d") {
    ed().apply(`Add ${asset.name}`, (d) => {
      const scene = newScene(asset.name.replace(/\.[^.]+$/, ""));
      scene.objects.push(newModelObject(asset, d.assemblies));
      d.scenes.push(scene);
      const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
      placeClip(q.videoTracks[videoTrack]!, newSceneClip(scene, t), mode);
    });
    return;
  }
  const { video, audio } = clipsForAsset(asset, t);
  ed().apply(`Add ${asset.name}`, (d) => {
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    if (video) { while (q.videoTracks.length <= videoTrack) q.videoTracks.push(newTrack("video", q.videoTracks.length)); placeClip(q.videoTracks[videoTrack]!, video, mode); }
    if (audio) { while (q.audioTracks.length <= audioTrack) q.audioTracks.push(newTrack("audio", q.audioTracks.length)); placeClip(q.audioTracks[audioTrack]!, audio, mode); }
  });
  ed().set({ selectedClips: [video?.id, audio?.id].filter((x): x is string => !!x) });
}

/* ------------------------------------------------------------------ */
/* Edit                                                               */
/* ------------------------------------------------------------------ */

const selectedSet = () => expandLinked(seq(), ed().selectedClips);

function withSeq(label: string, fn: (q: ReturnType<typeof seq>) => void, mergeKey?: string) {
  ed().apply(label, (d) => {
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    fn(q);
  }, mergeKey);
}

function splitCmd() {
  const t = ed().playhead;
  const sel = ed().selectedClips.length ? selectedSet() : undefined;
  withSeq("Split", (q) => { splitAt(q, t, sel); });
}

function deleteCmd(ripple: boolean) {
  const s = ed();
  if (s.workspace === "scene" && s.selectedObjects.length) return deleteSceneObjects();
  if (!s.selectedClips.length) return;
  const ids = selectedSet();
  withSeq(ripple ? "Ripple Delete" : "Delete", (q) => deleteClips(q, ids, ripple));
  ed().set({ selectedClips: [] });
}

function trimToPlayhead(edge: "start" | "end") {
  const t = ed().playhead;
  const q = seq();
  const targets = ed().selectedClips.length
    ? [...selectedSet()]
    : allTracks(q).flatMap((tr) => tr.clips.filter((c) => t > c.start && t < clipEnd(c)).map((c) => c.id));
  withSeq(edge === "start" ? "Trim Start" : "Trim End", (d) => {
    for (const id of targets) {
      const r = findClip(d, id); if (!r) continue;
      const media = r.clip.type === "media" ? ed().project.media.find((m) => m.id === (r.clip as { mediaId: string }).mediaId) : undefined;
      if (edge === "start") trimClip(d, id, "start", t - r.clip.start, frameFlicks(ed()), media);
      else trimClip(d, id, "end", t - clipEnd(r.clip), frameFlicks(ed()), media);
    }
  });
}

function copyCmd(cut: boolean) {
  const q = seq();
  const ids = selectedSet();
  if (!ids.size) return;
  const clips: NonNullable<typeof clipboard>["clips"] = [];
  let origin = Infinity;
  for (const id of ids) {
    const r = findClip(q, id);
    if (r) { clips.push({ clip: structuredClone(r.clip), kind: r.kind, trackIndex: r.trackIndex }); origin = Math.min(origin, r.clip.start); }
  }
  clipboard = { clips, origin };
  if (cut) deleteCmd(false);
  else ed().toast("info", `Copied ${clips.length} clip${clips.length > 1 ? "s" : ""}`);
}

function pasteCmd() {
  if (!clipboard) return;
  const t = ed().playhead;
  const cb = clipboard;
  const newIds: string[] = [];
  withSeq("Paste", (q) => {
    const links = new Map<string, string>();
    for (const { clip, kind, trackIndex } of cb.clips) {
      const c = structuredClone(clip);
      c.id = newId();
      if (c.linkGroup) { if (!links.has(c.linkGroup)) links.set(c.linkGroup, newId()); c.linkGroup = links.get(c.linkGroup); }
      c.start = t + (clip.start - cb.origin);
      const tracks = kind === "video" ? q.videoTracks : q.audioTracks;
      while (tracks.length <= trackIndex) tracks.push(newTrack(kind, tracks.length));
      placeClip(tracks[trackIndex]!, c);
      newIds.push(c.id);
    }
  });
  ed().set({ selectedClips: newIds });
}

function duplicateCmd() {
  const q = seq();
  const ids = selectedSet();
  if (!ids.size) return;
  let end = 0, start = Infinity;
  for (const id of ids) { const r = findClip(q, id); if (r) { end = Math.max(end, clipEnd(r.clip)); start = Math.min(start, r.clip.start); } }
  copyCmd(false);
  const ph = ed().playhead;
  ed().set({ playhead: end });
  pasteCmd();
  ed().set({ playhead: ph });
  void start;
}

function selectAll() {
  const s = ed();
  if (s.workspace === "scene") {
    const sc = s.project.scenes.find((x) => x.id === s.editingSceneId);
    ed().set({ selectedObjects: sc?.objects.map((o) => o.id) ?? [] });
    return;
  }
  ed().set({ selectedClips: allTracks(seq()).flatMap((t) => t.clips.map((c) => c.id)) });
}

function toggleEnabled() {
  const ids = selectedSet();
  withSeq("Enable/Disable", (q) => { for (const id of ids) { const r = findClip(q, id); if (r) r.clip.enabled = !r.clip.enabled; } });
}

function toggleLink() {
  const ids = [...ed().selectedClips];
  const q = seq();
  const anyLinked = ids.some((id) => findClip(q, id)?.clip.linkGroup);
  withSeq(anyLinked ? "Unlink" : "Link", (d) => {
    const g = newId();
    for (const id of anyLinked ? expandLinked(d, ids) : ids) { const r = findClip(d, id); if (r) { if (anyLinked) delete r.clip.linkGroup; else r.clip.linkGroup = g; } }
  });
}

function addTransitionCmd() {
  const def = engine.listTransitions().find((t) => t.type === "dissolve.cross") ?? engine.listTransitions()[0];
  if (!def) return;
  const q = seq();
  const ids = ed().selectedClips.length ? ed().selectedClips : allTracks(q).flatMap((t) => t.clips.filter((c) => Math.abs(c.start - ed().playhead) < frameFlicks(ed()) * 2).map((c) => c.id));
  let n = 0;
  withSeq("Add Transition", (d) => {
    for (const id of ids) {
      const r = findClip(d, id);
      if (!r || r.index === 0) continue;
      const prev = r.track.clips[r.index - 1]!;
      if (clipEnd(prev) !== r.clip.start) continue; // needs an adjacent cut
      const audioDef = engine.listTransitions().find((t) => t.appliesTo.includes("audio"));
      const use = r.kind === "audio" && audioDef ? audioDef : def;
      const dur = Math.min(use.defaultDuration, r.clip.duration, prev.duration);
      r.clip.transitionIn = { id: newId(), type: use.type, duration: dur, alignment: "center", params: {} };
      n++;
    }
  });
  if (!n) ed().toast("info", "Select a clip that touches the clip before it to add a transition");
}

function addGenerated(kind: "text" | "solid" | "adjustment") {
  const t = ed().playhead;
  const q = seq();
  // Top-most video track that is free at the playhead, else add a track.
  let ti = q.videoTracks.findIndex((tr, i) => i > 0 && !tr.locked && !tr.clips.some((c) => t >= c.start && t < clipEnd(c)));
  const clip = kind === "text" ? newTextClip(t) : kind === "solid" ? newSolidClip(t, [0.12, 0.12, 0.12, 1] as Color) : newAdjustmentClip(t);
  withSeq(`Add ${kind}`, (d) => {
    if (ti < 0) { d.videoTracks.push(newTrack("video", d.videoTracks.length)); ti = d.videoTracks.length - 1; }
    placeClip(d.videoTracks[ti]!, clip);
  });
  ed().set({ selectedClips: [clip.id] });
}

/* ------------------------------------------------------------------ */
/* 3D                                                                 */
/* ------------------------------------------------------------------ */

export function newSceneCmd() {
  const scene = newScene(`Scene ${ed().project.scenes.length + 1}`);
  const t = ed().playhead;
  ed().apply("New 3D Scene", (d) => {
    d.scenes.push(scene);
    const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
    let ti = q.videoTracks.findIndex((tr) => !tr.locked && !tr.clips.some((c) => t < clipEnd(c) && t + scene.duration > c.start));
    if (ti < 0) { q.videoTracks.push(newTrack("video", q.videoTracks.length)); ti = q.videoTracks.length - 1; }
    placeClip(q.videoTracks[ti]!, newSceneClip(scene, t));
  });
  ed().set({ editingSceneId: scene.id, workspace: "scene", selectedObjects: [] });
}

export function openSceneEditor(sceneId?: string) {
  const s = ed();
  let id = sceneId ?? s.editingSceneId;
  if (!id) {
    // Use the scene clip that's selected or under the playhead.
    const q = seq();
    for (const t of q.videoTracks) for (const c of t.clips) {
      if (c.type === "scene3d" && (s.selectedClips.includes(c.id) || (s.playhead >= c.start && s.playhead < clipEnd(c)))) id = c.sceneId;
    }
    id = id ?? s.project.scenes[0]?.id ?? null;
  }
  if (!id) { newSceneCmd(); return; }
  ed().set({ editingSceneId: id, workspace: "scene" });
}

function addSceneObject(kind: "camera" | "light" | "empty") {
  const s = ed();
  if (!s.editingSceneId) { openSceneEditor(); }
  const sceneId = ed().editingSceneId;
  if (!sceneId) return;
  const existing = ed().project.scenes.find((x) => x.id === sceneId)?.objects ?? [];
  const n = existing.filter((o) => o.kind === kind).length + 1;
  const obj = kind === "camera" ? newCamera(`Camera ${n}`) : kind === "light" ? newLight("point", `Point Light ${n}`) : newEmpty(`Empty ${n}`);
  ed().apply(`Add ${kind}`, (d) => { d.scenes.find((x) => x.id === sceneId)?.objects.push(obj); });
  ed().set({ selectedObjects: [obj.id] });
}

/** Writes (once) and imports the built-in mannequin .glb for these proportions. */
export async function mannequinAsset(p: MannequinParams = {}): Promise<MediaAsset> {
  const dir = await window.apex.assetLibraryDir?.(); if (!dir) throw new Error("No asset library folder");
  const file = await window.apex.pathResolve(dir, "Built-in props", mannequinFileName(p));
  if (!(await window.apex.fileExists(file))) {
    const [{ buildMannequinModel }, { exportGlb }] = await Promise.all([import("./model/mannequin"), import("./model/starter-maps/install")]);
    await window.apex.writeBinaryFile(file, await exportGlb(buildMannequinModel(p)));
  }
  const have = ed().project.media.find((m) => m.path === file && m.kind === "model3d");
  if (have) return have;
  const asset = await engine.importFile(file);
  const q = mannequinParams(p);
  asset.name = `Mannequin ${q.height.toFixed(2)} m`;
  ed().apply("Import mannequin", (d) => { if (!d.media.some((m) => m.id === asset.id)) d.media.push(asset); });
  return asset;
}

/** 3D → Add Mannequin: an original posable figure (1.8 m, average build) in the open scene. */
export async function addMannequin(p: MannequinParams = {}) {
  if (!ed().editingSceneId) openSceneEditor();
  if (!ed().editingSceneId) return;
  try {
    const asset = await mannequinAsset(p);
    const n = (ed().project.scenes.find((x) => x.id === ed().editingSceneId)?.objects ?? []).filter((o) => o.kind === "model" && ed().project.media.find((m) => m.id === o.mediaId)?.path?.includes("mannequin-h")).length + 1;
    addModelToScene(asset);
    const id = ed().selectedObjects[0];
    if (id) ed().apply("Name mannequin", (d) => { const o = d.scenes.find((x) => x.id === ed().editingSceneId)?.objects.find((x) => x.id === id); if (o) o.name = n > 1 ? `Mannequin ${n}` : "Mannequin"; });
  } catch (err) { ed().toast("error", "Couldn't add the mannequin", String((err as Error).message ?? err)); }
}

export function addModelToScene(asset: MediaAsset) {
  const sceneId = ed().editingSceneId;
  if (!sceneId) return;
  const obj = newModelObject(asset, ed().project.assemblies);
  ed().apply(`Add ${asset.name}`, (d) => { d.scenes.find((x) => x.id === sceneId)?.objects.push(obj); });
  ed().set({ selectedObjects: [obj.id] });
}

function deleteSceneObjects() {
  const s = ed();
  const ids = new Set(s.selectedObjects);
  ed().apply("Delete objects", (d) => {
    const sc = d.scenes.find((x) => x.id === s.editingSceneId);
    if (!sc) return;
    // Also delete children of deleted objects.
    let grew = true;
    while (grew) { grew = false; for (const o of sc.objects) if (o.parentId && ids.has(o.parentId) && !ids.has(o.id)) { ids.add(o.id); grew = true; } }
    sc.objects = sc.objects.filter((o) => !ids.has(o.id));
    if (sc.activeCameraId && ids.has(sc.activeCameraId)) sc.activeCameraId = sc.objects.find((o) => o.kind === "camera")?.id;
  });
  ed().set({ selectedObjects: [] });
}

/* ------------------------------------------------------------------ */
/* Transport                                                          */
/* ------------------------------------------------------------------ */

let shuttle = 0;
export function togglePlay() {
  if (engine.getState() === "playing") { engine.pause(); shuttle = 0; }
  else { shuttle = 1; engine.setRate(1); }
}
function jkl(key: "j" | "k" | "l") {
  if (key === "k") { engine.pause(); shuttle = 0; return; }
  const dir = key === "l" ? 1 : -1;
  if (Math.sign(shuttle) !== dir) shuttle = dir;
  else shuttle = Math.max(-16, Math.min(16, shuttle * 2));
  engine.setRate(shuttle);
}
export async function seekTo(t: Flicks) {
  const q = seq();
  const clamped = Math.max(0, snapToFrame(t, q.settings.fps));
  ed().set({ playhead: clamped });
  await engine.seek(clamped);
}
function editPoints(): Flicks[] {
  const pts = new Set<Flicks>([0]);
  for (const t of allTracks(seq())) for (const c of t.clips) { pts.add(c.start); pts.add(clipEnd(c)); }
  return [...pts].sort((a, b) => a - b);
}

/* ------------------------------------------------------------------ */
/* Registry                                                           */
/* ------------------------------------------------------------------ */

type Handler = () => void | Promise<unknown>;

export const COMMANDS: Record<string, { label: string; run: Handler }> = {
  "file.new": { label: "New Project", run: newProjectCmd },
  "file.open": { label: "Open Project", run: openProjectCmd },
  "file.save": { label: "Save", run: () => saveProjectCmd(false) },
  "file.saveAs": { label: "Save As", run: () => saveProjectCmd(true) },
  "file.import": { label: "Import Media", run: () => importCmd(false) },
  "file.import3d": { label: "Import 3D Model", run: () => importCmd(true) },
  "file.export": { label: "Export", run: () => ed().openDialog("export") },
  "file.exportFrame": { label: "Export Frame", run: exportFrameCmd },
  "file.projectSettings": { label: "Project Settings", run: () => ed().openDialog("sequenceSettings") },

  "edit.undo": { label: "Undo", run: () => ed().undo() },
  "edit.redo": { label: "Redo", run: () => ed().redo() },
  "edit.cut": { label: "Cut", run: () => copyCmd(true) },
  "edit.copy": { label: "Copy", run: () => copyCmd(false) },
  "edit.paste": { label: "Paste", run: pasteCmd },
  "edit.duplicate": { label: "Duplicate", run: duplicateCmd },
  "edit.delete": { label: "Delete", run: () => deleteCmd(false) },
  "edit.rippleDelete": { label: "Ripple Delete", run: () => deleteCmd(true) },
  "edit.selectAll": { label: "Select All", run: selectAll },
  "edit.deselectAll": { label: "Deselect All", run: () => ed().set({ selectedClips: [], selectedObjects: [], selectedKeyframes: [] }) },
  "edit.shortcuts": { label: "Keyboard Shortcuts", run: () => ed().openDialog("shortcuts") },
  "edit.preferences": { label: "Preferences", run: () => ed().openDialog("preferences") },

  "clip.split": { label: "Split at Playhead", run: splitCmd },
  "clip.trimStart": { label: "Trim Start to Playhead", run: () => trimToPlayhead("start") },
  "clip.trimEnd": { label: "Trim End to Playhead", run: () => trimToPlayhead("end") },
  "clip.speed": { label: "Speed / Duration", run: () => { if (ed().selectedClips.length) ed().openDialog("speed"); } },
  "clip.toggleEnabled": { label: "Enable / Disable", run: toggleEnabled },
  "clip.toggleLink": { label: "Link / Unlink", run: toggleLink },
  "clip.addTransition": { label: "Add Transition", run: addTransitionCmd },
  "clip.addText": { label: "Add Text", run: () => addGenerated("text") },
  "clip.addSolid": { label: "Add Solid", run: () => addGenerated("solid") },
  "clip.addAdjustment": { label: "Add Adjustment Layer", run: () => addGenerated("adjustment") },
  "clip.closeGap": { label: "Close Gap", run: () => withSeq("Close Gap", (q) => { for (const t of allTracks(q)) closeGapAt(t, ed().playhead); }) },
  "clip.nest": { label: "Nest Selection", run: nestCmd },
  "clip.multicam": { label: "Create Multicam Clip", run: () => { void multicamCmd(); } },
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`multicam.angle${i + 1}`, { label: `Cut to Camera ${i + 1}`, run: () => angleCmd(i) }])),
  "sequence.openNested": { label: "Open Nested Sequence", run: () => {
    const q = seq(), id = ed().selectedClips[0];
    const c = id ? allTracks(q).flatMap((t) => t.clips).find((x) => x.id === id) : undefined;
    if (c?.type === "sequence") ed().apply("Open sequence", (d) => { d.activeSequenceId = c.sequenceId; });
  } },
  "sequence.parent": { label: "Back to Parent Sequence", run: () => { const p = parentSequence(); if (p) ed().apply("Open sequence", (d) => { d.activeSequenceId = p; }); } },

  "sequence.new": { label: "New Sequence", run: () => { const sq = newSequence(`Sequence ${ed().project.sequences.length + 1}`, { ...seq().settings }); ed().apply("New Sequence", (d) => { d.sequences.push(sq); d.activeSequenceId = sq.id; }); } },
  "sequence.settings": { label: "Sequence Settings", run: () => ed().openDialog("sequenceSettings") },
  "sequence.addVideoTrack": { label: "Add Video Track", run: () => withSeq("Add Video Track", (q) => { q.videoTracks.push(newTrack("video", q.videoTracks.length)); }) },
  "sequence.addAudioTrack": { label: "Add Audio Track", run: () => withSeq("Add Audio Track", (q) => { q.audioTracks.push(newTrack("audio", q.audioTracks.length)); }) },
  "sequence.addMarker": { label: "Add Marker", run: () => withSeq("Add Marker", (q) => { q.markers.push({ id: newId(), t: ed().playhead, duration: 0, name: `Marker ${q.markers.length + 1}`, color: q.markers.length % 8 }); q.markers.sort((a, b) => a.t - b.t); }) },
  "sequence.markIn": { label: "Mark In", run: () => withSeq("Mark In", (q) => { q.inPoint = ed().playhead; if (q.outPoint !== undefined && q.outPoint <= q.inPoint) delete q.outPoint; }) },
  "sequence.markOut": { label: "Mark Out", run: () => withSeq("Mark Out", (q) => { q.outPoint = ed().playhead; if (q.inPoint !== undefined && q.inPoint >= q.outPoint) delete q.inPoint; }) },
  "sequence.clearInOut": { label: "Clear In/Out", run: () => withSeq("Clear In/Out", (q) => { delete q.inPoint; delete q.outPoint; }) },
  "sequence.toggleSnap": { label: "Toggle Snapping", run: () => { ed().set({ snapping: !ed().snapping }); ed().toast("info", `Snapping ${ed().snapping ? "on" : "off"}`); } },

  "scene.new": { label: "New 3D Scene", run: newSceneCmd },
  "scene.open": { label: "Open Scene Editor", run: () => openSceneEditor() },
  "scene.addCamera": { label: "Add Camera", run: () => addSceneObject("camera") },
  "scene.addLight": { label: "Add Light", run: () => addSceneObject("light") },
  "scene.addEmpty": { label: "Add Empty", run: () => addSceneObject("empty") },
  "scene.addMannequin": { label: "Add Mannequin", run: () => void addMannequin() },
  "scene.toggleAutoKey": { label: "Toggle Auto-Key", run: () => { ed().set({ autoKey: !ed().autoKey }); ed().toast("info", `Auto-key ${ed().autoKey ? "on" : "off"}`); } },

  "view.zoomIn": { label: "Zoom In", run: () => ed().set({ pxPerSecond: Math.min(ed().pxPerSecond * 1.5, 20000) }) },
  "view.zoomOut": { label: "Zoom Out", run: () => ed().set({ pxPerSecond: Math.max(ed().pxPerSecond / 1.5, 0.5) }) },
  "view.zoomFit": { label: "Zoom to Fit", run: () => { window.dispatchEvent(new CustomEvent("apex:zoom-fit")); } },
  "view.edit": { label: "Edit Workspace", run: () => ed().set({ workspace: "edit" }) },
  "view.color": { label: "Color Workspace", run: () => ed().set({ workspace: "color" }) },
  "view.scene": { label: "3D Workspace", run: () => openSceneEditor() },
  "view.cad": { label: "CAD Workspace (Part Studio)", run: () => ed().set({ workspace: "cad" }) },
  "view.scopes": { label: "Show Scopes", run: () => ed().set({ workspace: "color" }) },
  "view.customize": { label: "Customize…", run: () => useLayout.getState().set({ customizeOpen: true }) },
  ...Object.fromEntries(SECTIONS.map((x) => [`view.section.${x.id}`, { label: `Open ${x.title}`, run: () => openSection(x.id) }])),
  ...Object.fromEntries(BUILTIN_LAYOUTS.map((l) => [`view.layout.${l.name}`, { label: `Layout: ${l.name}`, run: () => applyLayoutNamed(l.name) }])),
  "view.stats": { label: "Playback Stats", run: () => { window.dispatchEvent(new CustomEvent("apex:toggle-stats")); } },

  "transport.play": { label: "Play / Pause", run: togglePlay },
  "transport.j": { label: "Shuttle Reverse", run: () => jkl("j") },
  "transport.k": { label: "Stop", run: () => jkl("k") },
  "transport.l": { label: "Shuttle Forward", run: () => jkl("l") },
  "transport.prevFrame": { label: "Previous Frame", run: () => seekTo(ed().playhead - frameFlicks(ed())) },
  "transport.nextFrame": { label: "Next Frame", run: () => seekTo(ed().playhead + frameFlicks(ed())) },
  "transport.back1s": { label: "Back 1 second", run: () => seekTo(ed().playhead - secondsToFlicks(1)) },
  "transport.fwd1s": { label: "Forward 1 second", run: () => seekTo(ed().playhead + secondsToFlicks(1)) },
  "transport.start": { label: "Go to Start", run: () => seekTo(0) },
  "transport.end": { label: "Go to End", run: () => seekTo(sequenceDuration(seq())) },
  "transport.prevEdit": { label: "Previous Edit", run: () => { const p = ed().playhead; const pts = editPoints().filter((x) => x < p); void seekTo(pts[pts.length - 1] ?? 0); } },
  "transport.nextEdit": { label: "Next Edit", run: () => { const p = ed().playhead; const n = editPoints().find((x) => x > p); if (n !== undefined) void seekTo(n); } },

  "tool.select": { label: "Selection Tool", run: () => ed().set({ tool: "select" }) },
  "tool.razor": { label: "Razor Tool", run: () => ed().set({ tool: "razor" }) },
  "tool.ripple": { label: "Ripple Edit Tool", run: () => ed().set({ tool: "ripple" }) },
  "tool.slip": { label: "Slip Tool", run: () => ed().set({ tool: "slip" }) },
  "tool.hand": { label: "Hand Tool", run: () => ed().set({ tool: "hand" }) },

  "help.about": { label: "About", run: () => ed().openDialog("about") },
  "help.academy": { label: "Apex Academy (lessons)", run: () => { void import("./panels/Academy").then((m) => m.openAcademy()); } },
  "help.ask": { label: "Ask Apex (help and troubleshooting)", run: () => ed().openDialog("ask", !ed().dialogs.ask) },
  "help.report3d": { label: "Report a 3D Problem", run: () => void report3dProblem() },
};

/** Help → Report a 3D problem: WebGL limits, the selected model's meshes and recent warnings, copied to the clipboard. */
export async function report3dProblem(): Promise<string> {
  const r = await import("./model/help/report-3d");
  const s = ed();
  const objs = s.project.scenes.flatMap((sc) => sc.objects);
  const obj = objs.find((o) => s.selectedObjects.includes(o.id) && o.kind === "model");
  const asset = obj && obj.kind === "model" ? s.project.media.find((m) => m.id === obj.mediaId) ?? null : null;
  let meshes: Awaited<ReturnType<typeof r.describeMeshes>> | { error: string } | null = null;
  const live = (engine as { describeObject?: (id: string) => Promise<Awaited<ReturnType<typeof r.describeMeshes>> | null> }).describeObject;
  if (asset && obj && live) { try { meshes = await live.call(engine, obj.id); } catch { meshes = null; } }
  if (asset && !meshes) {
    try { meshes = r.describeMeshes(await r.loadForReport(window.apex.mediaUrl(asset.path), asset.path.split(".").pop() ?? "")); }
    catch (e) { meshes = { error: e instanceof Error ? e.message : String(e) }; }
  }
  const text = r.formatReport({ app: `Apex Edit ${window.apex.versions?.app ?? ""} (Electron ${window.apex.versions?.electron ?? "?"})`, platform: navigator.userAgent, gl: r.glInfo(), asset, meshes, log: r.recentLog(50) });
  try {
    await navigator.clipboard.writeText(text);
    s.toast("success", "3D problem report copied", asset ? `It covers ${asset.name}. Paste it into a message to whoever is fixing the bug.` : "No model was selected, so it only has this computer's graphics details. Select the model that won't draw and run it again.");
  } catch {
    s.toast("error", "Couldn't copy the report", "Click inside the Apex Edit window so it has focus, then run Help → Report a 3D problem again.");
  }
  return text;
}

async function exportFrameCmd() {
  const q = seq();
  const path = await window.apex.saveFileDialog({ title: "Export Frame", defaultPath: `${q.name} frame.png`, filters: [{ name: "PNG", extensions: ["png"] }] });
  if (!path) return;
  try {
    const bmp = await engine.renderFrame(ed().playhead);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    c.getContext("2d")!.drawImage(bmp, 0, 0);
    const blob = await c.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await window.apex.writeBinaryFile(path, bytes);
    ed().toast("success", "Frame exported");
  } catch (err) {
    ed().toast("error", "Frame export failed", String(err));
  }
}

export function run(id: string) {
  const c = COMMANDS[id];
  if (!c) { console.warn("unknown command", id); return; }
  try {
    const r = c.run();
    if (r instanceof Promise) r.catch((err) => getState().toast("error", `${c.label} failed`, String(err)));
  } catch (err) {
    getState().toast("error", `${c.label} failed`, String(err));
  }
}
