/**
 * Window layout and look: which sections are docked, minimized (tabs on the bottom strip), closed
 * or popped out into their own windows; saved layouts; theme, accent, UI size, density and 3D
 * viewer options. Persisted in localStorage so the arrangement survives restarts.
 */
import { create } from "zustand";

export type SectionId = "media" | "scopes" | "monitor" | "inspector" | "timeline" | "sceneMedia" | "scene" | "cad";
export type SectionMode = "docked" | "minimized" | "closed" | "popped";
export interface Bounds { x: number; y: number; w: number; h: number }
export interface SectionState { mode: SectionMode; bounds?: Bounds; /** Pop-out shows only the picture (3D viewport or monitor), no UI. */ clean?: boolean }
/** Sections that have a picture worth popping out on its own. */
export const VIEWPORT_SECTIONS: SectionId[] = ["scene", "monitor"];

export const SECTIONS: { id: SectionId; title: string; where: string }[] = [
  { id: "media", title: "Media", where: "Edit" },
  { id: "scopes", title: "Scopes", where: "Color" },
  { id: "monitor", title: "Program monitor", where: "Edit, Color" },
  { id: "inspector", title: "Inspector", where: "Edit, Color, 3D" },
  { id: "timeline", title: "Timeline", where: "Edit, Color" },
  { id: "sceneMedia", title: "3D media", where: "3D" },
  { id: "scene", title: "3D view", where: "3D" },
  { id: "cad", title: "CAD", where: "CAD" },
];
export const sectionTitle = (id: SectionId) => SECTIONS.find((s) => s.id === id)?.title ?? id;

export type Theme = "dark" | "darker" | "light";
export interface ViewerPrefs { background: string; grid: boolean; gridSize: number; jointSize: number; gizmoSize: number; hoverColor: string; fps: boolean }
export interface UiPrefs { theme: Theme; accent: string; scale: number; density: "compact" | "roomy" }
export interface SavedLayout { name: string; sections: Partial<Record<SectionId, SectionState>>; splits: Record<string, number>; workspace?: string }

export const DEFAULT_UI: UiPrefs = { theme: "dark", accent: "#4c8dff", scale: 1, density: "compact" };
export const DEFAULT_VIEWER: ViewerPrefs = { background: "#141414", grid: true, gridSize: 1, jointSize: 1, gizmoSize: 1, hoverColor: "#ff3df0", fps: false };

const docked = (): Record<SectionId, SectionState> => Object.fromEntries(SECTIONS.map((s) => [s.id, { mode: "docked" }])) as Record<SectionId, SectionState>;

/** Built-in layouts. Split sizes are pixels for the persisted splitters (see Split's persistKey). */
export const BUILTIN_LAYOUTS: SavedLayout[] = [
  { name: "Edit", workspace: "edit", sections: docked(), splits: { "tl-height": 330, "left-panel": 310, inspector: 330 } },
  { name: "Animate", workspace: "scene", sections: { ...docked(), sceneMedia: { mode: "minimized" } }, splits: { "scene-inspector": 380, "scene-media": 220 } },
  { name: "Physics", workspace: "scene", sections: { ...docked(), sceneMedia: { mode: "minimized" } }, splits: { "scene-inspector": 420, "scene-media": 220 } },
];

interface LayoutState {
  sections: Record<SectionId, SectionState>;
  ui: UiPrefs;
  viewer: ViewerPrefs;
  saved: SavedLayout[];
  /** Bumped when a layout is applied, so splitters re-read their sizes. */
  rev: number;
  customizeOpen: boolean;
  setMode: (id: SectionId, mode: SectionMode) => void;
  setBounds: (id: SectionId, b: Bounds) => void;
  setClean: (id: SectionId, clean: boolean) => void;
  setUi: (p: Partial<UiPrefs>) => void;
  setViewer: (p: Partial<ViewerPrefs>) => void;
  saveLayout: (name: string, workspace?: string) => void;
  deleteLayout: (name: string) => void;
  applyLayout: (l: SavedLayout) => void;
  set: (p: Partial<LayoutState>) => void;
}

