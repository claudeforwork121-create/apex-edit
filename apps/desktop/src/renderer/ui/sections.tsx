/**
 * Sections: every big part of the window (media, monitor, inspector, timeline, 3D view…) lives in
 * one persistent element that moves between its docked slot, a pop-out window and a hidden parking
 * spot. Moving the element (instead of re-mounting) keeps scroll positions, canvases, GPU contexts
 * and the 3D viewport alive, so popping out and docking back is instant and loses nothing.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { applyLook, BUILTIN_LAYOUTS, SECTIONS, sectionTitle, useLayout, VIEWPORT_SECTIONS, type SectionId } from "../state/layout";
import { showContextMenu, type MenuItem } from "./common";
import { useEditor } from "../state/store";

/* ---------------- persistent hosts ---------------- */

const hosts = new Map<SectionId, HTMLDivElement>();
let parking: HTMLDivElement | null = null;
function park(): HTMLDivElement {
  if (!parking) { parking = document.createElement("div"); parking.className = "section-parking"; parking.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:600px;visibility:hidden;pointer-events:none"; document.body.appendChild(parking); }
  return parking;
}
export function sectionHost(id: SectionId): HTMLDivElement {
  let h = hosts.get(id);
  if (!h) { h = document.createElement("div"); h.className = "section-host"; h.dataset.section = id; park().appendChild(h); hosts.set(id, h); }
  return h;
}
/** Move a section's element somewhere (a slot, a pop-out body) or back to parking. */
function place(id: SectionId, into: HTMLElement | null): void {
  const h = sectionHost(id); const to = into ?? park();
  if (h.parentElement !== to) { if (to.ownerDocument !== h.ownerDocument) to.ownerDocument.adoptNode(h); to.appendChild(h); }
  // Canvases and layout code listen for window resizes.
  window.dispatchEvent(new Event("resize"));
}

/* ---------------- which slot currently shows each section ---------------- */

const claims = new Map<SectionId, HTMLElement>();
const mountedOnce = new Set<SectionId>();
/** Always kept mounted: the edit layout (engine program canvas, timeline state). */
const KEEP: SectionId[] = ["media", "monitor", "inspector", "timeline"];

/** The menu for a section: pop out / dock back, minimize, close, open others, layouts, customize. */
export function sectionMenu(id: SectionId): MenuItem[] {
  const L = useLayout.getState(); const mode = L.sections[id].mode;
  const items: MenuItem[] = [
    { label: `${sectionTitle(id)}`, disabled: true },
    mode === "popped" ? { label: "Dock back", onClick: () => L.setMode(id, "docked") } : { label: "Pop out into a window", onClick: () => { L.setClean(id, false); L.setMode(id, "popped"); } },
    ...(VIEWPORT_SECTIONS.includes(id) ? [mode === "popped"
      ? { label: L.sections[id].clean ? "Show the UI in its window" : "Viewport only (hide the UI)", onClick: () => L.setClean(id, !L.sections[id].clean) }
      : { label: `Pop out ${id === "scene" ? "the 3D viewport" : "the picture"} only (no UI)`, onClick: () => { L.setClean(id, true); L.setMode(id, "popped"); } }] : []),
    { label: "Minimize", disabled: mode === "minimized", onClick: () => L.setMode(id, "minimized") },
    { label: "Close", onClick: () => L.setMode(id, "closed") },
    { separator: true },
  ];
  const others = SECTIONS.filter((s) => s.id !== id && L.sections[s.id].mode !== "docked");
  for (const s of others) items.push({ label: `Open ${s.title}${L.sections[s.id].mode === "popped" ? " (in its window)" : ""}`, onClick: () => openSection(s.id) });
  if (others.length) items.push({ separator: true });
  for (const l of [...BUILTIN_LAYOUTS, ...L.saved]) items.push({ label: `Layout: ${l.name}`, onClick: () => applyLayoutNamed(l.name) });
  items.push({ label: "Save layout…", onClick: () => { useLayout.getState().set({ customizeOpen: true }); } });
  items.push({ separator: true }, { label: "Customize…", onClick: () => useLayout.getState().set({ customizeOpen: true }) });
  return items;
}

export function openSection(id: SectionId): void {
  const L = useLayout.getState();
  if (L.sections[id].mode === "popped") { popouts.get(id)?.focus(); return; }
  L.setMode(id, "docked");
  // Bring up the workspace that shows it.
  const ws = { scopes: "color", sceneMedia: "scene", scene: "scene", cad: "cad" } as Partial<Record<SectionId, string>>;
  const want = ws[id]; const cur = useEditor.getState().workspace;
  if (want && cur !== want) useEditor.getState().set({ workspace: want as never });
  if (!want && (cur === "scene" || cur === "cad") && id !== "inspector") useEditor.getState().set({ workspace: "edit" as never });
}
export function applyLayoutNamed(name: string): void {
  const L = useLayout.getState(); const l = [...BUILTIN_LAYOUTS, ...L.saved].find((x) => x.name === name); if (!l) return;
  L.applyLayout(l);
  if (l.workspace) useEditor.getState().set({ workspace: l.workspace as never });
}

/* ---------------- docked slot ---------------- */

/** Where a docked section sits in a layout. Render it only when the section is docked. */
export function Slot({ id, active = true }: { id: SectionId; active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const mode = useLayout((s) => s.sections[id].mode);
  useLayoutEffect(() => {
    const el = ref.current; if (!el || !active || mode !== "docked") return;
    claims.set(id, el); bump(); place(id, el);
    return () => { if (claims.get(id) === el) { claims.delete(id); bump(); if (sectionHost(id).parentElement === el) place(id, null); } };
  }, [id, active, mode]);
  return (
    <div className="section-slot" data-slot={id} onContextMenu={(e) => {
      // Right-click on a panel's own header bar (if the panel didn't use it) opens the section menu.
      if (e.defaultPrevented) return;
      if ((e.target as HTMLElement).closest(".panel-head, .section-bar")) showContextMenu(e, sectionMenu(id));
    }}>
      <SectionBar id={id} />
      <div ref={ref} className="section-body" />
    </div>
  );
}

function SectionBar({ id }: { id: SectionId }) {
  const mode = useLayout((s) => s.sections[id].mode);
  const L = useLayout.getState();
  return (
    <div className="section-bar" data-testid={`section-bar-${id}`} onDoubleClick={() => L.setMode(id, mode === "popped" ? "docked" : "popped")}>
      <span className="section-title">{sectionTitle(id)}</span>
      <span className="spacer" />
      <button className="section-btn" title="Minimize (tab on the bottom strip)" onClick={() => L.setMode(id, "minimized")}>–</button>
      <button className="section-btn" title={mode === "popped" ? "Dock back" : "Pop out into its own window"} data-testid={`popout-${id}`} onClick={() => L.setMode(id, mode === "popped" ? "docked" : "popped")}>{mode === "popped" ? "⇲" : "⧉"}</button>
      <button className="section-btn" title="More (or right-click)" onClick={(e) => showContextMenu(e, sectionMenu(id))}>⋯</button>
    </div>
  );
}

/* ---------------- content (mounted once, shown wherever its host is) ---------------- */

let claimRev = 0; const claimSubs = new Set<() => void>();
function bump() { claimRev++; for (const f of claimSubs) f(); }
function useClaims() { const [, set] = useState(0); useEffect(() => { const f = () => set(claimRev); claimSubs.add(f); return () => { claimSubs.delete(f); }; }, []); }

/** Renders every section's content into its persistent host. */
export function SectionContents({ render }: { render: Record<SectionId, () => ReactNode> }) {
  useClaims();
  const sections = useLayout((s) => s.sections);
  return (
    <>
      {SECTIONS.map(({ id }) => {
        const mode = sections[id].mode;
        const live = KEEP.includes(id) || mode === "popped" || claims.has(id) || (mode === "minimized" && mountedOnce.has(id));
        if (!live) { mountedOnce.delete(id); return null; }
        mountedOnce.add(id);
        return <PortalInto key={id} id={id}>{render[id]()}</PortalInto>;
      })}
    </>
  );
}
function PortalInto({ id, children }: { id: SectionId; children: ReactNode }) { return createPortal(<div className="section-content">{children}</div>, sectionHost(id)); }

/* ---------------- pop-out windows ---------------- */

const popouts = new Map<SectionId, Window>();
let popSeq = 0;
// For tests: the document of a section's pop-out window, if it's open.
if (typeof window !== "undefined") (window as unknown as { __apexPopoutDoc?: (id: SectionId) => Document | null }).__apexPopoutDoc = (id) => { const w = popouts.get(id); return w && !w.closed ? w.document : null; };
let quitting = false;
if (typeof window !== "undefined") window.addEventListener("beforeunload", () => { quitting = true; for (const w of popouts.values()) w.close(); });

/** Keeps one native window open for every popped-out section. */
export function Popouts() {
  const sections = useLayout((s) => s.sections);
  const ui = useLayout((s) => s.ui);
  const popped = SECTIONS.filter((s) => sections[s.id].mode === "popped").map((s) => s.id);
  useEffect(() => {
    for (const id of popped) if (!popouts.has(id)) openWindow(id);
    for (const [id, w] of [...popouts]) if (!popped.includes(id)) closeWindow(id, w);
  }, [popped.join(",")]);
  useEffect(() => { for (const w of popouts.values()) applyLook(w.document, ui); }, [ui]);
  useEffect(() => { for (const [id, w] of popouts) w.document.querySelector(".popout-root")?.classList.toggle("clean", !!sections[id].clean); }, [sections]);
  return null;
}

function openWindow(id: SectionId): void {
  const L = useLayout.getState(); const b = L.sections[id].bounds;
  const feat = b ? `left=${b.x},top=${b.y},width=${b.w},height=${b.h}` : "width=900,height=640";
  const w = window.open("about:blank", `apex-section-${id}-${++popSeq}`, feat);
  if (!w) { L.setMode(id, "docked"); useEditor.getState().toast("warning", "Couldn't open a window", `${sectionTitle(id)} stays docked.`); return; }
  popouts.set(id, w);
  const doc = w.document;
  doc.title = `${sectionTitle(id)} — Apex Edit`;
  // Same styles as the main window.
  for (const n of document.querySelectorAll("style, link[rel='stylesheet']")) doc.head.appendChild(doc.importNode(n, true));
  const base = doc.createElement("style");
  base.textContent = "html,body{height:100%;margin:0;overflow:hidden} body{display:flex;flex-direction:column;background:var(--bg-0)} .popout-root{flex:1;display:flex;flex-direction:column;min-height:0}";
  doc.head.appendChild(base);
  applyLook(doc, L.ui);
  const root = doc.createElement("div"); root.className = "popout-root"; doc.body.appendChild(root);
  const bar = doc.createElement("div"); bar.className = "section-bar popout-bar";
  bar.innerHTML = `<span class="section-title"></span><span class="spacer"></span><button class="section-btn" data-act="min" title="Minimize to the bottom strip">–</button><button class="section-btn" data-act="dock" title="Dock back">⇲</button><button class="section-btn" data-act="menu" title="More (or right-click)">⋯</button>`;
  bar.querySelector(".section-title")!.textContent = sectionTitle(id);
  bar.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest("button")?.dataset.act;
    if (act === "dock") useLayout.getState().setMode(id, "docked");
    if (act === "min") useLayout.getState().setMode(id, "minimized");
    if (act === "menu") showContextMenu(e, sectionMenu(id));
  });
  bar.addEventListener("contextmenu", (e) => showContextMenu(e, sectionMenu(id)));
  const body = doc.createElement("div"); body.className = "section-body"; root.append(bar, body);
  // Viewport-only windows: no UI, just the picture filling the window. Controls fade in when the pointer moves.
  root.classList.toggle("clean", !!L.sections[id].clean);
  const ctl = doc.createElement("div"); ctl.className = "clean-controls";
  ctl.innerHTML = `<button data-act="ui" title="Show the UI">Show UI</button><button data-act="full" title="Full screen (Esc leaves)">Full screen</button><button data-act="dock" title="Dock back into the main window">Dock back</button>`;
  ctl.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest("button")?.dataset.act;
    if (act === "ui") useLayout.getState().setClean(id, false);
    if (act === "dock") useLayout.getState().setMode(id, "docked");
    if (act === "full") { if (doc.fullscreenElement) void doc.exitFullscreen(); else void doc.documentElement.requestFullscreen(); }
  });
  root.appendChild(ctl);
  let hideT = 0;
  doc.addEventListener("pointermove", () => { root.classList.add("pointer-active"); w.clearTimeout(hideT); hideT = w.setTimeout(() => root.classList.remove("pointer-active"), 1800); });
  place(id, body);
  forwardEvents(w);
  // Remember where the window is, for next time.
  const save = () => { if (!w.closed) useLayout.getState().setBounds(id, { x: w.screenX, y: w.screenY, w: w.outerWidth, h: w.outerHeight }); };
  const t = window.setInterval(save, 1500); w.addEventListener("resize", save);
  w.addEventListener("pagehide", () => {
    window.clearInterval(t);
    // Bring the element home before its window's document goes away.
    if (sectionHost(id).ownerDocument === doc) place(id, null);
    // A newer window for this section may already be open (docked and popped again quickly).
    if (popouts.get(id) !== w) return;
    popouts.delete(id);
    // Closed by the user (not by quitting or docking): dock it back where it was.
    window.setTimeout(() => { if (!quitting && !popouts.has(id) && useLayout.getState().sections[id].mode === "popped") useLayout.getState().setMode(id, "docked"); }, 250);
  });
}
function closeWindow(id: SectionId, w: Window): void {
  if (sectionHost(id).ownerDocument === w.document) place(id, null);
  popouts.delete(id); w.close();
}

