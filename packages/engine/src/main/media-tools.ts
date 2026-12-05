/** Thumbnails, conformed audio + peaks, proxies/intermediates, image conversion, stabilisation analysis. */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  ConformRequest, ConformResult, ImageConvertRequest, ProxyRequest, ProxyResult,
  StabilizeRequest, StabilizeResult, ThumbnailRequest, ThumbnailStrip,
} from "../bridge/channels";
import {
  JpegSplitter, conformArgs, convertImageArgs, parseGlobalMotions, parseShowinfoTime, proxyPlan,
  stabilizeDetectArgs, stabilizeMotionArgs, thumbnailArgs, thumbnailStripArgs,
} from "./args";
import { EngineCache, atomicWrite, exists } from "./cache";
import { ProgressParser, isAbortError, run, stderrTail } from "./ffmpeg";
import { Limiter, type JobRegistry } from "./jobs";

export const PEAKS_PER_SECOND = 1000;

export interface ToolContext {
  ffmpeg: string;
  cache: EngineCache;
  jobs: JobRegistry;
  /** hwaccel value that works for decoding ("cuda", "d3d11va", "auto") or undefined. */
  hwaccel?: string;
  availableEncoders: () => Promise<Set<string>>;
  log: (level: "info" | "warn" | "error", message: string) => void;
}

const thumbLimiter = new Limiter(3);
const heavyLimiter = new Limiter(2);
/** De-duplicate concurrent identical requests. */
const inflight = new Map<string, Promise<unknown>>();
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* ------------------------------ thumbnails ------------------------------ */

export async function thumbnail(ctx: ToolContext, req: ThumbnailRequest, isImage: boolean): Promise<Uint8Array> {
  return thumbLimiter.run(async () => {
    const attempt = async (hdr: boolean, hwaccel?: string) => {
      const r = await run(ctx.ffmpeg, thumbnailArgs({ path: req.path, timeSec: req.timeSec, height: req.height, hdr, hwaccel, isImage }), { timeoutMs: 30_000 });
      if (r.code === 0 && r.stdout.length > 4) return r.stdout;
      throw new Error(stderrTail(r.stderr) || `ffmpeg exited ${r.code}`);
    };
    const hdr = !!req.hdr;
    try {
      return new Uint8Array(await attempt(hdr, ctx.hwaccel));
    } catch (first) {
      // Retry without hwaccel / tone-mapping (builds without zscale, odd codecs).
      try {
        return new Uint8Array(await attempt(false, undefined));
      } catch {
        throw first;
      }
    }
  });
}

export async function thumbnailStrip(ctx: ToolContext, key: string, filePath: string, height: number, hdr: boolean, maxFrames: number, durationSec: number): Promise<ThumbnailStrip> {
  const cacheFile = ctx.cache.file("thumbs", `${key}_${Math.round(height)}`, ".strip");
  const cached = await readStrip(cacheFile);
  if (cached) return cached;
  return once(`strip:${cacheFile}`, () => heavyLimiter.run(() => ctx.jobs.run("thumbnails", `Thumbnails: ${path.basename(filePath)}`, async (job) => {
    const splitter = new JpegSplitter();
    const times: number[] = [];
    const exec = async (useHdr: boolean) => {
      splitter.frames.length = 0;
      times.length = 0;
      return run(ctx.ffmpeg, thumbnailStripArgs({ path: filePath, height, hdr: useHdr, durationSec, maxFrames }), {
        signal: job.signal,
        onStdoutData: (c) => splitter.push(c),
        onStderrLine: (line) => {
          const t = parseShowinfoTime(line);
          if (t !== null) {
            times.push(t);
            if (durationSec > 0) job.progress(t / durationSec);
          }
        },
        timeoutMs: 15 * 60_000,
      });
    };
    let r = await exec(hdr);
    if (r.code !== 0 && hdr) r = await exec(false);
    if (r.code !== 0) throw new Error(`Thumbnail strip failed: ${stderrTail(r.stderr)}`);
    const n = Math.min(times.length, splitter.frames.length);
    const strip: ThumbnailStrip = { times: times.slice(0, n), frames: splitter.frames.slice(0, n).map((b) => new Uint8Array(b)) };
    await writeStrip(cacheFile, strip).catch((e) => ctx.log("warn", `thumbnail cache write failed: ${String(e)}`));
    return strip;
  })));
}

/* Strip cache file: [u32 count][f64 times...][u32 len, bytes...]... */
async function writeStrip(file: string, strip: ThumbnailStrip): Promise<void> {
  const n = strip.times.length;
  let size = 4 + n * 8;
  for (const f of strip.frames) size += 4 + f.byteLength;
  const buf = Buffer.alloc(size);
  let o = buf.writeUInt32LE(n, 0);
  for (const t of strip.times) o = buf.writeDoubleLE(t, o);
  for (const f of strip.frames) { o = buf.writeUInt32LE(f.byteLength, o); buf.set(f, o); o += f.byteLength; }
  await atomicWrite(file, buf);
}

