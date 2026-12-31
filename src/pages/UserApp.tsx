import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ApiClientError, getDeskToken, setDeskToken } from "@/lib/api";
import type { DeskBot, DeskSnapshot } from "@/lib/deskTypes";
import ConnectScreen from "@/sections/ConnectScreen";
import TickwirePanel from "@/sections/TickwirePanel";

const SNAPSHOT_KEY = "bzcoyn_desk_snapshot_v1";
const SCROLL_KEY = "bzcoyn_desk_scroll_y";

function readCachedSnapshot(): DeskSnapshot | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as DeskSnapshot;
    if (s && s.bot && Array.isArray(s.market) && Array.isArray(s.positions)) return s;
  } catch { /* ignore */ }
  return null;
}

export default function UserApp() {
  // Optimistic desk mount when a desk token already exists: leaving the app and coming back
  // shows the exact desk immediately instead of flashing a login/connect screen.
  const [unlocked, setUnlocked] = useState<boolean>(() => Boolean(getDeskToken()));
  const [snapshot, setSnapshot] = useState<DeskSnapshot | null>(() => (getDeskToken() ? readCachedSnapshot() : null));
  const [fresh, setFresh] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);

  const unlockedRef = useRef(unlocked);
  const snapshotRef = useRef(snapshot);
  const loadRef = useRef<() => Promise<void>>(async () => {});

  const lockDevice = useCallback(() => {
    setDeskToken(null);
    try {
      localStorage.removeItem(SNAPSHOT_KEY);
      localStorage.removeItem(SCROLL_KEY);
    } catch { /* ignore */ }
    setSnapshot(null);
    setFresh(false);
    unlockedRef.current = false;
    setUnlocked(false);
  }, []);

  // Restore scroll position once per desk mount (where you left off).
  useEffect(() => {
    if (!unlocked) return;
    let saved = 0;
    try { saved = Number(localStorage.getItem(SCROLL_KEY)) || 0; } catch { saved = 0; }
    if (saved > 0) {
      const t1 = window.setTimeout(() => window.scrollTo(0, saved), 60);
      const t2 = window.setTimeout(() => window.scrollTo(0, saved), 350);
      return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
    }
  }, [unlocked]);

  useEffect(() => {
    if (!unlocked) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        try { localStorage.setItem(SCROLL_KEY, String(Math.round(window.scrollY))); } catch { /* ignore */ }
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [unlocked]);

  // Bootstrap session from cookie or stored localStorage token (cookie <-> localStorage recovery).
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ authenticated: boolean; token?: string }>("/api/desk/session", { timeoutMs: 6_000 })
      .then((r) => {
        if (cancelled) return;
        if (r.authenticated && r.token) {
          setDeskToken(r.token);
          unlockedRef.current = true;
          setUnlocked(true);
        } else if (r.authenticated === false) {
          // Server explicitly rejected the session (not a timeout): lock cleanly.
          lockDevice();
        }
      })
      .catch(() => {
        // Offline or slow server: keep desk open when we hold a token; never bounce to login.
        if (!cancelled && getDeskToken() && !unlockedRef.current) {
          unlockedRef.current = true;
          setUnlocked(true);
        }
      })
      .finally(() => { if (!cancelled) setCheckingSession(false); });
    return () => { cancelled = true; };
  }, [lockDevice]);

  // Single-flight, visibility-aware polling. Never overlaps, never resets the desk on error.
  useEffect(() => {
    if (!unlocked) return;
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
        if (!stopped) {
          if (e instanceof ApiClientError && e.status === 401) { lockDevice(); return; }
          setDataError(e instanceof Error ? e.message : "Connection delayed");
        }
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
  }, [unlocked, lockDevice]);

  const handleUnlocked = useCallback(() => {
    setFresh(false);
    setDataError(null);
    unlockedRef.current = true;
    setUnlocked(true);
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

  if (!unlocked) return <ConnectScreen onUnlocked={handleUnlocked} checkingSession={checkingSession} />;

  return (
    <TickwirePanel
      snapshot={snapshot}
      fresh={fresh}
      syncing={syncing}
      dataError={dataError}
      onRefresh={handleRefresh}
      onBotChange={handleBotChange}
      onLocked={lockDevice}
    />
  );
}
