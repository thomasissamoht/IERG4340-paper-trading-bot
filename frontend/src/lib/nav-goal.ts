import type { LongOptionPosition } from './leaps';

export type DailyClose = { date: string; close: number };
export type GoalQuote = { position: LongOptionPosition; spot: number; bid: number };
export type GoalHolding = GoalQuote & { expiryDay: number; bidVol: number };
export type GoalProbability = { year: number; zero: number; historical: number };

const DAY_MS = 86400000;
const PATHS = 1000;

export function dateDay(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid calendar date.');
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw new Error('Invalid calendar date.');
  }
  return parsed / DAY_MS;
}

function normalCdf(x: number): number {
  const a = Math.abs(x);
  const t = 1 / (1 + 0.2316419 * a);
  const density = Math.exp(-a * a / 2) / Math.sqrt(2 * Math.PI);
  const tail = density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
}

export function optionValue(type: 'call' | 'put', spot: number, strike: number, years: number, vol: number): number {
  if (years <= 0) return type === 'call' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
  if (spot <= 0) return type === 'call' ? 0 : strike;
  const root = vol * Math.sqrt(years);
  const d1 = Math.log(spot / strike) / root + root / 2;
  const d2 = d1 - root;
  return type === 'call' ? Math.max(0, spot * normalCdf(d1) - strike * normalCdf(d2))
    : Math.max(0, strike * normalCdf(-d2) - spot * normalCdf(-d1));
}

export function prepareHoldings(quotes: GoalQuote[], today: string): GoalHolding[] {
  if (!quotes.length) throw new Error('Add at least one LEAPS position.');
  const todayDay = dateDay(today);
  return quotes.map((quote) => {
    const { position, spot, bid } = quote;
    if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(bid) || bid <= 0) {
      throw new Error(`Missing valid spot or bid for ${position.symbol}.`);
    }
    const expiryDay = dateDay(position.expiry);
    const expiryWeekday = new Date(expiryDay * DAY_MS).getUTCDay();
    if (expiryDay <= todayDay || expiryWeekday === 0 || expiryWeekday === 6) {
      throw new Error(`Expired, same-day or weekend expiry is unsupported for ${position.symbol}.`);
    }
    const years = (expiryDay - todayDay) / 365;
    const lowPrice = optionValue(position.type, spot, position.strike, years, 0.00001);
    const highPrice = optionValue(position.type, spot, position.strike, years, 5);
    if (bid <= lowPrice + 0.000001 || bid >= highPrice - 0.000001) {
      throw new Error(`${position.symbol} bid cannot be calibrated to the simplified option model.`);
    }
    let low = 0.00001;
    let high = 5;
    for (let i = 0; i < 60; i++) {
      const mid = (low + high) / 2;
      if (optionValue(position.type, spot, position.strike, years, mid) < bid) low = mid;
      else high = mid;
    }
    return { ...quote, expiryDay, bidVol: (low + high) / 2 };
  });
}

export function alignedReturns(symbols: string[], series: Record<string, DailyClose[]>): number[][] {
  const histories = symbols.map((symbol) => {
    const map = new Map<number, number>();
    for (const point of series[symbol] ?? []) {
      const day = dateDay(point.date.slice(0, 10));
      if (!Number.isFinite(point.close) || point.close <= 0 || map.has(day)) {
        throw new Error(`Invalid or non-daily price history for ${symbol}.`);
      }
      map.set(day, point.close);
    }
    return map;
  });
  if (!histories.length) throw new Error('No price histories available.');
  const days = [...histories[0].keys()].filter((day) => histories.every((history) => history.has(day))).sort((a, b) => a - b);
  const returns: number[][] = [];
  for (let i = 1; i < days.length; i++) {
    if (days[i] - days[i - 1] > 5) continue;
    returns.push(histories.map((history) => Math.log(history.get(days[i])! / history.get(days[i - 1])!)));
  }
  if (returns.length < 60) throw new Error('At least 60 aligned daily returns are required.');
  return returns;
}

