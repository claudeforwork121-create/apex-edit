import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useEditor } from "../state/store";
import { Icon } from "./icons";

/* ---------------- resizable split ---------------- */

export function Split({ dir, initial, min = 120, max, persistKey, children, second = false }: {
  dir: "row" | "col"; initial: number; min?: number; max?: number; persistKey?: string; children: [ReactNode, ReactNode];
  /** If true, `initial` sizes the SECOND pane instead of the first. */
  second?: boolean;
}) {
  const [size, setSize] = useState<number>(() => {
    if (persistKey) { const v = Number(localStorage.getItem(`split:${persistKey}`)); if (v > 0) return v; }
    return initial;
  });
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!dragging || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const total = dir === "row" ? r.width : r.height;
    let pos = dir === "row" ? e.clientX - r.left : e.clientY - r.top;
    if (second) pos = total - pos;
    const hi = Math.min(max ?? Infinity, total - min);
    setSize(Math.max(min, Math.min(hi, pos)));
  };
  const onUp = () => {
    setDragging(false);
    if (persistKey) try { localStorage.setItem(`split:${persistKey}`, String(Math.round(size))); } catch { /* ignore */ }
    window.dispatchEvent(new Event("resize"));
  };
  const fixed: CSSProperties = dir === "row" ? { width: size, flex: `0 0 ${size}px` } : { height: size, flex: `0 0 ${size}px` };
  const flex: CSSProperties = { flex: 1 };
  // A closed, minimized or popped-out section leaves its pane empty: the other side takes the room.
  const [a, b] = children;
  if (!a || !b) return <div ref={ref} className={`split ${dir}`} style={{ flex: 1 }}><div className="pane" style={flex}>{a || b}</div></div>;
  return (
    <div ref={ref} className={`split ${dir}`} style={{ flex: 1 }}>
      <div className="pane" style={second ? flex : fixed}>{children[0]}</div>
      <div className={`splitter ${dir} ${dragging ? "dragging" : ""}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
      <div className="pane" style={second ? fixed : flex}>{children[1]}</div>
    </div>
  );
}

/* ---------------- context menu ---------------- */

export interface MenuItem { label?: string; shortcut?: string; disabled?: boolean; onClick?: () => void; separator?: boolean }

type OpenMenu = { x: number; y: number; items: MenuItem[]; doc: Document };
let openMenu: ((m: OpenMenu | null) => void) | null = null;
/** Opens at the pointer, in whichever window the event came from (main window or a pop-out). */
export function showContextMenu(e: { clientX: number; clientY: number; preventDefault: () => void; target?: EventTarget | null }, items: MenuItem[]) {
  e.preventDefault();
  const doc = (e.target as Node | null | undefined)?.ownerDocument ?? document;
  openMenu?.({ x: e.clientX, y: e.clientY, items, doc });
}

export function ContextMenuHost() {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useEffect(() => { openMenu = setMenu; return () => { openMenu = null; }; }, []);
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const w = menu.doc.defaultView ?? window;
    setPos({ x: Math.max(4, Math.min(menu.x, w.innerWidth - r.width - 6)), y: Math.max(4, Math.min(menu.y, w.innerHeight - r.height - 6)) });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const wins = [...new Set([window, menu.doc.defaultView ?? window])];
    for (const w of wins) { w.addEventListener("pointerdown", close); w.addEventListener("blur", close); w.addEventListener("keydown", onKey); }
    return () => { for (const w of wins) { w.removeEventListener("pointerdown", close); w.removeEventListener("blur", close); w.removeEventListener("keydown", onKey); } };
  }, [menu]);
  if (!menu) return null;
  return createPortal(
    <div ref={ref} className="ctx-menu" style={{ left: pos.x, top: pos.y }} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {menu.items.map((it, i) => it.separator ? <div key={i} className="ctx-sep" /> : (
        <div key={i} className={`ctx-item ${it.disabled ? "disabled" : ""}`} onClick={() => { if (it.disabled) return; setMenu(null); it.onClick?.(); }}>
          <span>{it.label}</span>{it.shortcut && <span className="sc">{it.shortcut}</span>}
        </div>
      ))}
    </div>,
    menu.doc.body,
  );
}

/* ---------------- modal ---------------- */

export function Modal({ title, onClose, children, footer, width }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={width ? { width } : undefined} role="dialog" aria-modal="true">
        <div className="modal-head"><span>{title}</span><span className="spacer" /><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* ---------------- scrubbable number ---------------- */

/** Drag horizontally to change, click to type. Calls onChange live and onCommit at the end. */
export function ScrubNumber({ value, onChange, onBegin, onCommit, step = 0.1, min, max, decimals = 2, unit, width = 56 }: {
  value: number; onChange: (v: number) => void; onBegin?: () => void; onCommit?: () => void;
  step?: number; min?: number; max?: number; decimals?: number; unit?: string; width?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const drag = useRef<{ x: number; v: number; moved: boolean } | null>(null);
  const clamp = useCallback((v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)), [min, max]);

  if (editing) {
    return (
      <span className="scrub" style={{ width }}>
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)}
          onBlur={() => { const v = Number(text); if (Number.isFinite(v)) { onBegin?.(); onChange(clamp(v)); onCommit?.(); } setEditing(false); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setEditing(false); } e.stopPropagation(); }} />
      </span>
    );
  }
  return (
    <span className="scrub" style={{ width }}
      onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, v: value, moved: false }; }}
      onPointerMove={(e) => {
        const d = drag.current; if (!d) return;
        const dx = e.clientX - d.x;
        if (!d.moved && Math.abs(dx) < 3) return;
        if (!d.moved) { d.moved = true; onBegin?.(); }
        const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
        onChange(clamp(d.v + dx * step * mult));
      }}
      onPointerUp={() => {
        const d = drag.current; drag.current = null;
        if (d?.moved) onCommit?.();
        else { setText(String(Number(value.toFixed(decimals)))); setEditing(true); }
      }}
      title="Drag to change (Shift = faster, Alt = finer). Click to type."
    >
      {value.toFixed(decimals)}{unit ? <span className="muted"> {unit}</span> : null}
    </span>
  );
}

/* ---------------- toasts ---------------- */

export function Toasts() {
  const toasts = useEditor((s) => s.toasts);
  const dismiss = useEditor((s) => s.dismissToast);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismiss(t.id)}>
          <div>{t.message}</div>
          {t.detail && <div className="detail">{t.detail}</div>}
        </div>
      ))}
    </div>
  );
}

/* ---------------- canvas sizing hook ---------------- */

/** Observe an element's CSS size. */
export function useElementSize<T extends HTMLElement>(): [React.RefObject<T>, { width: number; height: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

export const colorToCss = (c: readonly number[]) =>
  `rgba(${[c[0], c[1], c[2]].map((v) => Math.round(linToSrgbPublic(v ?? 0) * 255)).join(",")},${c[3] ?? 1})`;
const linToSrgbPublic = (v: number) => { const x = Math.min(1, Math.max(0, v)); return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; };

/** Project colours are LINEAR-light (contract); colour pickers and CSS work in sRGB. */
const linToSrgb = (v: number) => { const x = Math.min(1, Math.max(0, v)); return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; };
const srgbToLin = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

export const colorToHex = (c: readonly number[]) =>
  "#" + [c[0], c[1], c[2]].map((v) => Math.round(linToSrgb(v ?? 0) * 255).toString(16).padStart(2, "0")).join("");

export const hexToColor = (hex: string, alpha = 1): [number, number, number, number] => {
  const h = hex.replace("#", "");
  return [srgbToLin(parseInt(h.slice(0, 2), 16) / 255), srgbToLin(parseInt(h.slice(2, 4), 16) / 255), srgbToLin(parseInt(h.slice(4, 6), 16) / 255), alpha];
};

export const formatBytes = (b: number) => b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : b > 1e3 ? `${(b / 1e3).toFixed(0)} KB` : `${b} B`;
