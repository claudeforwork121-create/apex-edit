import { run } from "./commands";

/** key combo (lowercase, "ctrl+shift+alt+key") → command id. */
export const SHORTCUTS: Record<string, string> = {
  " ": "transport.play",
  "j": "transport.j", "k": "transport.k", "l": "transport.l",
  "arrowleft": "transport.prevFrame", "arrowright": "transport.nextFrame",
  "shift+arrowleft": "transport.back1s", "shift+arrowright": "transport.fwd1s",
  "arrowup": "transport.prevEdit", "arrowdown": "transport.nextEdit",
  "home": "transport.start", "end": "transport.end",

  "s": "clip.split", "ctrl+k": "clip.split",
  "q": "clip.trimStart", "w": "clip.trimEnd",
  "delete": "edit.delete", "backspace": "edit.delete",
  "shift+delete": "edit.rippleDelete", "shift+backspace": "edit.rippleDelete",
  "ctrl+z": "edit.undo", "ctrl+shift+z": "edit.redo", "ctrl+y": "edit.redo",
  "ctrl+x": "edit.cut", "ctrl+c": "edit.copy", "ctrl+v": "edit.paste", "ctrl+d": "edit.duplicate",
  "ctrl+a": "edit.selectAll", "ctrl+shift+a": "edit.deselectAll", "escape": "edit.deselectAll",
  "ctrl+alt+k": "edit.shortcuts", "ctrl+,": "edit.preferences", "f1": "help.ask", "ctrl+/": "help.ask",

  "ctrl+n": "file.new", "ctrl+o": "file.open", "ctrl+s": "file.save", "ctrl+shift+s": "file.saveAs",
  "ctrl+i": "file.import", "ctrl+shift+i": "file.import3d", "ctrl+m": "file.export", "ctrl+shift+e": "file.exportFrame",

  "m": "sequence.addMarker", "i": "sequence.markIn", "o": "sequence.markOut", "ctrl+shift+x": "sequence.clearInOut",
  "n": "sequence.toggleSnap",
  "=": "view.zoomIn", "+": "view.zoomIn", "-": "view.zoomOut", "shift+z": "view.zoomFit",
  "ctrl+1": "view.edit", "ctrl+2": "view.color", "ctrl+3": "view.scene", "ctrl+4": "view.cad",

  "v": "tool.select", "c": "tool.razor", "b": "tool.ripple", "y": "tool.slip", "h": "tool.hand",
  "t": "clip.addText", "ctrl+t": "clip.addTransition", "ctrl+r": "clip.speed",
  "shift+e": "clip.toggleEnabled", "ctrl+l": "clip.toggleLink", "alt+backspace": "clip.closeGap",
  "shift+k": "scene.toggleAutoKey",
  "alt+n": "clip.nest", "alt+m": "clip.multicam", "alt+arrowup": "sequence.parent",
  "1": "multicam.angle1", "2": "multicam.angle2", "3": "multicam.angle3", "4": "multicam.angle4", "5": "multicam.angle5",
  "6": "multicam.angle6", "7": "multicam.angle7", "8": "multicam.angle8", "9": "multicam.angle9",
};

export function comboFromEvent(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("ctrl");
  if (e.shiftKey) parts.push("shift");
  if (e.altKey) parts.push("alt");
  let key = e.key.toLowerCase();
  // macOS: Option changes the character (Option+N types "˜"); use the physical key instead.
  if (e.altKey && /^(Key|Digit)/.test(e.code)) key = e.code.replace(/^(Key|Digit)/, "").toLowerCase();
  if (key === "spacebar") key = " ";
  if (key === "+" && e.shiftKey) { parts.splice(parts.indexOf("shift"), 1); }
  parts.push(key);
  return parts.join("+");
}

const isTyping = (el: EventTarget | null) => {
  const t = el as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable;
};

/** Panels can claim keys first (e.g. the 3D viewport uses W/E/R for gizmos). */
type LocalHandler = (combo: string, e: KeyboardEvent) => boolean;
const localHandlers: LocalHandler[] = [];
export function pushKeyHandler(h: LocalHandler): () => void {
  localHandlers.unshift(h);
  return () => { const i = localHandlers.indexOf(h); if (i >= 0) localHandlers.splice(i, 1); };
}

export function installShortcuts(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (isTyping(e.target)) {
      if (e.key === "Escape") (e.target as HTMLElement).blur();
      // Let Ctrl+S / Ctrl+Z still work while typing? Only save.
      if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s")) return;
    }
    if (document.querySelector(".modal-backdrop") && e.key !== "Escape") return;
    const combo = comboFromEvent(e);
    for (const h of localHandlers) if (h(combo, e)) { e.preventDefault(); return; }
    const cmd = SHORTCUTS[combo];
    if (cmd) { e.preventDefault(); run(cmd); }
  };
  window.addEventListener("keydown", onKey);
  // macOS: the app menu has custom Edit items, so Cmd+V/C/X/A/Z don't reach text fields on
  // their own. Run them natively for whatever field has focus (capture phase, before panels).
  const MAC = /Mac/i.test(navigator.platform || navigator.userAgent);
  const EDIT: Record<string, "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"> = { v: "paste", c: "copy", x: "cut", a: "selectAll", z: "undo" };
  const onEditKey = (e: KeyboardEvent) => {
    if (!MAC || !e.metaKey || e.ctrlKey || e.altKey || !isTyping(e.target)) return;
    const k = e.key.toLowerCase(); let op = EDIT[k]; if (!op) return;
    if (k === "z" && e.shiftKey) op = "redo";
    const nativeEdit = (window as unknown as { apex?: { nativeEdit?: (o: typeof op) => void } }).apex?.nativeEdit;
    if (!nativeEdit) return;
    e.preventDefault(); e.stopPropagation(); nativeEdit(op);
  };
  window.addEventListener("keydown", onEditKey, { capture: true });
  return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keydown", onEditKey, { capture: true }); };
}

/** Human-readable shortcut for a command (first match). */
export function formatCombo(combo: string): string {
  // "+" is itself a key, so split on "+" only between modifier names.
  const parts: string[] = [];
  let rest = combo;
  for (const mod of ["ctrl+", "shift+", "alt+"]) if (rest.startsWith(mod)) { parts.push(mod.slice(0, -1)); rest = rest.slice(mod.length); }
  parts.push(rest);
  return parts.map((p) => (p === " " ? "Space" : p.length <= 1 ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1))).join("+");
}

export function shortcutFor(command: string): string | undefined {
  const combo = Object.entries(SHORTCUTS).find(([, c]) => c === command)?.[0];
  return combo ? formatCombo(combo) : undefined;
}
