/**
 * Engine main-process entry: FFmpeg/ffprobe services, caches, background jobs
 * and export muxing, exposed to the renderer over IPC (see src/bridge/channels).
 */
import type { App, IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { EncoderInfo, JobStatus } from "@apex/contract";
import {
  ENGINE_VERSION, EVENT_CHANNEL, type ConformRequest, type ExportSessionSpec, type FileStat, type HelloInfo,
  type ImageConvertRequest, type InvokeChannel, type InvokeMap, type MainEvent, type ProxyRequest,
  type StabilizeRequest, type ThumbnailRequest,
} from "../bridge/channels";
import { EngineCache, safeKey } from "./cache";
import { detectEncoders, type EncoderDetection } from "./encoders";
import { ExportSession } from "./export-session";
import { binaryVersion, resolveBinary } from "./ffmpeg";
import { listSystemFonts } from "./fonts";
import { JobRegistry } from "./jobs";
import { conformAudio, convertImage, findProxy, makeProxy, stabilize, thumbnail, thumbnailStrip, type ToolContext } from "./media-tools";
import { MocapModels } from "./mocap-models";
import { probeFile } from "./probe";

export interface EngineMainContext {
  ipcMain: IpcMain;
  app: App;
  engineResourcesDir: string;
  isDev: boolean;
}

/* ------------------------------ validation ------------------------------ */

class ArgError extends Error {}
const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v.length === 0 || v.length > 32_768) throw new ArgError(`${name} must be a non-empty string`);
  return v;
};
const absPath = (v: unknown, name: string): string => {
  const p = str(v, name);
  if (!path.isAbsolute(p)) throw new ArgError(`${name} must be an absolute path`);
  return path.normalize(p);
};
const numArg = (v: unknown, name: string, min = -Infinity, max = Infinity): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new ArgError(`${name} must be a number in [${min}, ${max}]`);
  return v;
};
const bytes = (v: unknown, name: string): Uint8Array => {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  throw new ArgError(`${name} must be bytes`);
};
const obj = (v: unknown, name: string): Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ArgError(`${name} must be an object`);
  return v as Record<string, unknown>;
};
const scaleArg = (v: unknown): 1 | 0.5 | 0.25 => {
  if (v === 1 || v === 0.5 || v === 0.25) return v;
  throw new ArgError("scale must be 1, 0.5 or 0.25");
};

/* ------------------------------ registration ------------------------------ */

let registered = false;

