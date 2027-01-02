const SNAPSHOT_KEY = "bzcoyn_desk_snapshot_v1";

/** Drop the cache-bust query left by a hard refresh so the address bar stays clean. */
export function stripRefreshParam(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("r")) return;
  url.searchParams.delete("r");
  const next = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState({}, "", next || "/");
}

/** Clear cached desk data and reload the full screen, including the service worker shell. */
export async function hardRefreshDesk(): Promise<void> {
  try { localStorage.removeItem(SNAPSHOT_KEY); } catch { /* ignore */ }
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.update().catch(() => undefined)));
    }
  } catch { /* reload anyway */ }
  const url = new URL(window.location.href);
  url.searchParams.set("r", String(Date.now()));
  window.location.replace(url.toString());
}