async function readStrip(file: string): Promise<ThumbnailStrip | null> {
  if (!exists(file)) return null;
  try {
    const buf = await fsp.readFile(file);
    const n = buf.readUInt32LE(0);
    let o = 4;
    const times: number[] = [];
    for (let i = 0; i < n; i++) { times.push(buf.readDoubleLE(o)); o += 8; }
    const frames: Uint8Array[] = [];
    for (let i = 0; i < n; i++) { const len = buf.readUInt32LE(o); o += 4; frames.push(new Uint8Array(buf.subarray(o, o + len))); o += len; }
    return { times, frames };
  } catch {
    return null;
  }
}

/* ---------------------------- conformed audio ---------------------------- */

export async function conformAudio(ctx: ToolContext, req: ConformRequest): Promise<ConformResult> {
  const sr = Math.round(req.sampleRate);
  const pcmPath = ctx.cache.file("audio", `${req.key}_${sr}_${req.streamIndex}`, ".f32");
  const peaksPath = ctx.cache.file("audio", `${req.key}_${sr}_${req.streamIndex}`, ".peaks");
  const result = (frames: number): ConformResult => ({ pcmPath, peaksPath, sampleRate: sr, channels: 2, frames, peaksPerSecond: PEAKS_PER_SECOND });
  if (exists(pcmPath) && exists(peaksPath)) {
    return result(Math.floor(fs.statSync(pcmPath).size / 8));
  }
  return once(`conform:${pcmPath}`, () => heavyLimiter.run(() => ctx.jobs.run("waveform", `Audio: ${req.label}`, async (job) => {
    const part = `${pcmPath}.part`;
    const parser = new ProgressParser((p) => { if (req.durationSec > 0) job.progress(0.9 * (p.outTimeSec / req.durationSec)); });
    const r = await run(ctx.ffmpeg, conformArgs({ path: req.path, streamIndex: req.streamIndex, sampleRate: sr, trimStartSec: Math.max(0, req.trimStartSec), outPath: part }), {
      signal: job.signal,
      onStdoutLine: (l) => parser.line(l),
      timeoutMs: 2 * 3600_000,
    });
    if (r.code !== 0) {
      await fsp.rm(part, { force: true });
      throw new Error(`Audio decode failed: ${stderrTail(r.stderr) || `exit ${r.code}`}`);
    }
    const frames = await computePeaks(part, peaksPath, sr, (p) => job.progress(0.9 + 0.1 * p), job.signal);
    await fsp.rename(part, pcmPath);
    return result(frames);
  })));
}

/**
 * Peaks: Int16 [min, max] per bucket over both channels, PEAKS_PER_SECOND buckets/s.
 * Returns the number of PCM frames.
 */
export async function computePeaks(pcmPath: string, peaksPath: string, sampleRate: number, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<number> {
  const size = (await fsp.stat(pcmPath)).size;
  const totalFrames = Math.floor(size / 8);
  const framesPerBucket = sampleRate / PEAKS_PER_SECOND;
  const buckets = Math.ceil(totalFrames / framesPerBucket);
  const out = new Int16Array(Math.max(1, buckets) * 2);
  const fh = await fsp.open(pcmPath, "r");
  try {
    const chunkFrames = 1 << 18;
    const buf = Buffer.alloc(chunkFrames * 8);
    let frame = 0;
    let bucket = 0;
    let bucketEnd = framesPerBucket;
    let mn = 1, mx = -1;
    while (frame < totalFrames) {
      if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
      const { bytesRead } = await fh.read(buf, 0, buf.length, frame * 8);
      if (bytesRead <= 0) break;
      const f32 = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(bytesRead / 4));
      const n = Math.floor(f32.length / 2);
      for (let i = 0; i < n; i++) {
        const l = f32[i * 2]!, r = f32[i * 2 + 1]!;
        const lo = l < r ? l : r, hi = l > r ? l : r;
        if (lo < mn) mn = lo;
        if (hi > mx) mx = hi;
        if (frame + i + 1 >= bucketEnd) {
          out[bucket * 2] = toI16(mn);
          out[bucket * 2 + 1] = toI16(mx);
          bucket++;
          bucketEnd = (bucket + 1) * framesPerBucket;
          mn = 1; mx = -1;
        }
      }
      frame += n;
      onProgress?.(frame / Math.max(1, totalFrames));
    }
    if (bucket < buckets && mx >= mn) { out[bucket * 2] = toI16(mn); out[bucket * 2 + 1] = toI16(mx); }
  } finally {
    await fh.close();
  }
  await atomicWrite(peaksPath, new Uint8Array(out.buffer));
  return totalFrames;
}

const toI16 = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * 32767)));

/* --------------------------- proxies / intermediates --------------------------- */

export function proxyPathFor(cache: EngineCache, key: string, scale: 1 | 0.5 | 0.25, container: "mp4" | "webm"): string {
  return cache.file("proxies", `${key}_${scale === 1 ? "full" : scale === 0.5 ? "half" : "quarter"}`, `.${container}`);
}