const typing = (t: EventTarget | null) => { const el = t as HTMLElement | null; const tag = el?.tagName; return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!el?.isContentEditable; };
/** Code in the app listens on the main window; pass the pop-out's pointer and key events along. */
function forwardEvents(w: Window): void {
  const fwdPointer = (e: PointerEvent) => window.dispatchEvent(new PointerEvent(e.type, e));
  w.addEventListener("pointermove", fwdPointer); w.addEventListener("pointerup", fwdPointer);
  const mac = /Mac/i.test(navigator.platform || navigator.userAgent);
  const EDIT: Record<string, "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"> = { v: "paste", c: "copy", x: "cut", a: "selectAll", z: "undo" };
  w.addEventListener("keydown", (e) => {
    if (typing(e.target)) {
      const op = mac && e.metaKey && !e.ctrlKey && !e.altKey ? (e.key.toLowerCase() === "z" && e.shiftKey ? "redo" : EDIT[e.key.toLowerCase()]) : undefined;
      const nativeEdit = (window as unknown as { apex?: { nativeEdit?: (o: string) => void } }).apex?.nativeEdit;
      if (op && nativeEdit) { e.preventDefault(); nativeEdit(op); }
      return;
    }
    const f = new KeyboardEvent("keydown", e); window.dispatchEvent(f); if (f.defaultPrevented) e.preventDefault();
  }, true);
  w.addEventListener("keyup", (e) => { if (!typing(e.target)) window.dispatchEvent(new KeyboardEvent("keyup", e)); });
}

/* ---------------- bottom strip of minimized sections ---------------- */

export function MinimizedStrip() {
  const sections = useLayout((s) => s.sections);
  const mins = SECTIONS.filter((s) => sections[s.id].mode === "minimized");
  // Always present (an empty row when nothing is minimized) so the window grid keeps its rows.
  return (
    <div className={mins.length ? "min-strip" : ""} data-testid="min-strip">
      {mins.map((s) => (
        <button key={s.id} className="min-tab" data-testid={`min-tab-${s.id}`} title={`Open ${s.title} (${s.where})`}
          onClick={() => openSection(s.id)} onContextMenu={(e) => showContextMenu(e, sectionMenu(s.id))}>{s.title}</button>
      ))}
    </div>
  );
}
