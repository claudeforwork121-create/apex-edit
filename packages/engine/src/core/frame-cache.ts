/** LRU cache with a byte budget and pinning (decoded frames, GPU textures, thumbnails). */
export class LruCache<K, V> {
  private map = new Map<K, { value: V; bytes: number; pins: number }>();
  private used = 0;

  constructor(private budgetBytes: number, private readonly dispose: (value: V, key: K) => void = () => undefined) {}

  get usedBytes(): number { return this.used; }
  get size(): number { return this.map.size; }
  get budget(): number { return this.budgetBytes; }

  setBudget(bytes: number): void {
    this.budgetBytes = Math.max(0, bytes);
    this.evict();
  }

  has(key: K): boolean { return this.map.has(key); }

  /** Returns the value and marks it most recently used. */
  get(key: K): V | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }

  /** Read without touching recency. */
  peek(key: K): V | undefined { return this.map.get(key)?.value; }

  set(key: K, value: V, bytes: number): void {
    const old = this.map.get(key);
    if (old) {
      this.used -= old.bytes;
      this.map.delete(key);
      if (old.value !== value) this.dispose(old.value, key);
    }
    this.map.set(key, { value, bytes, pins: old?.pins ?? 0 });
    this.used += bytes;
    this.evict();
  }

  pin(key: K): void { const e = this.map.get(key); if (e) e.pins++; }
  unpin(key: K): void { const e = this.map.get(key); if (e && e.pins > 0) e.pins--; this.evict(); }

  delete(key: K): boolean {
    const e = this.map.get(key);
    if (!e) return false;
    this.map.delete(key);
    this.used -= e.bytes;
    this.dispose(e.value, key);
    return true;
  }

  deleteWhere(pred: (key: K, value: V) => boolean): number {
    let n = 0;
    for (const [k, e] of [...this.map]) if (pred(k, e.value)) { this.delete(k); n++; }
    return n;
  }

  clear(): void {
    for (const [k, e] of this.map) this.dispose(e.value, k);
    this.map.clear();
    this.used = 0;
  }

  keys(): K[] { return [...this.map.keys()]; }

  private evict(): void {
    if (this.used <= this.budgetBytes) return;
    for (const [k, e] of this.map) {
      if (this.used <= this.budgetBytes) break;
      if (e.pins > 0) continue;
      this.map.delete(k);
      this.used -= e.bytes;
      this.dispose(e.value, k);
    }
  }
}
