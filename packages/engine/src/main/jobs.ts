/** Background job bookkeeping in main; status changes are pushed to renderers. */
import type { JobStatus } from "@apex/contract";

type Emit = (job: JobStatus) => void;

let seq = 0;
const newJobId = () => `job_${Date.now().toString(36)}_${(seq++).toString(36)}`;

export class Job {
  readonly controller = new AbortController();
  private lastEmit = 0;
  private status: JobStatus;

  constructor(kind: JobStatus["kind"], label: string, private readonly emit: Emit, private readonly onEnd: (id: string) => void) {
    this.status = { id: newJobId(), kind, label, progress: 0, state: "queued" };
    this.emit({ ...this.status });
  }

  get id(): string { return this.status.id; }
  get signal(): AbortSignal { return this.controller.signal; }

  start(): void {
    this.status.state = "running";
    this.emit({ ...this.status });
  }

  /** Throttled to ~10 Hz except for the final 100%. */
  progress(p: number): void {
    const clamped = Math.max(0, Math.min(1, p));
    this.status.progress = clamped;
    const now = Date.now();
    if (now - this.lastEmit < 100 && clamped < 1) return;
    this.lastEmit = now;
    this.emit({ ...this.status });
  }

  done(): void { this.finish("done"); }

  fail(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (this.signal.aborted) this.finish("cancelled");
    else this.finish("failed", message);
  }

  cancel(): void { this.controller.abort(); }

  private finish(state: JobStatus["state"], error?: string): void {
    if (this.status.state === "done" || this.status.state === "failed" || this.status.state === "cancelled") return;
    this.status.state = state;
    if (state === "done") this.status.progress = 1;
    if (error) this.status.error = error;
    this.emit({ ...this.status });
    this.onEnd(this.status.id);
  }
}

export class JobRegistry {
  private jobs = new Map<string, Job>();
  constructor(private readonly emit: Emit) {}

  create(kind: JobStatus["kind"], label: string): Job {
    const job = new Job(kind, label, this.emit, (id) => this.jobs.delete(id));
    this.jobs.set(job.id, job);
    return job;
  }

  cancel(id: string): void { this.jobs.get(id)?.cancel(); }
  cancelAll(): void { for (const j of this.jobs.values()) j.cancel(); }

  /** Run fn as a job; resolves with fn's result, marks done/failed. */
  async run<T>(kind: JobStatus["kind"], label: string, fn: (job: Job) => Promise<T>): Promise<T> {
    const job = this.create(kind, label);
    job.start();
    try {
      const r = await fn(job);
      job.done();
      return r;
    } catch (e) {
      job.fail(e);
      throw e;
    }
  }
}

/** Simple FIFO concurrency limiter for ffmpeg processes. */
export class Limiter {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}
