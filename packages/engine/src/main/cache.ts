/** Engine cache directory layout (conformed audio, peaks, thumbnails, proxies). */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export class EngineCache {
  constructor(readonly root: string) {}

  async init(): Promise<void> {
    for (const d of ["audio", "thumbs", "proxies", "images", "stabilize", "temp"]) {
      await fsp.mkdir(path.join(this.root, d), { recursive: true });
    }
    // Leftover temp files from a crashed session.
    await this.sweepTemp().catch(() => undefined);
  }

  dir(kind: "audio" | "thumbs" | "proxies" | "images" | "stabilize" | "temp"): string {
    return path.join(this.root, kind);
  }

  /** Cache file path; `key` must be a safe token (see safeKey). */
  file(kind: "audio" | "thumbs" | "proxies" | "images" | "stabilize" | "temp", key: string, ext: string): string {
    return path.join(this.dir(kind), `${safeKey(key)}${ext}`);
  }

  /** True if p resolves inside the temp dir (used to validate renderer-supplied paths). */
  isTempPath(p: string): boolean {
    const rel = path.relative(this.dir("temp"), path.resolve(p));
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  isCachePath(p: string): boolean {
    const rel = path.relative(this.root, path.resolve(p));
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  async sweepTemp(maxAgeMs = 24 * 3600 * 1000): Promise<void> {
    const dir = this.dir("temp");
    const now = Date.now();
    for (const name of await fsp.readdir(dir)) {
      const p = path.join(dir, name);
      try {
        const st = await fsp.stat(p);
        if (now - st.mtimeMs > maxAgeMs) await fsp.rm(p, { force: true, recursive: true });
      } catch { /* ignore */ }
    }
  }
}

/** Keys come from the renderer: allow only [A-Za-z0-9_-] (hashes, ids). */
export function safeKey(key: string): string {
  const k = String(key).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 96);
  if (!k) throw new Error("empty cache key");
  return k;
}

/** Stable identity of a source file: path + size + mtime. */
export function fileKey(filePath: string, sizeBytes: number, mtimeMs: number): string {
  return crypto.createHash("sha1").update(`${path.resolve(filePath)}|${sizeBytes}|${Math.round(mtimeMs)}`).digest("hex").slice(0, 24);
}

export const exists = (p: string): boolean => {
  try { return fs.statSync(p).isFile(); } catch { return false; }
};

/** Write via temp file + rename so readers never see half a file. */
export async function atomicWrite(target: string, data: Uint8Array | string): Promise<void> {
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, target);
}
