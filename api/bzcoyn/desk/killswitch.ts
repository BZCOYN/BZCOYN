export interface KillState {
  running: boolean;
  killedAt: string | null;
  rearmRequired: boolean;
  reason: string | null;
  audit: string[];
}

export function createKillState(): KillState {
  return { running: false, killedAt: null, rearmRequired: false, reason: null, audit: ["created off"] };
}

export function arm(state: KillState): KillState {
  if (state.rearmRequired) return state;
  state.running = true;
  state.audit.push(`armed ${new Date().toISOString()}`);
  return state;
}

export function kill(state: KillState, reason = "manual kill"): KillState {
  state.running = false;
  state.killedAt = new Date().toISOString();
  state.rearmRequired = true;
  state.reason = reason;
  state.audit.push(`killed ${state.killedAt} ${reason}`);
  return state;
}

export function rearm(state: KillState, confirm: boolean): KillState {
  if (!confirm) return state;
  state.rearmRequired = false;
  state.reason = null;
  state.audit.push(`rearmed ${new Date().toISOString()}`);
  return state;
}

export function canEnter(state: KillState): boolean {
  return state.running && !state.rearmRequired;
}
