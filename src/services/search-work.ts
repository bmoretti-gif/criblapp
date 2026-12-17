/** A slot represents an entire Search job, including result readiness. */
export class JobQueue {
  private active = 0;
  private waiting: Array<{ grant: () => void; cancel: () => void }> = [];
  private readonly limit: number;
  constructor(limit: number) { this.limit = limit; }

  acquire(signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.waiting = this.waiting.filter(item => item !== entry);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const entry = { grant: () => {
        signal.removeEventListener('abort', abort);
        this.active++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.active--;
          this.waiting.shift()?.grant();
        });
      }, cancel: abort };
      if (signal.aborted) { abort(); return; }
      if (this.active < this.limit) entry.grant();
      else { this.waiting.push(entry); signal.addEventListener('abort', abort, { once: true }); }
    });
  }
}

interface SharedWork<T> {
  controller: AbortController;
  consumers: number;
  promise: Promise<T>;
}

/** One caller may leave without canceling another caller's shared job. */
export class SearchWorkCache {
  private cached = new Map<string, { value: unknown; expires: number }>();
  private pending = new Map<string, SharedWork<unknown>>();
  private generation = 0;

  invalidate(prefix?: string): void {
    if (prefix && !prefix.startsWith('search:') && !'search:'.startsWith(prefix)) return;
    this.generation++;
    this.cached.clear();
    // Current subscribers may finish, but new subscribers must get fresh work.
    this.pending.clear();
  }

  run<T>(key: string, ttlMs: number, caller: AbortSignal | undefined, producer: (signal: AbortSignal) => Promise<T>, shouldCache: (value: T) => boolean = () => true): Promise<T> {
    if (caller?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    const hit = ttlMs > 0 ? this.cached.get(key) : undefined;
    if (hit && hit.expires > Date.now()) return Promise.resolve(hit.value as T);
    if (ttlMs > 0) this.cached.delete(key);
    let work = (ttlMs > 0 ? this.pending.get(key) : undefined) as SharedWork<T> | undefined;
    if (!work) {
      const generation = this.generation;
      const controller = new AbortController();
      work = { controller, consumers: 0, promise: undefined! };
      const owned = work;
      work.promise = Promise.resolve().then(() => producer(controller.signal)).then(value => {
        if (ttlMs > 0 && !controller.signal.aborted && generation === this.generation && shouldCache(value)) {
          if (this.cached.size >= 100) this.cached.delete(this.cached.keys().next().value!);
          this.cached.set(key, { value, expires: Date.now() + ttlMs });
        }
        return value;
      }).finally(() => {
        if (this.pending.get(key) === owned) this.pending.delete(key);
      });
      if (ttlMs > 0) this.pending.set(key, work);
    }
    const shared = work;
    shared.consumers++;
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const detach = () => {
        if (done) return false;
        done = true;
        caller?.removeEventListener('abort', abort);
        shared.consumers--;
        return true;
      };
      const abort = () => {
        if (!detach()) return;
        if (!shared.consumers) {
          shared.controller.abort();
          if (this.pending.get(key) === shared) this.pending.delete(key);
        }
        reject(new DOMException('Aborted', 'AbortError'));
      };
      caller?.addEventListener('abort', abort, { once: true });
      shared.promise.then(value => { if (detach()) resolve(value); }, error => { if (detach()) reject(error); });
    });
  }
}

export const searchWorkCache = new SearchWorkCache();
export const searchJobQueue = new JobQueue(3);
