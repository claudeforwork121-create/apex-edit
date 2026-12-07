/**
 * Recent errors for Ask Apex's troubleshooting: error toasts, uncaught errors and console.error
 * messages from this session (newest last, at most 50). Nothing leaves the computer.
 */
const log: { at: number; message: string }[] = [];
const IGNORE = [/ResizeObserver loop/i, /Download the React DevTools/i];

export function recordError(message: string): void {
  const m = String(message).trim();
  if (!m || IGNORE.some((r) => r.test(m))) return;
  const last = log[log.length - 1];
  if (last && last.message === m && Date.now() - last.at < 2000) return; // same error repeating
  log.push({ at: Date.now(), message: m });
  if (log.length > 50) log.shift();
}

export const recentErrors = () => log.slice();

let installed = false;
/** Capture uncaught errors, rejected promises and console.error. */
export function installErrorLog(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (e) => recordError(e.message || String(e.error)));
  window.addEventListener("unhandledrejection", (e) => recordError(`Unhandled: ${(e.reason as Error)?.message ?? String(e.reason)}`));
  const orig = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    recordError(args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(" ").slice(0, 500));
    orig(...args);
  };
}
