import type { FeeModel } from "./types";

export const DEFAULT_FEES: FeeModel = {
  commissionPerSide: 0.5,
  makerFee: 0.0002,
  takerFee: 0.0004,
  regulatoryFee: 0.00002,
  spread: 0.0001,
  slippage: 0.00005,
};

/** Round-trip fee drag for one trade, including spread and slippage. */
export function tradeFees(notional: number, fees: FeeModel = DEFAULT_FEES): number {
  const commission = fees.commissionPerSide * 2;
  const exchange = notional * (fees.takerFee + fees.regulatoryFee) * 2;
  const friction = notional * (fees.spread + fees.slippage);
  return commission + exchange + friction;
}
