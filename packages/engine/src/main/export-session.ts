/** Export sessions: one FFmpeg process per export, fed over stdin from the renderer. */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ExportFinishResult, ExportSessionSpec } from "../bridge/channels";
import { buildExportArgs } from "../export/ffmpeg-args";
import { ProgressParser, spawnProcess, stderrTail } from "./ffmpeg";

let counter = 0;

export class ExportSession {
  readonly id = `exp_${Date.now().toString(36)}_${(counter++).toString(36)}`;
  private child: ChildProcessWithoutNullStreams;
  private stderr = "";
  private exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private cancelled = false;
  private writeError: Error | null = null;
  private drainWaiters: (() => void)[] = [];
  readonly outputPath: string;
  readonly notes: string[];
  private bytesIn = 0;

  constructor(
    ffmpeg: string,
    private readonly spec: ExportSessionSpec,
    onProgress: (p: { frame: number; outTimeSec: number; speed: number }) => void,
    private readonly cleanupPaths: string[],
  ) {
    const built = buildExportArgs(spec);
    this.outputPath = built.outputPath;
    this.notes = built.notes;
    this.child = spawnProcess(ffmpeg, built.args, path.dirname(spec.job.outputPath));
    const parser = new ProgressParser(onProgress);
    let outBuf = "";
    this.child.stdout.on("data", (c: Buffer) => {
      outBuf += c.toString("utf8");
      let i: number;
      while ((i = outBuf.indexOf("\n")) >= 0) { parser.line(outBuf.slice(0, i).replace(/\r$/, "")); outBuf = outBuf.slice(i + 1); }
    });
    this.child.stderr.on("data", (c: Buffer) => { if (this.stderr.length < 64 * 1024) this.stderr += c.toString("utf8"); });
    this.child.stdin.on("error", (e) => { this.writeError = e; this.flushWaiters(); });
    this.child.stdin.on("drain", () => this.flushWaiters());
    this.exited = new Promise((resolve) => {
      this.child.on("close", (code, signal) => { this.flushWaiters(); resolve({ code, signal }); });
      this.child.on("error", (err) => { this.writeError = err; this.flushWaiters(); resolve({ code: -1, signal: null }); });
    });
  }

  write(data: Uint8Array): void {
    if (this.cancelled || this.writeError) return;
    this.bytesIn += data.byteLength;
    this.child.stdin.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  }

  /** Resolves when the stdin buffer is empty (renderer back-pressure). */
  async drain(): Promise<number> {
    this.throwIfBroken();
    if (this.child.stdin.writableLength === 0) return this.bytesIn;
    await new Promise<void>((r) => this.drainWaiters.push(r));
    this.throwIfBroken();
    return this.bytesIn;
  }

  private throwIfBroken(): void {
    const err = this.writeError as Error | null;
    if (err) throw new Error(`FFmpeg stopped accepting data: ${stderrTail(this.stderr) || err.message}`);
  }

  async finish(): Promise<ExportFinishResult> {
    this.child.stdin.end();
    const { code } = await this.exited;
    await this.cleanup();
    if (this.cancelled) throw new Error("Export cancelled");
    if (code !== 0) throw new Error(`FFmpeg export failed (exit ${code}): ${stderrTail(this.stderr)}`);
    let sizeBytes = 0;
    try { sizeBytes = (await fsp.stat(this.spec.video?.kind === "raw" && this.outputPath.includes("%") ? path.dirname(this.outputPath) : this.outputPath)).size; } catch { /* sequences */ }
    const fps = this.spec.job.video?.fps;
    const durationSec = fps ? (this.spec.totalFrames * fps.den) / fps.num : (this.spec.job.range.end - this.spec.job.range.start) / 705_600_000;
    return { outputPath: this.outputPath, sizeBytes, durationSec };
  }

  async cancel(): Promise<void> {
    if (this.cancelled) return;
    this.cancelled = true;
    this.child.stdin.destroy();
    this.child.kill("SIGKILL");
    await this.exited;
    await this.cleanup();
    if (!this.outputPath.includes("%")) await fsp.rm(this.outputPath, { force: true }).catch(() => undefined);
  }

  private flushWaiters(): void {
    const w = this.drainWaiters;
    this.drainWaiters = [];
    for (const f of w) f();
  }

  private async cleanup(): Promise<void> {
    for (const p of this.cleanupPaths) await fsp.rm(p, { force: true }).catch(() => undefined);
  }
}