export function requiredRises(holdings: GoalHolding[], targetUsd: number, today: string) {
  const todayDay = dateDay(today);
  const current = holdings.reduce((sum, item) => sum + item.bid * item.position.quantity * 100, 0);
  const symbols = [...new Set(holdings.map((item) => item.position.symbol))];
  return symbols.map((symbol) => {
    const selected = holdings.filter((item) => item.position.symbol === symbol);
    const start = selected[0].spot;
    if (selected.some((item) => Math.abs(item.spot - start) > 0.0001)) {
      throw new Error(`Inconsistent underlying prices for ${symbol}.`);
    }
    const scenario = (required: number | null) => ({
      symbol, spot: start, required,
      contracts: required === null ? [] : selected.map((item) => ({
        id: item.position.id, strike: item.position.strike, expiry: item.position.expiry, type: item.position.type,
        bid: item.bid,
        requiredBid: required === start ? item.bid : optionValue(item.position.type, required, item.position.strike,
          (item.expiryDay - todayDay) / 365, item.bidVol),
      })),
    });
    if (current >= targetUsd) return scenario(start);
    if (!selected.some((item) => item.position.type === 'call')) return scenario(null);
    const other = current - selected.reduce((sum, item) => sum + item.bid * item.position.quantity * 100, 0);
    const portfolioAt = (price: number) => other + selected.reduce((sum, item) =>
      sum + 100 * item.position.quantity * optionValue(item.position.type, price, item.position.strike,
        (item.expiryDay - todayDay) / 365, item.bidVol), 0);
    let low = start;
    let high = start * 2;
    while (high < 1e9 && portfolioAt(high) < targetUsd) high *= 2;
    if (portfolioAt(high) < targetUsd) return scenario(null);
    for (let i = 0; i < 80; i++) {
      const mid = (low + high) / 2;
      if (portfolioAt(mid) < targetUsd) low = mid;
      else high = mid;
    }
    return scenario(high);
  });
}

export function valueAtUnderlyingPrice(
  holdings: GoalHolding[], symbol: string, price: number, today: string,
): number {
  if (!Number.isFinite(price) || price <= 0 || !holdings.some((item) => item.position.symbol === symbol)) {
    throw new Error('A valid underlying and scenario price are required.');
  }
  const todayDay = dateDay(today);
  const total = holdings.reduce((sum, item) => {
    const value = item.position.symbol === symbol
      ? optionValue(item.position.type, price, item.position.strike, (item.expiryDay - todayDay) / 365, item.bidVol)
      : item.bid;
    return sum + value * item.position.quantity * 100;
  }, 0);
  if (!Number.isFinite(total)) throw new Error('Analyst scenario value overflowed.');
  return total;
}

function randomGenerator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function simulateGoal(
  holdings: GoalHolding[], returns: number[][], targetUsd: number, today: string, seed = 42,
): GoalProbability[] {
  const todayDay = dateDay(today);
  const year = Number(today.slice(0, 4));
  const years = [year, year + 1, year + 2];
  const cutoffs = years.map((value) => dateDay(`${value}-12-31`));
  const symbols = [...new Set(holdings.map((item) => item.position.symbol))];
  if (!Number.isFinite(targetUsd) || targetUsd <= 0 || returns.length < 60
    || returns.some((row) => row.length !== symbols.length || row.some((value) => !Number.isFinite(value)))) {
    throw new Error('Insufficient or invalid simulation inputs.');
  }
  const initialSpots = symbols.map((symbol) => holdings.find((item) => item.position.symbol === symbol)!.spot);
  const means = symbols.map((_, index) => returns.reduce((sum, row) => sum + row[index], 0) / returns.length);
  const initialValue = holdings.reduce((sum, item) => sum + item.bid * item.position.quantity * 100, 0);
  const counters = { zero: [0, 0, 0], historical: [0, 0, 0] };
  for (const mode of ['zero', 'historical'] as const) {
    const random = randomGenerator(seed);
    for (let path = 0; path < PATHS; path++) {
      const spots = [...initialSpots];
      let cash = 0;
      let hit = initialValue >= targetUsd;
      const settled = new Set<number>();
      let horizon = 0;
      while (horizon < cutoffs.length && cutoffs[horizon] <= todayDay) {
        if (hit) counters[mode][horizon]++;
        horizon++;
      }
      for (let day = todayDay + 1; day <= cutoffs[2]; day++) {
        const weekday = new Date(day * DAY_MS).getUTCDay();
        if (weekday !== 0 && weekday !== 6) {
          const sample = returns[Math.floor(random() * returns.length)];
          for (let i = 0; i < symbols.length; i++) {
            spots[i] *= Math.exp(sample[i] - (mode === 'zero' ? means[i] : 0));
            if (!Number.isFinite(spots[i])) throw new Error('Simulated price overflowed; review historical data.');
          }
          let value = cash;
          holdings.forEach((item, index) => {
            if (settled.has(index)) return;
            const spot = spots[symbols.indexOf(item.position.symbol)];
            const yearsLeft = Math.max(0, (item.expiryDay - day) / 365);
            const option = optionValue(item.position.type, spot, item.position.strike, yearsLeft, item.bidVol)
              * item.position.quantity * 100;
            if (day >= item.expiryDay) {
              settled.add(index);
              cash += option;
            }
            value += option;
          });
          if (value >= targetUsd) hit = true;
        }
        if (day === cutoffs[horizon]) {
          if (hit) counters[mode][horizon]++;
          horizon++;
        }
      }
    }
  }
  return years.map((value, index) => ({
    year: value, zero: counters.zero[index] / PATHS, historical: counters.historical[index] / PATHS,
  }));
}
