/** Renderer-side access to the engine bridge (window.apexEngine). */
import { BRIDGE_GLOBAL, type EngineBridge } from "./channels";

declare global {
  interface Window {
    apexEngine?: EngineBridge;
  }
}

export function getBridge(): EngineBridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as Record<string, unknown>)[BRIDGE_GLOBAL];
  return b && typeof b === "object" ? (b as EngineBridge) : null;
}

export function requireBridge(): EngineBridge {
  const b = getBridge();
  if (!b) throw new Error("Engine bridge (window.apexEngine) is missing. Is the engine preload registered?");
  return b;
}

/** URL the renderer can fetch / stream with range requests (UI's apex-media:// protocol). */
export function mediaUrl(path: string): string {
  if (typeof window !== "undefined" && window.apex?.mediaUrl) return window.apex.mediaUrl(path);
  return `apex-media://local/${encodeURIComponent(path)}`;
}
