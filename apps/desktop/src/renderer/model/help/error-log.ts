/**
 * Recent errors and warnings for Ask Apex and Help → Report a 3D problem: error toasts, uncaught
 * errors, console.error and console.warn from this session (newest last, at most 50 of each).
 * Nothing leaves the computer.
 */
export interface LogEntry { at: number; message: string; level: "error" | "warning" }
const log: LogEntry[] = [];
const IGNORE = [/ResizeObserver loop/i, /Download the React DevTools/i];

function push(level: LogEntry["level"], message: string): void {
  const m = String(message).trim();
  if (!m || IGNORE.some((r) => r.test(m))) return;
  const last = log[log.length - 1];
  if (last && last.message === m && Date.now() - last.at < 2000) return; // same message repeating
  log.push({ at: Date.now(), message: m, level });
  if (log.length > 100) log.shift();
}

export const recordError = (message: string): void => push("error", message);
export const recordWarning = (message: string): void => push("warning", message);

/** Errors only (Ask Apex checks). */
export const recentErrors = () => log.filter((e) => e.level === "error").slice(-50);
/** Errors and warnings, newest last. */
export const recentLog = (n = 50) => log.slice(-n);

const text = (args: unknown[]) => args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(" ").slice(0, 500);

let installed = false;
/** Capture uncaught errors, rejected promises, console.error and console.warn. */
export function installErrorLog(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (e) => recordError(e.message || String(e.error)));
  window.addEventListener("unhandledrejection", (e) => recordError(`Unhandled: ${(e.reason as Error)?.message ?? String(e.reason)}`));
  const origE = console.error.bind(console), origW = console.warn.bind(console);
  console.error = (...args: unknown[]) => { recordError(text(args)); origE(...args); };
  console.warn = (...args: unknown[]) => { recordWarning(text(args)); origW(...args); };
}
