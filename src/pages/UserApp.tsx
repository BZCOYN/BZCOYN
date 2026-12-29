import { useCallback, useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import type { LiveStateDTO } from "@contracts/bzcoyn";
import { apiFetch } from "@/lib/api";
import CoinScene from "@/components/CoinScene";
import { BrandLogo, ModelLogos } from "@/components/BrandBits";
import ConnectScreen from "@/sections/ConnectScreen";
import StartingScreen from "@/sections/StartingScreen";
import LiveDashboard from "@/sections/LiveDashboard";

type View = "intro" | "connect" | "starting" | "live";
const ACCOUNT_KEY = "bzcoyn_account";

function savedAccount(): string | null {
  try { return localStorage.getItem(ACCOUNT_KEY); } catch { return null; }
}
function saveAccount(id: string | null) {
  try {
    if (id) localStorage.setItem(ACCOUNT_KEY, id);
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch { /* private mode */ }
}

export default function UserApp() {
  const [view, setView] = useState<View>("connect");
  const [accountId, setAccountId] = useState<string | null>(savedAccount);
  const [autoStart, setAutoStart] = useState(false);
  const [isDemo, setIsDemo] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [models, setModels] = useState<LiveStateDTO["models"]>({ primary: null, reviewer: null });
  const [restoring, setRestoring] = useState(true);

  useEffect(() => {
    apiFetch<LiveStateDTO>("/api/broker/session")
      .then((s) => {
        setModels(s.models);
        if (s.account && s.status !== "Disconnected") {
          setAccountId(s.account.id);
          saveAccount(s.account.id);
          setAutoStart(false);
          setIsDemo(false);
          setView("live");
        } else {
          saveAccount(null);
          setAccountId(null);
          setView("connect");
        }
      })
      .catch(() => {
        if (savedAccount()) setView("live");
      })
      .finally(() => setRestoring(false));
  }, []);

  const handleConnected = useCallback((id: string, auto: boolean) => {
    setAccountId(id);
    saveAccount(id);
    setAutoStart(auto);
    setNotice(undefined);
    setIsDemo(false);
    setView("starting");
  }, []);

  const handleStartingDone = useCallback((msg?: string) => {
    setNotice(msg);
    setView("live");
  }, []);

  const handleBackFromStarting = useCallback(() => {
    setView("connect");
  }, []);

  if (restoring) {
    return (
      <div className="flex min-h-100dvh items-center justify-center bg-black px-6 text-center">
        <div>
          <BrandLogo showTag />
          <p className="mt-4 text-sm text-[#9aa4b2]">Restoring your desk…</p>
        </div>
      </div>
    );
  }

  if (view === "starting" && accountId) {
    return <StartingScreen accountId={accountId} autoStart={autoStart} onDone={handleStartingDone} onBack={handleBackFromStarting} />;
  }

  if (view === "live") {
    return (
      <LiveDashboard
        isDemoView={isDemo}
        initialAccountId={accountId}
        initialNotice={notice}
        onExitDemo={() => { setIsDemo(false); setView("connect"); }}
        onBackToConnect={() => {
          setIsDemo(false);
          setAccountId(null);
          saveAccount(null);
          setView("connect");
          apiFetch<LiveStateDTO>("/api/broker/session").then((s) => setModels(s.models)).catch(() => undefined);
        }}
      />
    );
  }

  if (view === "intro") {
    return (
      <div className="shell-grid relative flex min-h-100dvh flex-col overflow-hidden px-4 py-6 sm:px-8">
        <header className="relative z-10 flex items-center justify-between">
          <BrandLogo showTag />
          <span className="font-mono-num text-[11px] text-[#8c96a5]">MT5 · Real broker execution</span>
        </header>
        <main className="relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col items-center justify-center text-center">
          <div className="h-64 w-full max-w-sm sm:h-80 lg:h-96 lg:max-w-lg">
            <CoinScene className="h-full w-full" />
          </div>
          <p className="label-tech mt-2 text-[#4b98ff]">Busy Coin · Scalping robot</p>
          <h1 className="font-display mt-3 text-5xl font-bold tracking-tight sm:text-7xl">
            BZCOYN <span className="text-[#1E7BFF]">AI</span>
          </h1>
          <p className="mt-4 max-w-md text-sm text-[#9aa4b2] sm:text-base">
            Your MT5 broker. Real positions and balance. AI direction with a hard code risk gate.
          </p>
          <div className="mt-8 flex w-full max-w-sm flex-col items-center gap-3">
            <button type="button" onClick={() => setView("connect")} className="btn-primary flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl px-6 text-base">
              Connect broker <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button" onClick={() => { setIsDemo(true); setView("live"); }}
              className="min-h-11 text-xs font-medium text-[#8c96a5] underline decoration-white/20 underline-offset-4 hover:text-white"
            >
              Skip to look around (demo view · no orders)
            </button>
          </div>
          <div className="mt-8"><ModelLogos models={models} /></div>
        </main>
        <footer className="relative z-10 text-center text-[11px] text-[#667080]">
          Trading involves risk. Status comes only from your broker.
        </footer>
      </div>
    );
  }

  return (
    <div className="shell-grid relative min-h-100dvh">
      <ConnectScreen
        models={models}
        onConnected={handleConnected}
        onSkipDemo={() => { setIsDemo(true); setView("live"); }}
        onBack={() => setView("intro")}
      />
    </div>
  );
}