export function findProxy(cache: EngineCache, key: string, scale: 1 | 0.5 | 0.25): string | null {
  for (const c of ["mp4", "webm"] as const) {
    const p = proxyPathFor(cache, key, scale, c);
    if (exists(p)) return p;
  }
  return null;
}

export async function makeProxy(ctx: ToolContext, req: ProxyRequest, durationSec: number): Promise<ProxyResult> {
  const existing = findProxy(ctx.cache, req.key, req.scale);
  if (existing) return { path: existing, encoder: "cached" };
  const available = await ctx.availableEncoders();
  return once(`proxy:${req.key}:${req.scale}`, () => heavyLimiter.run(() => ctx.jobs.run("proxy", req.label, async (job) => {
    const tryPlan = async (hwaccel: string | undefined, avail: Set<string>) => {
      const probe = proxyPlan({ path: req.path, outPath: "", scale: req.scale, width: req.width, height: req.height, bitDepth: req.bitDepth, hasAlpha: req.hasAlpha, hdr: req.hdr, available: avail, hwaccel });
      const out = proxyPathFor(ctx.cache, req.key, req.scale, probe.container);
      const part = `${out}.part.${probe.container}`;
      const plan = proxyPlan({ path: req.path, outPath: part, scale: req.scale, width: req.width, height: req.height, bitDepth: req.bitDepth, hasAlpha: req.hasAlpha, hdr: req.hdr, available: avail, hwaccel });
      const parser = new ProgressParser((p) => { if (durationSec > 0) job.progress(p.outTimeSec / durationSec); });
      const r = await run(ctx.ffmpeg, plan.args, { signal: job.signal, onStdoutLine: (l) => parser.line(l), timeoutMs: 12 * 3600_000 });
      if (r.code !== 0) {
        await fsp.rm(part, { force: true });
        throw new Error(stderrTail(r.stderr) || `exit ${r.code}`);
      }
      await fsp.rename(part, out);
      return { path: out, encoder: plan.encoder };
    };
    try {
      return await tryPlan(ctx.hwaccel, available);
    } catch (e) {
      if (isAbortError(e) || job.signal.aborted) throw e;
      ctx.log("warn", `proxy with ${[...available].join(",") || "software"} failed (${String(e)}); retrying in software`);
      return tryPlan(undefined, new Set());
    }
  })));
}

/* ------------------------------ image convert ------------------------------ */

export async function convertImage(ctx: ToolContext, req: ImageConvertRequest): Promise<string> {
  const out = ctx.cache.file("images", req.key, ".png");
  if (exists(out)) return out;
  return once(`img:${out}`, async () => {
    const part = `${out}.part.png`;
    const r = await run(ctx.ffmpeg, convertImageArgs(req.path, part), { timeoutMs: 120_000 });
    if (r.code !== 0) { await fsp.rm(part, { force: true }); throw new Error(`Image conversion failed: ${stderrTail(r.stderr)}`); }
    await fsp.rename(part, out);
    return out;
  });
}

/* ------------------------------ stabilisation ------------------------------ */

export async function stabilize(ctx: ToolContext, req: StabilizeRequest, durationSec: number): Promise<StabilizeResult> {
  const cacheFile = ctx.cache.file("stabilize", `${req.key}_${req.shakiness}_${req.accuracy}`, ".json");
  if (exists(cacheFile)) {
    try { return JSON.parse(await fsp.readFile(cacheFile, "utf8")) as StabilizeResult; } catch { /* re-analyse */ }
  }
  return once(`stab:${cacheFile}`, () => heavyLimiter.run(() => ctx.jobs.run("proxy", `Stabilize analysis: ${req.label}`, async (job) => {
    const work = await fsp.mkdtemp(path.join(ctx.cache.dir("temp"), "vidstab-"));
    try {
      const p1 = new ProgressParser((p) => { if (durationSec > 0) job.progress(0.5 * p.outTimeSec / durationSec); });
      const r1 = await run(ctx.ffmpeg, stabilizeDetectArgs(req.path, req.shakiness, req.accuracy), { cwd: work, signal: job.signal, onStdoutLine: (l) => p1.line(l), timeoutMs: 6 * 3600_000 });
      if (r1.code !== 0) throw new Error(`vidstabdetect failed: ${stderrTail(r1.stderr)}`);
      const p2 = new ProgressParser((p) => { if (durationSec > 0) job.progress(0.5 + 0.5 * p.outTimeSec / durationSec); });
      const r2 = await run(ctx.ffmpeg, stabilizeMotionArgs(req.path), { cwd: work, signal: job.signal, onStdoutLine: (l) => p2.line(l), timeoutMs: 6 * 3600_000 });
      if (r2.code !== 0) throw new Error(`vidstabtransform failed: ${stderrTail(r2.stderr)}`);
      const text = await fsp.readFile(path.join(work, "global_motions.trf"), "utf8");
      const result: StabilizeResult = { frames: parseGlobalMotions(text) };
      await atomicWrite(cacheFile, JSON.stringify(result));
      return result;
    } finally {
      await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  })));
}
