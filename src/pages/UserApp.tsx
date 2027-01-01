import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ApiClientError, setDeskToken } from "@/lib/api";
import type { DeskBot, DeskSnapshot } from "@/lib/deskTypes";
import TickwirePanel from "@/sections/TickwirePanel";

const SNAPSHOT_KEY = "bzcoyn_desk_snapshot_v1";

function readCachedSnapshot(): DeskSnapshot | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as DeskSnapshot;
    if (s && s.bot && Array.isArray(s.positions)) return s;
  } catch { /* ignore */ }
  return null;
}

export default function UserApp() {
  const [snapshot, setSnapshot] = useState<DeskSnapshot | null>(() => readCachedSnapshot());
  const [fresh, setFresh] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const snapshotRef = useRef(snapshot);
  const loadRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ authenticated: boolean; token?: string }>("/api/desk/session", { timeoutMs: 6_000 })
      .then((r) => { if (!cancelled && r.token) setDeskToken(r.token); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let timer: number | undefined;

    const schedule = (delay?: number) => {
      window.clearTimeout(timer);
      const running = snapshotRef.current?.bot.running;
      timer = window.setTimeout(run, delay ?? (running ? 1_500 : 4_000));
    };

    const run = async () => {
      if (stopped || inFlight || document.hidden) return;
      inFlight = true;
      if (!stopped) setSyncing(true);
      try {
        const s = await apiFetch<DeskSnapshot>("/api/desk/state", { timeoutMs: 11_000 });
        if (!stopped) {
          setSnapshot(s);
          snapshotRef.current = s;
          setFresh(true);
          setDataError(null);
          try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(s)); } catch { /* quota */ }
        }
      } catch (e) {
        if (!stopped) setDataError(e instanceof ApiClientError ? e.message : e instanceof Error ? e.message : "Connection delayed");
      } finally {
        inFlight = false;
        if (!stopped) {
          setSyncing(false);
          schedule();
        }
      }
    };

    loadRef.current = () => new Promise<void>((resolve) => {
      const attempt = () => {
        if (stopped) { resolve(); return; }
        if (inFlight) { window.setTimeout(attempt, 120); return; }
        void run().finally(resolve);
      };
      attempt();
    });

    const onVis = () => { if (!document.hidden) void run(); };
    document.addEventListener("visibilitychange", onVis);
    void run();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
      loadRef.current = async () => {};
    };
  }, []);

  const handleBotChange = useCallback((bot: DeskBot) => {
    setSnapshot((prev) => {
      if (!prev) return prev;
      const next = { ...prev, bot };
      snapshotRef.current = next;
      return next;
    });
  }, []);

  const handleRefresh = useCallback(async () => {
    await loadRef.current();
  }, []);

  return (
    <TickwirePanel
      snapshot={snapshot}
      fresh={fresh}
      syncing={syncing}
      dataError={dataError}
      onRefresh={handleRefresh}
      onBotChange={handleBotChange}
      onLocked={() => undefined}
    />
  );
}
