/** Locating and running the FFmpeg / ffprobe binaries (main process). */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { BinaryStatus } from "../bridge/channels";

const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);

/** Find a binary: packages/engine/resources/ffmpeg → env override → PATH. */
export function resolveBinary(name: "ffmpeg" | "ffprobe", resourcesDir: string): BinaryStatus {
  const local = [
    path.join(resourcesDir, "ffmpeg", exe(name)),
    path.join(resourcesDir, "ffmpeg", "bin", exe(name)),
  ];
  for (const p of local) if (isExecutable(p)) return { available: true, path: p, source: "resources" };
  const envKey = name === "ffmpeg" ? "APEX_FFMPEG" : "APEX_FFPROBE";
  const env = process.env[envKey];
  if (env && isExecutable(env)) return { available: true, path: env, source: "env" };
  const onPath = findOnPath(exe(name));
  if (onPath) return { available: true, path: onPath, source: "path" };
  return { available: false, path: exe(name), source: "missing" };
}

function isExecutable(p: string): boolean {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(file: string): string | null {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const p = path.join(d, file);
    if (isExecutable(p)) return p;
  }
  return null;
}

export interface RunOptions {
  /** Data written to stdin, then stdin is closed. */
  input?: Uint8Array;
  signal?: AbortSignal;
  onStderrLine?: (line: string) => void;
  onStdoutLine?: (line: string) => void;
  onStdoutData?: (chunk: Buffer) => void;
  /** Keep stdout in memory (default true unless onStdoutData/onStdoutLine is set). */
  collectStdout?: boolean;
  timeoutMs?: number;
  cwd?: string;
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: Buffer;
  stderr: string;
}

export class ProcessError extends Error {
  constructor(message: string, readonly result: RunResult) {
    super(message);
    this.name = "ProcessError";
  }
}

/** Last meaningful stderr lines, for error messages. */
export const stderrTail = (stderr: string, lines = 6): string =>
  stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-lines).join(" | ");

export function spawnProcess(cmd: string, args: string[], cwd?: string): ChildProcessWithoutNullStreams {
  return spawn(cmd, args, { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
}

/** Run a process to completion. Rejects only on spawn failure or abort; check code yourself. */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) { reject(abortError()); return; }
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawnProcess(cmd, args, opts.cwd);
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    const collect = opts.collectStdout ?? !(opts.onStdoutData || opts.onStdoutLine);
    const out: Buffer[] = [];
    let stderr = "";
    let errBuf = "";
    let outBuf = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const onAbort = () => { child.kill("SIGKILL"); };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.timeoutMs) timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (collect) out.push(chunk);
      opts.onStdoutData?.(chunk);
      if (opts.onStdoutLine) {
        outBuf += chunk.toString("utf8");
        let i: number;
        while ((i = outBuf.indexOf("\n")) >= 0) {
          const line = outBuf.slice(0, i).replace(/\r$/, "");
          outBuf = outBuf.slice(i + 1);
          opts.onStdoutLine(line);
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const s = chunk.toString("utf8");
      if (stderr.length < 256 * 1024) stderr += s;
      if (opts.onStderrLine) {
        errBuf += s;
        let i: number;
        while ((i = errBuf.search(/[\r\n]/)) >= 0) {
          const line = errBuf.slice(0, i);
          errBuf = errBuf.slice(i + 1);
          if (line) opts.onStderrLine(line);
        }
      }
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (opts.signal?.aborted) { reject(abortError()); return; }
      resolve({ code, signal, stdout: Buffer.concat(out), stderr });
    });
    child.stdin.on("error", () => { /* process may exit before reading all input */ });
    if (opts.input) child.stdin.end(Buffer.from(opts.input.buffer, opts.input.byteOffset, opts.input.byteLength));
    else child.stdin.end();
  });
}

export const abortError = (): Error => {
  const e = new Error("Cancelled");
  e.name = "AbortError";
  return e;
};

export const isAbortError = (e: unknown): boolean => e instanceof Error && e.name === "AbortError";

/** Parser for `-progress pipe:N` key=value blocks. */
export class ProgressParser {
  private block: Record<string, string> = {};
  constructor(private readonly onBlock: (p: { frame: number; outTimeSec: number; speed: number; done: boolean }) => void) {}

  line(line: string): void {
    const eq = line.indexOf("=");
    if (eq <= 0) return;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    this.block[k] = v;
    if (k === "progress") {
      const b = this.block;
      this.block = {};
      const us = Number(b.out_time_us ?? b.out_time_ms ?? NaN);
      const outTimeSec = Number.isFinite(us) ? Math.max(0, us / 1e6) : parseClock(b.out_time);
      const speed = Number((b.speed ?? "").replace("x", ""));
      this.onBlock({
        frame: Number(b.frame ?? 0) || 0,
        outTimeSec,
        speed: Number.isFinite(speed) ? speed : 0,
        done: v === "end",
      });
    }
  }
}

function parseClock(s: string | undefined): number {
  if (!s) return 0;
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(s.trim());
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** `ffmpeg -version` first line, or undefined. */
export async function binaryVersion(bin: string): Promise<string | undefined> {
  try {
    const r = await run(bin, ["-hide_banner", "-version"], { timeoutMs: 8000 });
    if (r.code !== 0) return undefined;
    return r.stdout.toString("utf8").split(/\r?\n/)[0]?.trim();
  } catch {
    return undefined;
  }
}
