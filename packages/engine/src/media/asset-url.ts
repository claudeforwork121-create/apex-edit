/** URL helpers for media and bundled assets in Electron (dev server or file://). */
import { mediaUrl } from "../bridge/client";

/**
 * Bundled assets (WASM, worklets) resolve to file:// URLs in packaged builds,
 * which workers with opaque origins can't fetch. Route those through the UI's
 * apex-media:// protocol (CORS-enabled, range-capable) instead.
 */
export function assetUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url, typeof location !== "undefined" ? location.href : "file:///");
  } catch {
    return url;
  }
  if (u.protocol !== "file:") return u.href;
  let p = decodeURIComponent(u.pathname);
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1); // /C:/... → C:/...
  return mediaUrl(p);
}

export { mediaUrl };

/** Stable id for engine-assigned media ids. */
export function newMediaId(): string {
  const r = new Uint8Array(9);
  crypto.getRandomValues(r);
  return "m_" + Array.from(r, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 14);
}

/** File identity token for cache keys (path + size + mtime), FNV-1a 64-bit as hex. */
export function fileIdentity(path: string, size: number, mtimeMs: number): string {
  const s = `${path}|${size}|${Math.round(mtimeMs)}`;
  let h1 = 0x811c9dc5, h2 = 0xcbf29ce4;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x01000193 ^ 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
