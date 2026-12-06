/** Loads and caches .cube LUTs and curve LUTs for both compositor backends. */
import { curvesLut, packCube, packPoints, parseCube, type AuxNeed } from "../effects/video-effects";

export interface LutData { key: string; width: number; height: number; data: Uint8Array; size: number }

export class LutStore {
  private cubes = new Map<string, LutData | "loading" | { error: string }>();
  private inflight = new Set<Promise<void>>();
  private curves = new Map<string, LutData>();
  onLoaded: (() => void) | null = null;
  onError: ((path: string, message: string) => void) | null = null;

  constructor(private readonly readText: (path: string) => Promise<string>) {}

  /** Edge size of a loaded 3D LUT; starts loading and returns 0 until ready. */
  cubeSize(path: string): number {
    const e = this.cubes.get(path);
    if (e === undefined) { this.load(path); return 0; }
    return typeof e === "object" && "size" in e ? e.size : 0;
  }

  get(need: AuxNeed): LutData | null {
    if (need.kind === "points") {
      const key = `points|${need.points}`;
      let c = this.curves.get(key);
      if (!c) {
        const flat = need.points ? need.points.split(",").map(Number) : [];
        const pk = packPoints(flat);
        c = { key, width: pk.width, height: 1, data: pk.data, size: pk.width };
        if (this.curves.size > 64) this.curves.delete(this.curves.keys().next().value as string);
        this.curves.set(key, c);
      }
      return c;
    }
    if (need.kind === "cube") {
      const e = this.cubes.get(need.path);
      return e && typeof e === "object" && "data" in e ? e : null;
    }
    const key = `curves|${need.master}|${need.red}|${need.green}|${need.blue}`;
    let c = this.curves.get(key);
    if (!c) {
      c = { key, width: 256, height: 1, data: curvesLut(need), size: 256 };
      if (this.curves.size > 64) this.curves.delete(this.curves.keys().next().value as string);
      this.curves.set(key, c);
    }
    return c;
  }

  /** LUT files are still loading. */
  get busy(): boolean { return this.inflight.size > 0; }

  /** Resolves when every load started so far has finished. */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  private load(path: string): void {
    this.cubes.set(path, "loading");
    const p: Promise<void> = this.readText(path).then((text) => {
      const lut = parseCube(text);
      const packed = packCube(lut);
      this.cubes.set(path, { key: `cube|${path}`, width: packed.width, height: packed.height, data: packed.data, size: lut.size });
      this.onLoaded?.();
    }).catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      this.cubes.set(path, { error: message });
      this.onError?.(path, message);
    }).finally(() => { this.inflight.delete(p); });
    this.inflight.add(p);
  }
}
