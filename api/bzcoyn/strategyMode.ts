import { getKv, setKv } from "./store";

export type CoynStrategyMode = "structure" | "five-tool";

let mode: CoynStrategyMode = process.env.COYN_STRATEGY === "five-tool" ? "five-tool" : "structure";

export function coynStrategyMode(): CoynStrategyMode {
  return mode;
}

export async function loadStrategyMode(): Promise<void> {
  const saved = await getKv<string>("coyn_strategy_mode").catch(() => null);
  if (saved === "five-tool" || saved === "structure") mode = saved;
}

export async function setStrategyMode(next: CoynStrategyMode): Promise<void> {
  mode = next;
  await setKv("coyn_strategy_mode", next);
}
