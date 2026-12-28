import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import type { ConnectionStatus, ModelBadgePair } from "@contracts/bzcoyn";
export function BrandLogo({ size = "md", showTag = false }: { size?: "sm" | "md" | "lg"; showTag?: boolean }) {
  const px = size === "lg" ? "h-11 w-11" : size === "sm" ? "h-7 w-7" : "h-9 w-9";
  return <div className="flex items-center gap-3"><img src="/brand/bzcoyn-logo-transparent.svg" alt="BZCOYN logo" className={`${px} rounded-full object-contain`} /><div className="leading-none"><div className={`font-display font-bold tracking-[0.14em] ${size === "lg" ? "text-xl" : size === "sm" ? "text-sm" : "text-base"}`}>BZCOYN</div>{showTag && <div className="mt-1 text-[10px] tracking-[0.2em] uppercase text-[#9aa4b2]">Busy Coin · MT5</div>}</div></div>;
}
export function ProviderLogo({ provider, className = "h-5 w-5" }: { provider: string; className?: string }) {
  if (provider === "openrouter") return <span aria-label="OpenRouter" className={`inline-flex items-center justify-center rounded-md bg-white font-black text-black ${className}`} style={{ fontSize: 9 }}>OR</span>;
  if (provider === "gemini") return <img src="/brand/gemini-sparkle.svg" alt="Google Gemini" className={`${className} object-contain`} />;
  return <img src="/brand/openai-blossom-white.svg" alt="OpenAI" className={`${className} object-contain`} />;
}
function shortModelLabel(id: string) { if (id.includes("nemotron-3-ultra")) return "Nemotron 3 Ultra"; if (id.includes("qwen3.8-27b")) return "Qwen3.8 27B"; if (id.includes("gemini-3.8-flash")) return "Gemini 3.8 Flash"; return id.replace(/^[^/]+\//, "").replace(/:free$/, "").replace(/-([0-9])/g, " $1").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).replace("Gpt", "GPT").replace("Glm", "GLM"); }
export function ModelLogos({ models }: { models: ModelBadgePair }) {
  const items = [models.primary, models.reviewer].filter(Boolean);
  if (!items.length) return <span className="text-xs text-[#9aa4b2] font-mono-num">AI models not configured</span>;
  return <div className="flex flex-wrap items-center gap-2">{items.map((m, idx) => <div key={`${m!.modelId}-${idx}`} className="flex items-center gap-2 rounded-full border border-white/12 bg-black/70 px-3 py-1.5" title={`${m!.modelId} · optional background analyst`}><ProviderLogo provider={m!.provider} className="h-4 w-4" /><span className="whitespace-nowrap text-[11px] font-semibold text-white/90">{shortModelLabel(m!.modelId)}</span>{m!.modelId.endsWith(":free") && <span className="text-[9px] font-bold text-emerald-300">FREE</span>}<span className="text-[9px] uppercase tracking-wider text-[#7f8a99]">{m === models.primary ? "AI" : "2nd"}</span></div>)}</div>;
}
export function StatusBadge({ status }: { status: ConnectionStatus }) {
  const styles: Record<ConnectionStatus, string> = { Connected: "border-[#1E7BFF]/55 text-white bg-[#1E7BFF]/15", Connecting: "border-[#1E7BFF]/35 text-[#9ec8ff] bg-[#1E7BFF]/8", Disconnected: "border-white/15 text-white/75 bg-white/[0.03]", Error: "border-[#ff4d5e]/45 text-[#ff8b96] bg-[#ff4d5e]/10" }, dot: Record<ConnectionStatus, string> = { Connected: "bg-[#1E7BFF] dot-live", Connecting: "bg-[#1E7BFF] dot-live", Disconnected: "bg-white/45", Error: "bg-[#ff4d5e]" };
  return <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${styles[status]}`}><span className={`h-1.5 w-1.5 rounded-full ${dot[status]}`} />{status}</span>;
}
export function Modal({ open, onClose, title, children, busy = false }: { open: boolean; onClose: () => void; title: string; children: ReactNode; busy?: boolean }) {
  useEffect(() => { if (!open) return; const f = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); }; window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f); }, [open, busy, onClose]);
  if (!open) return null;
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}><div role="dialog" aria-modal="true" aria-label={title} className="panel panel-blue relative max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-2xl p-6"><div className="mb-4 flex items-start justify-between gap-4"><h3 className="font-display text-lg font-semibold">{title}</h3><button type="button" aria-label="Close dialog" onClick={onClose} disabled={busy} className="btn-ghost rounded-lg p-2"><X className="h-4 w-4" /></button></div>{children}</div></div>;
}
