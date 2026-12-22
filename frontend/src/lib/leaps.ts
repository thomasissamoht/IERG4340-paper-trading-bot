import type { OptionContract } from './api';

export type LongOptionPosition = {
  id: string;
  symbol: string;
  expiry: string;
  type: 'call' | 'put';
  strike: number;
  quantity: number;
  premium: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isPosition(value: unknown): value is LongOptionPosition {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string' && value.id.length > 0
    && typeof value.symbol === 'string' && /^[A-Z0-9.-]{1,15}$/.test(value.symbol)
    && typeof value.expiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.expiry)
    && (value.type === 'call' || value.type === 'put')
    && typeof value.strike === 'number' && Number.isFinite(value.strike) && value.strike > 0 && value.strike <= 1_000_000
    && typeof value.quantity === 'number' && Number.isSafeInteger(value.quantity) && value.quantity > 0 && value.quantity <= 100_000
    && typeof value.premium === 'number' && Number.isFinite(value.premium) && value.premium > 0 && value.premium <= 1_000_000
    && Number.isFinite(value.premium * value.quantity * 100);
}

export function findContract(contracts: OptionContract[], strike: number): OptionContract | null {
  const matches = contracts.filter((contract) => Math.abs(contract.strike - strike) < 0.000001);
  return matches.length === 1 ? matches[0] : null;
}

export function validBid(contract: OptionContract | null): number | null {
  if (!contract || contract.bid == null || contract.ask == null
    || !Number.isFinite(contract.bid) || !Number.isFinite(contract.ask)
    || contract.bid <= 0 || contract.ask < contract.bid) return null;
  return contract.bid;
}

export function calculatePosition(position: LongOptionPosition, stockPrice: number) {
  const cost = position.premium * position.quantity * 100;
  const intrinsic = position.type === 'call'
    ? Math.max(stockPrice - position.strike, 0)
    : Math.max(position.strike - stockPrice, 0);
  return {
    cost,
    breakeven: position.type === 'call'
      ? position.strike + position.premium
      : position.strike - position.premium,
    expiryPnl: intrinsic * position.quantity * 100 - cost,
  };
}

export function bidValuation(position: LongOptionPosition, bid: number) {
  const value = bid * position.quantity * 100;
  const cost = position.premium * position.quantity * 100;
  return { value, pnl: value - cost, pnlPercent: (value - cost) / cost * 100 };
}
