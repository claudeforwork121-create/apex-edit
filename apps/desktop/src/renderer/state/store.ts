import { create } from "zustand";
import { recordError } from "../model/help/error-log";
import { produce, setAutoFreeze } from "immer";
import type { Project, Sequence, Flicks, Scene3D, Id } from "@apex/contract";
import { frameDuration } from "@apex/contract";
import { newProject } from "../model/factory";

// Projects are large; freezing every edit is wasted work. We never mutate outside produce().
setAutoFreeze(false);

export type Tool = "select" | "razor" | "ripple" | "slip" | "hand";
export type Workspace = "edit" | "scene" | "color" | "cad";
export type ToastKind = "info" | "success" | "warning" | "error";

export interface Toast { id: number; kind: ToastKind; message: string; detail?: string }

const HISTORY_LIMIT = 400;

interface HistoryEntry { project: Project; label: string }

export interface EditorState {
  project: Project;
  projectPath: string | null;
  dirty: boolean;
  past: HistoryEntry[];
  future: HistoryEntry[];
  lastMergeKey: string | null;

  selectedClips: string[];
  selectedTrackId: string | null;
  selectedMediaIds: string[];
  selectedObjects: string[]; // 3D scene objects
  selectedKeyframes: string[];

  playhead: Flicks;
  playing: boolean;
  pxPerSecond: number;
  scrollX: number; // px
  snapping: boolean;
  tool: Tool;
  autoKey: boolean;
  workspace: Workspace;
  editingSceneId: Id | null;
  /** Playhead inside the 3D scene editor (scene-local time). */
  sceneTime: Flicks;
  sceneViewCamera: Id | "editor";
  sourceMediaId: Id | null;
  monitorTab: "program" | "source";

  toasts: Toast[];
  dialogs: { export: boolean; projectSettings: boolean; sequenceSettings: boolean; shortcuts: boolean; speed: boolean; about: boolean; preferences: boolean; ask: boolean };

  /** Apply an undoable edit. `mergeKey` coalesces consecutive edits (slider drags) into one undo step. */
  apply: (label: string, recipe: (draft: Project) => void, mergeKey?: string) => void;
  /** Change the project without touching history (live preview during a drag; call commitGesture after). */
  applyTransient: (recipe: (draft: Project) => void) => void;
  beginGesture: () => void;
  commitGesture: (label: string) => void;
  cancelGesture: () => void;
  undo: (silent?: boolean) => void;
  redo: (silent?: boolean) => void;
  /** Jump through history: negative = undo n steps, positive = redo n steps. */
  travel: (steps: number) => void;

  loadProject: (p: Project, path: string | null) => void;
  markSaved: (path: string) => void;
  set: (partial: Partial<EditorState>) => void;
  toast: (kind: ToastKind, message: string, detail?: string) => void;
  dismissToast: (id: number) => void;
  openDialog: (d: keyof EditorState["dialogs"], open?: boolean) => void;
}

let gestureBase: Project | null = null;
let toastId = 1;

export const useEditor = create<EditorState>()((set, get) => ({
  project: newProject(),
  projectPath: null,
  dirty: false,
  past: [],
  future: [],
  lastMergeKey: null,

  selectedClips: [],
  selectedTrackId: null,
  selectedMediaIds: [],
  selectedObjects: [],
  selectedKeyframes: [],

  playhead: 0,
  playing: false,
  pxPerSecond: 80,
  scrollX: 0,
  snapping: true,
  tool: "select",
  autoKey: false,
  workspace: "edit",
  editingSceneId: null,
  sceneTime: 0,
  sceneViewCamera: "editor",
  sourceMediaId: null,
  monitorTab: "program",

  toasts: [],
  dialogs: { export: false, projectSettings: false, sequenceSettings: false, shortcuts: false, speed: false, about: false, preferences: false, ask: false },

  apply: (label, recipe, mergeKey) => {
    const { project, past, lastMergeKey } = get();
    const next = produce(project, (d) => { recipe(d); d.modifiedAt = new Date().toISOString(); });
    if (next === project) return;
    const merge = mergeKey !== undefined && mergeKey === lastMergeKey;
    set({
      project: next,
      past: merge ? past : [...past.slice(-HISTORY_LIMIT + 1), { project, label }],
      future: [],
      dirty: true,
      lastMergeKey: mergeKey ?? null,
    });
  },

  applyTransient: (recipe) => {
    const next = produce(get().project, recipe);
    set({ project: next });
  },

  beginGesture: () => { gestureBase = get().project; },
  commitGesture: (label) => {
    const base = gestureBase;
    gestureBase = null;
    const { project, past } = get();
    if (!base || base === project) return;
    const stamped = produce(project, (d) => { d.modifiedAt = new Date().toISOString(); });
    set({ project: stamped, past: [...past.slice(-HISTORY_LIMIT + 1), { project: base, label }], future: [], dirty: true, lastMergeKey: null });
  },
  cancelGesture: () => {
    if (gestureBase) set({ project: gestureBase });
    gestureBase = null;
  },

  undo: (silent) => {
    const { past, future, project } = get();
    const prev = past[past.length - 1];
    if (!prev) return;
    set({ project: prev.project, past: past.slice(0, -1), future: [{ project, label: prev.label }, ...future], dirty: true, lastMergeKey: null });
    if (!silent) get().toast("info", `Undo: ${prev.label}`);
  },
  redo: (silent) => {
    const { past, future, project } = get();
    const next = future[0];
    if (!next) return;
    set({ project: next.project, future: future.slice(1), past: [...past, { project, label: next.label }], dirty: true, lastMergeKey: null });
    if (!silent) get().toast("info", `Redo: ${next.label}`);
  },
  travel: (steps) => {
    for (let i = 0; i < Math.abs(steps); i++) { if (steps < 0) get().undo(true); else get().redo(true); }
  },

  loadProject: (p, path) => set({
    project: p, projectPath: path, dirty: false, past: [], future: [], lastMergeKey: null,
    selectedClips: [], selectedMediaIds: [], selectedObjects: [], selectedKeyframes: [], playhead: 0,
    editingSceneId: null, sceneTime: 0, sceneViewCamera: "editor", sourceMediaId: null, workspace: "edit", scrollX: 0,
  }),
  markSaved: (path) => set({ projectPath: path, dirty: false }),
  set: (partial) => set(partial),

  toast: (kind, message, detail) => {
    const id = toastId++;
    if (kind === "error") recordError(detail ? `${message}: ${detail}` : message);
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message, ...(detail ? { detail } : {}) }] }));
    const ttl = kind === "error" ? 9000 : kind === "warning" ? 6000 : 2600;
    setTimeout(() => get().dismissToast(id), ttl);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  openDialog: (d, open = true) => set((s) => ({ dialogs: { ...s.dialogs, [d]: open } })),
}));

/* ---------- selectors ---------- */

export const activeSequence = (s: EditorState): Sequence =>
  s.project.sequences.find((q) => q.id === s.project.activeSequenceId) ?? s.project.sequences[0]!;

export const editingScene = (s: EditorState): Scene3D | null =>
  s.project.scenes.find((sc) => sc.id === s.editingSceneId) ?? null;

export const frameFlicks = (s: EditorState): Flicks => frameDuration(activeSequence(s).settings.fps);

export const getState = () => useEditor.getState();