export function registerEngineMain(ctx: EngineMainContext): void {
  if (registered) return;
  registered = true;
  const { ipcMain, app } = ctx;

  const ffmpegStatus = resolveBinary("ffmpeg", ctx.engineResourcesDir);
  const ffprobeStatus = resolveBinary("ffprobe", ctx.engineResourcesDir);
  const cache = new EngineCache(path.join(app.getPath("userData"), "EngineCache"));
  const cacheReady = cache.init().catch((e) => console.error("[engine] cache init failed", e));

  const subscribers = new Set<WebContents>();
  const broadcast = (e: MainEvent) => {
    for (const wc of subscribers) {
      if (wc.isDestroyed()) { subscribers.delete(wc); continue; }
      wc.send(EVENT_CHANNEL, e);
    }
  };
  const log = (level: "info" | "warn" | "error", message: string) => {
    (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(`[engine] ${message}`);
    broadcast({ type: "log", level, message });
  };
  const jobs = new JobRegistry((job: JobStatus) => broadcast({ type: "job", job }));

  let detection: Promise<EncoderDetection> | null = null;
  const getDetection = (refresh = false): Promise<EncoderDetection> => {
    if (!ffmpegStatus.available) return Promise.resolve({ infos: [], usable: new Set(), hwaccels: [] });
    if (!detection || refresh) {
      detection = detectEncoders(ffmpegStatus.path).catch((e) => {
        log("warn", `encoder detection failed: ${String(e)}`);
        return { infos: [] as EncoderInfo[], usable: new Set<string>(), hwaccels: [] };
      });
    }
    return detection;
  };
  // Warm up in the background so the first export dialog is instant.
  if (ffmpegStatus.available) setTimeout(() => void getDetection(), 1500);

  const tools: ToolContext = {
    ffmpeg: ffmpegStatus.path,
    cache,
    jobs,
    hwaccel: "auto",
    availableEncoders: async () => (await getDetection()).usable,
    log,
  };
  const requireFfmpeg = () => {
    if (!ffmpegStatus.available) {
      throw new Error("FFmpeg was not found. Run `npm run fetch-resources -w @apex/engine` (or set APEX_FFMPEG).");
    }
  };
  const requireFfprobe = () => {
    if (!ffprobeStatus.available) {
      throw new Error("ffprobe was not found. Run `npm run fetch-resources -w @apex/engine` (or set APEX_FFPROBE).");
    }
  };

  const sessions = new Map<string, ExportSession>();
  let ffmpegVersion: Promise<string | undefined> | null = null;

  type Handler<C extends InvokeChannel> = (e: IpcMainInvokeEvent, ...args: unknown[]) => Promise<InvokeMap[C]["result"]> | InvokeMap[C]["result"];
  const handle = <C extends InvokeChannel>(channel: C, fn: Handler<C>) => {
    ipcMain.handle(channel, async (e, ...args: unknown[]) => {
      try {
        return await fn(e, ...args);
      } catch (err) {
        // Electron serialises only the message; keep it user-readable.
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(msg);
      }
    });
  };

  handle("apex-engine:hello", async (): Promise<HelloInfo> => {
    await cacheReady;
    ffmpegVersion ??= ffmpegStatus.available ? binaryVersion(ffmpegStatus.path) : Promise.resolve(undefined);
    const det = await Promise.race([getDetection(), new Promise<null>((r) => setTimeout(() => r(null), 50))]);
    return {
      engineVersion: ENGINE_VERSION,
      platform: process.platform,
      ffmpeg: { ...ffmpegStatus, version: await ffmpegVersion },
      ffprobe: ffprobeStatus,
      cacheDir: cache.root,
      isDev: ctx.isDev,
      hwaccels: det?.hwaccels ?? [],
    };
  });

  const mocap = new MocapModels(path.join(app.getPath("userData"), "Mocap"));
  const depthPath = path.join(ctx.engineResourcesDir, "mocap", "depth.bin");
  handle("apex-engine:mocap-status", async () => ({ ...(await mocap.status()), ...(fs.existsSync(depthPath) ? { depthPath } : {}) }));
  handle("apex-engine:mocap-install", () => {
    let last = 0;
    return mocap.install((received, total) => { const now = Date.now(); if (now - last > 150 || received === total) { last = now; broadcast({ type: "mocap-download", received, total }); } });
  });
  handle("apex-engine:mocap-remove", () => mocap.remove());

  handle("apex-engine:subscribe", (e) => {
    const wc = e.sender;
    if (!subscribers.has(wc)) {
      subscribers.add(wc);
      wc.once("destroyed", () => subscribers.delete(wc));
    }
    return true as const;
  });

  handle("apex-engine:stat", async (_e, p): Promise<FileStat> => {
    const file = absPath(p, "path");
    try {
      const st = await fsp.stat(file);
      return { exists: true, isFile: st.isFile(), sizeBytes: st.size, mtimeMs: st.mtimeMs };
    } catch {
      return { exists: false, isFile: false, sizeBytes: 0, mtimeMs: 0 };
    }
  });

  handle("apex-engine:find-textures", async (_e, p) => findTextures(absPath(p, "path")));

  handle("apex-engine:probe", async (_e, p) => {
    requireFfprobe();
    return probeFile(ffprobeStatus.path, absPath(p, "path"));
  });

  handle("apex-engine:thumbnail", async (_e, r) => {
    requireFfmpeg();
    const o = obj(r, "request");
    const req: ThumbnailRequest = {
      path: absPath(o.path, "path"),
      timeSec: numArg(o.timeSec, "timeSec", 0, 1e7),
      height: numArg(o.height, "height", 8, 4320),
      hdr: o.hdr === true,
    };
    const image = /\.(png|jpe?g|webp|gif|bmp|tiff?|exr|hdr|tga|dpx|avif|svg)$/i.test(req.path);
    return thumbnail(tools, req, image);
  });

  handle("apex-engine:thumbnail-strip", async (_e, key, p, height, hdr, maxFrames) => {
    requireFfmpeg();
    requireFfprobe();
    const file = absPath(p, "path");
    const probe = await probeFile(ffprobeStatus.path, file);
    return thumbnailStrip(tools, safeKey(str(key, "key")), file, numArg(height, "height", 8, 1080), hdr === true,
      Math.round(numArg(maxFrames, "maxFrames", 1, 5000)), probe.durationSec);
  });

  handle("apex-engine:conform-audio", async (_e, r) => {
    requireFfmpeg();
    const o = obj(r, "request");
    const req: ConformRequest = {
      key: safeKey(str(o.key, "key")),
      path: absPath(o.path, "path"),
      sampleRate: numArg(o.sampleRate, "sampleRate", 8000, 192_000),
      streamIndex: Math.round(numArg(o.streamIndex, "streamIndex", 0, 64)),
      trimStartSec: numArg(o.trimStartSec, "trimStartSec", 0, 86_400),
      durationSec: numArg(o.durationSec, "durationSec", 0, 1e7),
      label: typeof o.label === "string" ? o.label.slice(0, 200) : "audio",
    };
    await cacheReady;
    return conformAudio(tools, req);
  });

  handle("apex-engine:proxy", async (_e, r) => {
    requireFfmpeg();
    requireFfprobe();
    const o = obj(r, "request");
    const req: ProxyRequest = {
      key: safeKey(str(o.key, "key")),
      path: absPath(o.path, "path"),
      scale: scaleArg(o.scale),
      bitDepth: numArg(o.bitDepth, "bitDepth", 1, 32),
      hasAlpha: o.hasAlpha === true,
      hdr: o.hdr === true,
      width: numArg(o.width, "width", 1, 16_384),
      height: numArg(o.height, "height", 1, 16_384),
      codec: o.codec === "hevc" || o.codec === "av1" || o.codec === "vp9" ? o.codec : "h264",
      label: typeof o.label === "string" ? o.label.slice(0, 200) : "Proxy",
    };
    await cacheReady;
    const probe = await probeFile(ffprobeStatus.path, req.path);
    return makeProxy(tools, req, probe.durationSec);
  });

  handle("apex-engine:find-proxy", async (_e, key, scale) => {
    await cacheReady;
    return findProxy(cache, safeKey(str(key, "key")), scaleArg(scale));
  });

  handle("apex-engine:convert-image", async (_e, r) => {
    requireFfmpeg();
    const o = obj(r, "request");
    const req: ImageConvertRequest = { key: safeKey(str(o.key, "key")), path: absPath(o.path, "path") };
    await cacheReady;
    return convertImage(tools, req);
  });

  handle("apex-engine:stabilize", async (_e, r) => {
    requireFfmpeg();
    requireFfprobe();
    const o = obj(r, "request");
    const req: StabilizeRequest = {
      key: safeKey(str(o.key, "key")),
      path: absPath(o.path, "path"),
      shakiness: numArg(o.shakiness, "shakiness", 1, 10),
      accuracy: numArg(o.accuracy, "accuracy", 1, 15),
      label: typeof o.label === "string" ? o.label.slice(0, 200) : "clip",
    };
    await cacheReady;
    const probe = await probeFile(ffprobeStatus.path, req.path);
    return stabilize(tools, req, probe.durationSec);
  });

  handle("apex-engine:encoders", async (_e, refresh) => (await getDetection(refresh === true)).infos);

  handle("apex-engine:fonts", async () => listSystemFonts());

  handle("apex-engine:read-file", async (_e, p) => {
    const file = absPath(p, "path");
    const st = await fsp.stat(file);
    if (st.size > 1024 * 1024 * 1024) throw new Error("File too large to read in one piece");
    return new Uint8Array(await fsp.readFile(file));
  });

  handle("apex-engine:write-temp", async (_e, name, data) => {
    await cacheReady;
    const safe = str(name, "name").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
    const file = path.join(cache.dir("temp"), `${Date.now().toString(36)}_${safe}`);
    await fsp.writeFile(file, bytes(data, "data"));
    return file;
  });

  handle("apex-engine:append-temp", async (_e, p, data) => {
    const file = absPath(p, "path");
    if (!cache.isTempPath(file)) throw new ArgError("path must be an engine temp file");
    await fsp.appendFile(file, bytes(data, "data"));
    return (await fsp.stat(file)).size;
  });

  handle("apex-engine:delete-temp", async (_e, p) => {
    const file = absPath(p, "path");
    if (!cache.isTempPath(file)) throw new ArgError("path must be an engine temp file");
    await fsp.rm(file, { force: true });
  });

  handle("apex-engine:cancel-job", (_e, id) => { jobs.cancel(str(id, "jobId")); });

  handle("apex-engine:export-start", async (e, s) => {
    requireFfmpeg();
    const spec = obj(s, "spec") as unknown as ExportSessionSpec;
    const job = obj(spec.job, "spec.job");
    const outputPath = absPath(job.outputPath, "job.outputPath");
    numArg(spec.totalFrames, "totalFrames", 0, 1e9);
    if (spec.audioPcmPath !== undefined && !cache.isTempPath(absPath(spec.audioPcmPath, "audioPcmPath"))) {
      throw new ArgError("audioPcmPath must be an engine temp file");
    }
    if (spec.video) {
      const v = obj(spec.video, "spec.video");
      if (v.kind !== "mkv" && v.kind !== "raw") throw new ArgError("video.kind must be mkv or raw");
      if (v.kind === "raw") {
        numArg(v.width, "video.width", 2, 16_384);
        numArg(v.height, "video.height", 2, 16_384);
        if (!["nv12", "p010le", "yuv422p10le", "yuva444p10le", "rgba", "rgba64le"].includes(String(v.pixFmt))) throw new ArgError("video.pixFmt invalid");
      }
    }
    await fsp.mkdir(path.dirname(outputPath), { recursive: true });
    const wc = e.sender;
    const session = new ExportSession(ffmpegStatus.path, spec, (p) => {
      if (!wc.isDestroyed()) wc.send(EVENT_CHANNEL, { type: "export-progress", sessionId: session.id, encodedFrames: p.frame, outTimeSec: p.outTimeSec, speed: p.speed } satisfies MainEvent);
    }, spec.audioPcmPath ? [spec.audioPcmPath] : []);
    sessions.set(session.id, session);
    for (const n of session.notes) log("info", `export: ${n}`);
    return session.id;
  });

  ipcMain.on("apex-engine:export-data", (_e, id: unknown, data: unknown) => {
    if (typeof id !== "string") return;
    const s = sessions.get(id);
    if (!s) return;
    try { s.write(bytes(data, "data")); } catch { /* invalid payload: ignored */ }
  });

  handle("apex-engine:export-drain", async (_e, id) => {
    const s = sessions.get(str(id, "sessionId"));
    if (!s) throw new Error("Unknown export session");
    return s.drain();
  });

  handle("apex-engine:export-finish", async (_e, id) => {
    const sid = str(id, "sessionId");
    const s = sessions.get(sid);
    if (!s) throw new Error("Unknown export session");
    try {
      return await s.finish();
    } finally {
      sessions.delete(sid);
    }
  });

  handle("apex-engine:export-cancel", async (_e, id) => {
    const sid = str(id, "sessionId");
    const s = sessions.get(sid);
    sessions.delete(sid);
    await s?.cancel();
  });

  app.on("before-quit", () => {
    jobs.cancelAll();
    for (const s of sessions.values()) void s.cancel();
  });

  if (!ffmpegStatus.available) {
    console.warn(`[engine] FFmpeg not found in ${path.join(ctx.engineResourcesDir, "ffmpeg")} or PATH. Run: npm run fetch-resources -w @apex/engine`);
  } else {
    console.log(`[engine] ffmpeg: ${ffmpegStatus.path} (${ffmpegStatus.source})`);
  }
  if (ctx.isDev && !fs.existsSync(ctx.engineResourcesDir)) {
    console.warn(`[engine] resources dir missing: ${ctx.engineResourcesDir}`);
  }
}


const TEX_EXT = /\.(png|jpe?g|webp|bmp|gif)$/i;
const TEX_DIR = /^(textures?|tex|maps|materials?|images?|source|sourceimages)$/i;

/** Images in the model's folder, its texture-like subfolders, and texture folders next to it (e.g. ../textures). */
export async function findTextures(modelPath: string): Promise<string[]> {
  const dir = path.dirname(modelPath);
  const out: string[] = [];
  const list = async (d: string, depth: number): Promise<void> => {
    let ents: import("node:fs").Dirent[];
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= 500) return;
      const full = path.join(d, e.name);
      if (e.isFile() && TEX_EXT.test(e.name)) out.push(full);
      else if (e.isDirectory() && depth > 0 && TEX_DIR.test(e.name)) await list(full, depth - 1);
    }
  };
  await list(dir, 1);
  const parent = path.dirname(dir);
  if (parent !== dir) {
    let ents: import("node:fs").Dirent[] = [];
    try { ents = await fsp.readdir(parent, { withFileTypes: true }); } catch { /* unreadable */ }
    for (const e of ents) if (e.isDirectory() && TEX_DIR.test(e.name) && path.join(parent, e.name) !== dir) await list(path.join(parent, e.name), 1);
  }
  return [...new Set(out)];
}
