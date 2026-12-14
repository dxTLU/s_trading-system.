/** Time-limited cache that also shares one in-flight request between identical callers. */
export class TtlCache<T> {
  private readonly values = new Map<string, { at: number; value: T }>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;
  constructor(ttlMs: number, max = 500, now: () => number = Date.now) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
  }
  /** Cached value, if fresh. */
  peek(key: string): T | undefined {
    const hit = this.values.get(key);
    return hit && this.now() - hit.at < this.ttlMs ? hit.value : undefined;
  }
  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.peek(key);
    if (hit !== undefined) return Promise.resolve(hit);
    let p = this.inFlight.get(key);
    if (!p) {
      p = load().then((value) => {
        if (this.values.size >= this.max) this.values.delete(this.values.keys().next().value as string);
        this.values.set(key, { at: this.now(), value });
        return value;
      });
      this.inFlight.set(key, p);
      p.finally(() => this.inFlight.delete(key)).catch(() => {});
    }
    return p;
  }
}
