import fs from "node:fs";
import path from "node:path";

/** Tiny JSON settings store with debounced atomic writes. */
export class Settings {
  private data: Record<string, unknown> = {};
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly file: string) {
    try {
      this.data = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      this.data = {};
    }
  }

  get<T>(key: string, fallback: T): T {
    return key in this.data ? (this.data[key] as T) : fallback;
  }

  set(key: string, value: unknown): void {
    this.data[key] = value;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  flush(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error("[settings] write failed", err);
    }
  }
}
