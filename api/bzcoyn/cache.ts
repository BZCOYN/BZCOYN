/**
 * Small in-process single-flight TTL cache.
 * - Coalesces concurrent callers onto one upstream request (no overlapping broker polls).
 * - Optional stale-while-revalidate (SWR): serves last good value immediately while refreshing in background.
 * - Optional stale-if-error window: a slow upstream never blanks the desk when recent real data exists.
 */
type Entry = { value: unknown; at: number };
type Options<T> = {
  timeoutMs?: number;
  staleForMs?: number;
  swr?: boolean;
  cacheIf?: (value: T) => boolean;
};

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Upstream request timed out")), ms);
    work.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

export async function cachedLoad<T>(key: string, ttlMs: number, load: () => Promise<T>, opts: Options<T> = {}): Promise<T> {
  const now = Date.now();
  const hit = entries.get(key) as { value: T; at: number } | undefined;
  if (hit && now - hit.at < ttlMs) return hit.value;

  const run = (): Promise<T> => {
    const existing = inflight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const p = withTimeout(load(), opts.timeoutMs ?? 12_000)
      .then((v) => {
        if (!opts.cacheIf || opts.cacheIf(v)) entries.set(key, { value: v, at: Date.now() });
        return v;
      })
      .finally(() => { inflight.delete(key); });
    inflight.set(key, p);
    return p;
  };

  if (hit && opts.swr) {
    void run().catch(() => undefined);
    return hit.value;
  }
  try {
    return await run();
  } catch (e) {
    if (hit && Date.now() - hit.at < (opts.staleForMs ?? 60_000)) return hit.value;
    throw e;
  }
}

export function invalidateCache(prefix: string): void {
  for (const k of entries.keys()) if (k.startsWith(prefix)) entries.delete(k);
}

export function peekCache<T>(key: string): { value: T; at: number } | undefined {
  return entries.get(key) as { value: T; at: number } | undefined;
}