const KEY = "apex:layout";
function load(): Partial<Pick<LayoutState, "sections" | "ui" | "viewer" | "saved">> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<LayoutState>; } catch { return {}; }
}
const saved0 = load();

export const useLayout = create<LayoutState>()((set, get) => ({
  sections: { ...docked(), ...(saved0.sections ?? {}) },
  ui: { ...DEFAULT_UI, ...(saved0.ui ?? {}) },
  viewer: { ...DEFAULT_VIEWER, ...(saved0.viewer ?? {}) },
  saved: saved0.saved ?? [],
  rev: 0,
  customizeOpen: false,
  setMode: (id, mode) => set({ sections: { ...get().sections, [id]: { ...get().sections[id], mode } } }),
  setClean: (id, clean) => set({ sections: { ...get().sections, [id]: { ...get().sections[id], clean } } }),
  setBounds: (id, b) => set({ sections: { ...get().sections, [id]: { ...get().sections[id], bounds: b } } }),
  setUi: (p) => set({ ui: { ...get().ui, ...p } }),
  setViewer: (p) => set({ viewer: { ...get().viewer, ...p } }),
  saveLayout: (name, workspace) => {
    const splits: Record<string, number> = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; if (k.startsWith("split:")) splits[k.slice(6)] = Number(localStorage.getItem(k)); }
    const l: SavedLayout = { name, sections: get().sections, splits, ...(workspace ? { workspace } : {}) };
    set({ saved: [...get().saved.filter((x) => x.name !== name), l] });
  },
  deleteLayout: (name) => set({ saved: get().saved.filter((x) => x.name !== name) }),
  applyLayout: (l) => {
    for (const [k, v] of Object.entries(l.splits)) try { localStorage.setItem(`split:${k}`, String(v)); } catch { /* ignore */ }
    const sections = { ...docked() };
    for (const [id, s] of Object.entries(l.sections) as [SectionId, SectionState][]) sections[id] = { ...get().sections[id], ...s };
    set({ sections, rev: get().rev + 1 });
  },
  set: (p) => set(p),
}));

useLayout.subscribe((s) => {
  try { localStorage.setItem(KEY, JSON.stringify({ sections: s.sections, ui: s.ui, viewer: s.viewer, saved: s.saved })); } catch { /* ignore */ }
});

/* ---------------- look ---------------- */

const THEMES: Record<Theme, Record<string, string>> = {
  dark: {},
  darker: { "--bg-0": "#000000", "--bg-1": "#0a0a0a", "--bg-2": "#111111", "--bg-3": "#191919", "--bg-4": "#222222", "--line": "#262626", "--line-soft": "#161616" },
  light: { "--bg-0": "#d9d9d9", "--bg-1": "#f3f3f3", "--bg-2": "#e8e8e8", "--bg-3": "#dcdcdc", "--bg-4": "#cfcfcf", "--line": "#bdbdbd", "--line-soft": "#d6d6d6", "--text-0": "#111111", "--text-1": "#333333", "--text-2": "#5c5c5c", "--text-3": "#8a8a8a" },
};
const THEME_KEYS = [...new Set(Object.values(THEMES).flatMap((t) => Object.keys(t)))];

/** Apply theme, accent, UI size and density to a document (the main window or a pop-out). */
export function applyLook(doc: Document, ui: UiPrefs): void {
  const root = doc.documentElement;
  for (const k of THEME_KEYS) root.style.removeProperty(k);
  for (const [k, v] of Object.entries(THEMES[ui.theme])) root.style.setProperty(k, v);
  root.style.colorScheme = ui.theme === "light" ? "light" : "dark";
  root.style.setProperty("--accent", ui.accent);
  root.style.setProperty("--accent-2", ui.accent);
  root.style.setProperty("--accent-soft", hexA(ui.accent, 0.16));
  (root.style as CSSStyleDeclaration & { zoom: string }).zoom = String(ui.scale);
  root.dataset.density = ui.density;
  root.dataset.theme = ui.theme;
}
function hexA(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
  const n = parseInt(m[1]!, 16); return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
