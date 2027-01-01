export class LRU<T> {
  readonly items = new Map<string, T>();
  constructor(readonly capacity: number) {}
  get(key: string): T | undefined {
    // Return an entry and move it to the most-recently-used position.
    const v = this.items.get(key);
    if (v !== undefined) {
      this.items.delete(key);
      this.items.set(key, v);
    }
    return v;
  }
  put(key: string, v: T): boolean {
    // Insert an entry and report whether capacity evicted an older entry.
    this.items.delete(key);
    this.items.set(key, v);
    if (this.items.size > this.capacity) {
      this.items.delete(this.items.keys().next().value!);
      return true;
    }
    return false;
  }
  remove(key: string): void {
    // Remove one entry from the bounded map.
    this.items.delete(key);
  }
}
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(fn: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((r) => (release = r));
    await previous;
    try {
      signal?.throwIfAborted();
      return await fn();
    } finally {
      release();
    }
  }
}
export class Singleflight<T> {
  private active = new Map<string, Promise<T>>();
  do(key: string, fn: () => Promise<T>): Promise<T> {
    // Share one in-flight operation among callers for the same key.
    const existing = this.active.get(key);
    if (existing) return existing;
    const pending = Promise.resolve().then(fn);
    this.active.set(key, pending);
    void pending
      .finally(() => {
        if (this.active.get(key) === pending) this.active.delete(key);
      })
      .catch(() => {});
    return pending;
  }
}
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  // Wait for a duration unless the operation is cancelled.
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const done = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
export const deadline = (ms: number, parent?: AbortSignal) =>
  parent
    ? AbortSignal.any([parent, AbortSignal.timeout(ms)])
    : AbortSignal.timeout(ms);
