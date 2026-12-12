/**
 * Motion capture engine download: the pose tracker's runtime (MediaPipe Tasks Vision, WebAssembly)
 * and its model, fetched once on request, checked against pinned SHA-256 sums, and kept in the
 * app's data folder. After that capture works offline. Nothing is downloaded until the user asks.
 */
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { MOCAP_RUNTIME_VERSION, type MocapEngineStatus } from "../bridge/channels";

interface Pinned { name: string; url: string; size: number; sha256: string }

/** The runtime ships inside the npm package; only its two WebAssembly files are kept. */
const RUNTIME_TGZ: Pinned = {
  name: "tasks-vision-1.3.0.tgz",
  url: "https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-1.3.0.tgz",
  size: 9_198_884,
  sha256: "3cd0ef3e0e24d772580eb79c021c971d6efa0f8406bd72ae0c5b46acc9209e7a",
};
const RUNTIME_FILES: { inTar: string; name: string; size: number; sha256: string }[] = [
  { inTar: "package/wasm/vision_wasm_internal.js", name: "vision_wasm_internal.js", size: 336_957, sha256: "63ccda62678e13d5070d638e067406717c299a6e72936979d7c6efc4ae9c272d" },
  { inTar: "package/wasm/vision_wasm_internal.wasm", name: "vision_wasm_internal.wasm", size: 14_936_533, sha256: "c17c385bfc0000852dacf350f92c19a0e4bc353c2e17d96a866259bc9f68fe8e" },
];
/** Pose landmarker, heavy (most accurate), float16, version 1. */
const MODEL: Pinned = {
  name: "pose_landmarker_heavy.task",
  url: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task",
  size: 30_664_242,
  sha256: "64437af838a65d18e5ba7a0d39b465540069bc8aae8308de3e318aad31fcbc7b",
};
export const MOCAP_DOWNLOAD_BYTES = RUNTIME_TGZ.size + MODEL.size;
const MANIFEST = "manifest.json";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Files from an uncompressed tar (ustar), by path. */
export function untar(tar: Uint8Array, want: ReadonlySet<string>): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>(); const dec = new TextDecoder();
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512); if (h.every((x) => x === 0)) break;
    const field = (a: number, n: number) => dec.decode(h.subarray(a, a + n)).replace(/\0[\s\S]*$/, "");
    const prefix = field(345, 155); const name = (prefix ? `${prefix}/` : "") + field(0, 100);
    const size = parseInt(field(124, 12).trim() || "0", 8); const type = field(156, 1);
    off += 512;
    if ((type === "0" || type === "") && want.has(name)) out.set(name, tar.slice(off, off + size));
    off += Math.ceil(size / 512) * 512;
  }
  return out;
}

export class MocapModels {
  private busy: Promise<MocapEngineStatus> | null = null;
  constructor(private readonly root: string, private readonly fetchFn: typeof fetch = fetch) {}
  get dir() { return path.join(this.root, MOCAP_RUNTIME_VERSION); }

  async status(): Promise<MocapEngineStatus> {
    const base = { version: MOCAP_RUNTIME_VERSION, dir: this.dir, downloadBytes: MOCAP_DOWNLOAD_BYTES, model: "heavy" as const };
    try {
      const m = JSON.parse(await fsp.readFile(path.join(this.dir, MANIFEST), "utf8")) as { files: { name: string; size: number }[] };
      // Cheap check (sizes); the hashes were checked when the files were written.
      for (const f of m.files) { const st = await fsp.stat(path.join(this.dir, f.name)); if (st.size !== f.size) return { ...base, installed: false, downloading: !!this.busy }; }
      return { ...base, installed: true, downloading: false, files: m.files.map((f) => f.name) };
    } catch { return { ...base, installed: false, downloading: !!this.busy }; }
  }

  /** Download, check and store everything (once; a second call joins the first). */
  install(progress: (received: number, total: number) => void): Promise<MocapEngineStatus> {
    this.busy ??= this.doInstall(progress).finally(() => { this.busy = null; });
    return this.busy;
  }

  private async get(p: Pinned, done: number, progress: (received: number, total: number) => void): Promise<Uint8Array> {
    const res = await this.fetchFn(p.url);
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${p.name}. Check your internet connection and try again.`);
    const chunks: Uint8Array[] = []; let got = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done: end, value } = await reader.read(); if (end) break;
      chunks.push(value); got += value.length;
      if (got > p.size) throw new Error(`${p.name} is larger than expected; the download was stopped.`);
      progress(done + got, MOCAP_DOWNLOAD_BYTES);
    }
    const buf = new Uint8Array(got); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
    if (got !== p.size || sha(buf) !== p.sha256) throw new Error(`${p.name} didn't match its checksum, so it wasn't used. Try again.`);
    return buf;
  }

  private async doInstall(progress: (received: number, total: number) => void): Promise<MocapEngineStatus> {
    const cur = await this.status(); if (cur.installed) return cur;
    const tmp = `${this.dir}.part`;
    await fsp.rm(tmp, { recursive: true, force: true }); await fsp.mkdir(tmp, { recursive: true });
    const tgz = await this.get(RUNTIME_TGZ, 0, progress);
    const files = untar(zlib.gunzipSync(tgz), new Set(RUNTIME_FILES.map((f) => f.inTar)));
    for (const f of RUNTIME_FILES) {
      const b = files.get(f.inTar);
      if (!b || b.length !== f.size || sha(b) !== f.sha256) throw new Error(`The tracker runtime's ${f.name} didn't match its checksum, so it wasn't used.`);
      await fsp.writeFile(path.join(tmp, f.name), b);
    }
    const model = await this.get(MODEL, RUNTIME_TGZ.size, progress);
    await fsp.writeFile(path.join(tmp, MODEL.name), model);
    const manifest = { version: MOCAP_RUNTIME_VERSION, files: [...RUNTIME_FILES.map((f) => ({ name: f.name, size: f.size, sha256: f.sha256 })), { name: MODEL.name, size: MODEL.size, sha256: MODEL.sha256 }] };
    await fsp.writeFile(path.join(tmp, MANIFEST), JSON.stringify(manifest, null, 2));
    await fsp.rm(this.dir, { recursive: true, force: true });
    await fsp.rename(tmp, this.dir);
    return this.status();
  }

  async remove(): Promise<MocapEngineStatus> {
    await fsp.rm(this.dir, { recursive: true, force: true });
    return this.status();
  }
}
