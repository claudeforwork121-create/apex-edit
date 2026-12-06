/** Minimal typed event emitter; listener errors never break the emitter. */
export class Emitter<E extends { [K in keyof E]: (...args: never[]) => void }> {
  private listeners = new Map<keyof E, Set<E[keyof E]>>();

  on<K extends keyof E>(event: K, cb: E[K]): () => void {
    let set = this.listeners.get(event);
    if (!set) { set = new Set(); this.listeners.set(event, set); }
    set.add(cb);
    return () => { set!.delete(cb); };
  }

  emit<K extends keyof E>(event: K, ...args: Parameters<E[K]>): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const cb of [...set]) {
      try {
        (cb as (...a: Parameters<E[K]>) => void)(...args);
      } catch (e) {
        // A UI listener bug must not stop playback.
        console.warn(`[engine] "${String(event)}" listener threw`, e);
      }
    }
  }

  has<K extends keyof E>(event: K): boolean {
    return (this.listeners.get(event)?.size ?? 0) > 0;
  }

  clear(): void { this.listeners.clear(); }
}
