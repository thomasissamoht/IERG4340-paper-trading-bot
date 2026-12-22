'use client';

import axios from 'axios';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { marketApi, optionsApi, tickerApi } from '@/lib/api';
import { findContract, isPosition, validBid, type LongOptionPosition } from '@/lib/leaps';
import { alignedReturns, prepareHoldings, requiredRises, simulateGoal, valueAtUnderlyingPrice, type DailyClose, type GoalQuote } from '@/lib/nav-goal';

const POSITIONS_KEY = 'market-research.leaps-positions.v1';
const GOAL_KEY = 'market-research.leaps-goal-hkd.v1';
const moneyHkd = new Intl.NumberFormat('en-HK', { style: 'currency', currency: 'HKD', maximumFractionDigits: 0 });
const moneyUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const finiteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const positiveNumber = (value: unknown): number | null => {
  const number = finiteNumber(value);
  return number !== null && number > 0 ? number : null;
};
const optionalNumber = (value: number | null, suffix = '') =>
  value === null ? 'unavailable' : `${value.toFixed(2)}${suffix}`;

function nyToday() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value;
  const year = part('year'), month = part('month'), day = part('day');
  if (!year || !month || !day) throw new Error('Could not determine the US market date.');
  return `${year}-${month}-${day}`;
}

function readHistory(value: unknown): DailyClose[] {
  if (!isRecord(value) || !isRecord(value.chart) || !Array.isArray(value.chart.points)) {
    throw new Error('Daily price history is unavailable.');
  }
  return value.chart.points.map((point: unknown) => {
    if (!isRecord(point) || typeof point.date !== 'string' || typeof point.close !== 'number') {
      throw new Error('Daily price history has an invalid format.');
    }
    return { date: point.date, close: point.close };
  });
}

function interval(probability: number) {
  const n = 1000, z = 1.96, denominator = 1 + z * z / n;
  const center = (probability + z * z / (2 * n)) / denominator;
  const radius = z * Math.sqrt(probability * (1 - probability) / n + z * z / (4 * n * n)) / denominator;
  return `${(100 * probability).toFixed(1)}% (${(100 * (center - radius)).toFixed(1)}–${(100 * (center + radius)).toFixed(1)}%)`;
}

type MarketData = {
  quotes: GoalQuote[];
  histories: Record<string, DailyClose[]>;
  contexts: {
    symbol: string;
    targets: { label: string; price: number | null }[];
    forwardPe: number | null;
    forwardEps: number | null;
    revenueGrowth: number | null;
    analystMean: number | null;
    analystCount: number | null;
    realizedVol: number | null;
    source: string;
    contracts: { id: string; label: string; bid: number; ask: number | null; iv: number | null }[];
  }[];
  fx: { rate: number; as_of: string; data_source: string };
  asOf: string[];
  historyAsOf: string[];
  today: string;
  retrievedAt: string;
};

export default function NavGoal() {
  const [positions, setPositions] = useState<LongOptionPosition[]>([]);
  const [ready, setReady] = useState(false);
  const [positionsValid, setPositionsValid] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [goal, setGoal] = useState(1000000);
  const [draft, setDraft] = useState('1000000');
  const [data, setData] = useState<MarketData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(POSITIONS_KEY);
      if (saved !== null) {
        const parsed: unknown = JSON.parse(saved);
        if (!Array.isArray(parsed) || !parsed.every(isPosition)
          || new Set(parsed.map((item) => item.id)).size !== parsed.length) {
          throw new Error('Saved LEAPS positions are invalid; existing data has not been changed.');
        }
        setPositions(parsed);
      }
      setPositionsValid(true);
      const savedGoal = window.localStorage.getItem(GOAL_KEY);
      if (savedGoal !== null) {
        const value = Number(savedGoal);
        if (!Number.isFinite(value) || value <= 0 || value > 1e12) {
          throw new Error('Saved goal is invalid; existing data has not been changed.');
        }
        setGoal(value);
        setDraft(savedGoal);
      }
      setReady(true);
    } catch (reason) {
      setStorageError(reason instanceof Error ? reason.message : 'Could not read local browser storage.');
    }
  }, []);

  useEffect(() => {
    if (!ready || !positions.length) return;
    let active = true;
    setLoading(true);
    setError('');
    setData(null);
    const load = async () => {
      try {
        const today = nyToday();
        const symbols = [...new Set(positions.map((position) => position.symbol))];
        const pairs = [...new Map(positions.map((position) => [
          `${position.symbol}|${position.expiry}`, { symbol: position.symbol, expiry: position.expiry },
        ])).entries()];
        const [fxResponse, chainResponses, historyResponses] = await Promise.all([
          marketApi.getUsdHkd(),
          Promise.all(pairs.map(([, pair]) => optionsApi.getChain(pair.symbol, pair.expiry))),
          Promise.all(symbols.map((symbol) => tickerApi.research(symbol, 'us', '1y', '1d'))),
        ]);
        if (!Number.isFinite(fxResponse.data.rate) || fxResponse.data.rate <= 0) throw new Error('USD/HKD reference is invalid.');
        const chains = new Map(pairs.map(([key], index) => [key, chainResponses[index].data]));
        const quotes = positions.map((position) => {
          const chain = chains.get(`${position.symbol}|${position.expiry}`);
          if (!chain || chain.price == null || !Number.isFinite(chain.price) || chain.price <= 0) {
            throw new Error(`Underlying reference unavailable for ${position.symbol}.`);
          }
          const contract = findContract(position.type === 'call' ? chain.calls : chain.puts, position.strike);
          const bid = validBid(contract);
          if (bid === null) throw new Error(`A unique contract with a valid bid/ask is unavailable for ${position.symbol}.`);
          return { position, spot: chain.price, bid };
        });
        const histories: Record<string, DailyClose[]> = {};
        symbols.forEach((symbol, index) => { histories[symbol] = readHistory(historyResponses[index].data); });
        const contexts = symbols.map((symbol, index) => {
          const research: unknown = historyResponses[index].data;
          const fields = isRecord(research) ? research : {};
          const firstChain = chains.get(`${symbol}|${positions.find((item) => item.symbol === symbol)!.expiry}`);
          return {
            symbol,
            targets: [
              { label: 'Low', price: positiveNumber(fields.analyst_target_low) },
              { label: 'Mean', price: positiveNumber(fields.analyst_target_mean) },
              { label: 'High', price: positiveNumber(fields.analyst_target_high) },
            ],
            forwardPe: finiteNumber(fields.forward_pe),
            forwardEps: finiteNumber(fields.forward_eps),
            revenueGrowth: finiteNumber(fields.revenue_growth),
            analystMean: finiteNumber(fields.analyst_recommendation_mean),
            analystCount: positiveNumber(fields.analyst_opinions_count),
            realizedVol: positiveNumber(firstChain?.realized_vol_20d),
            source: typeof fields.data_source === 'string' ? fields.data_source : 'unavailable',
            contracts: quotes.filter((quote) => quote.position.symbol === symbol).map(({ position, bid }) => {
              const chain = chains.get(`${symbol}|${position.expiry}`);
              const contract = chain && findContract(position.type === 'call' ? chain.calls : chain.puts, position.strike);
              return {
                id: position.id, label: `${position.expiry} ${moneyUsd.format(position.strike)} ${position.type.toUpperCase()}`,
                bid, ask: finiteNumber(contract?.ask), iv: positiveNumber(contract?.implied_volatility),
              };
            }),
          };
        });
        const asOf = pairs.map(([key], index) => `${key.replace('|', ' ')}: ${chainResponses[index].data.history_as_of ?? 'unknown'}`);
        const historyAsOf = symbols.map((symbol) => {
          const lastDate = histories[symbol].map((point) => point.date.slice(0, 10)).sort().at(-1);
          return `${symbol}: ${lastDate ?? 'unavailable'}`;
        });
        if (active) setData({ quotes, histories, contexts, fx: fxResponse.data, asOf, historyAsOf, today, retrievedAt: new Date().toISOString() });
      } catch (reason) {
        if (active) setError(axios.isAxiosError(reason) && typeof reason.response?.data?.error === 'string'
          ? reason.response.data.error : reason instanceof Error ? reason.message : 'Could not load market data.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [positions, ready, refresh]);

  const result = useMemo(() => {
    if (!data) return null;
    try {
      const holdings = prepareHoldings(data.quotes, data.today);
      const symbols = [...new Set(holdings.map((item) => item.position.symbol))];
      const returns = alignedReturns(symbols, data.histories);
      const targetUsd = goal / data.fx.rate;
      return {
        currentHkd: holdings.reduce((sum, item) => sum + item.bid * item.position.quantity * 100, 0) * data.fx.rate,
        rises: requiredRises(holdings, targetUsd, data.today),
        probabilities: simulateGoal(holdings, returns, targetUsd, data.today),
        observations: returns.length,
        error: '',
      };
    } catch (reason) {
      return { error: reason instanceof Error ? reason.message : 'Unable to calculate the goal.' };
    }
  }, [data, goal]);

  const contextScenarios = useMemo(() => {
    if (!data) return null;
    try {
      const holdings = prepareHoldings(data.quotes, data.today);
      return {
        rows: data.contexts.map((context) => ({
          ...context,
          targets: context.targets.map((target) => ({
            ...target,
            valueHkd: target.price === null ? null
              : valueAtUnderlyingPrice(holdings, context.symbol, target.price, data.today) * data.fx.rate,
          })),
        })),
        error: '',
      };
    } catch (reason) {
      return { rows: [], error: reason instanceof Error ? reason.message : 'Unable to calculate analyst scenarios.' };
    }
  }, [data]);

  const saveGoal = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = Number(draft);
    if (!draft.trim() || !Number.isFinite(value) || value <= 0 || value > 1e12) {
      setStorageError('Enter a goal greater than zero and at most HK$1 trillion.');
      return;
    }
    try {
      window.localStorage.setItem(GOAL_KEY, String(value));
      setGoal(value);
      setStorageError('');
      if (positionsValid) setReady(true);
    } catch {
      setStorageError('Could not save the goal in this browser.');
    }
  };

  return (
    <section className="card space-y-4" aria-label="LEAPS value goal">
      <div>
        <h2 className="text-lg font-semibold">LEAPS value goal</h2>
        <p className="text-sm text-slate-400">Options-only research goal, not your complete account NAV.</p>
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={saveGoal}>
        <label className="text-xs text-slate-300">Goal (HKD)
          <input className="input-modern mt-1" type="number" min="0.01" max="1000000000000" step="any"
            value={draft} onChange={(event) => setDraft(event.target.value)} />
        </label>
        <button className="btn-secondary text-sm" type="submit">Set goal</button>
        {positions.length > 0 && <button className="btn-secondary text-sm" type="button" disabled={loading}
          onClick={() => setRefresh((value) => value + 1)}>Refresh data</button>}
      </form>
      {storageError && <p role="alert" className="text-sm text-rose-300">{storageError}</p>}
      {ready && positions.length === 0 && <p className="text-sm text-slate-400">Add positions in the LEAPS tab in this browser to begin.</p>}
      {loading && <p role="status" className="text-sm text-slate-300">Loading quotes, FX and historical returns...</p>}
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      {result?.error && <p role="alert" className="text-sm text-rose-300">{result.error}</p>}
      {contextScenarios && data && (
        <div className="rounded-xl border border-slate-700/70 p-3 text-sm">
          <h3 className="font-semibold">Company, option and analyst scenarios</h3>
          <p className="mt-1 text-xs text-slate-400">
            Low, mean and high are analyst stock-price targets, not probabilities or guaranteed outcomes.
            Each scenario changes one stock immediately; other positions stay at their current bids.
          </p>
          {contextScenarios.error && <p role="alert" className="text-rose-300">{contextScenarios.error}</p>}
          {contextScenarios.rows.map((context) => <div key={context.symbol} className="mt-3 space-y-1 text-slate-300">
            <h4 className="font-semibold">{context.symbol}</h4>
            <p>Forward P/E: {optionalNumber(context.forwardPe)} · forward EPS: {optionalNumber(context.forwardEps)}
              {' '}· revenue growth: {optionalNumber(context.revenueGrowth === null ? null : context.revenueGrowth * 100, '%')}.</p>
            <p>Analyst recommendation mean: {optionalNumber(context.analystMean)} (1 = strong buy, 5 = sell)
              {' '}· analyst opinions: {context.analystCount ?? 'unavailable'}.
              {' '}20-day realized volatility: {optionalNumber(context.realizedVol === null ? null : context.realizedVol * 100, '%')} annualized.</p>
            {context.contracts.map((contract) => <p key={contract.id} className="text-xs text-slate-400">
              {contract.label}: bid {moneyUsd.format(contract.bid)}, ask {contract.ask === null ? 'unavailable' : moneyUsd.format(contract.ask)}
              {' '}· quoted IV {optionalNumber(contract.iv === null ? null : contract.iv * 100, '%')}.
            </p>)}
            {context.targets.map((target) => <p key={target.label}>
              {target.label} analyst target: {target.price === null || target.valueHkd === null ? 'unavailable'
                : `${moneyUsd.format(target.price)} → hypothetical LEAPS value ${moneyHkd.format(target.valueHkd)}${target.valueHkd >= goal ? ' (goal reached in this scenario)' : ' (below goal)'}`}.
            </p>)}
            <p className="text-xs text-slate-400">Research source: {context.source}; field-specific timestamps unavailable.</p>
          </div>)}
          <p className="mt-2 text-xs text-amber-200">
            Same-day illustration only: target dates are unavailable and no time decay to a future target date is included.
            Bid-calibrated volatility and FX are fixed; prices are theoretical, not executable.
            Fundamentals and analyst opinions are context, not inputs to the existing probability simulation.
          </p>
        </div>
      )}
      {result && !result.error && data && result.rises && result.probabilities && (
        <>
          <p className="text-sm text-slate-300">
            Current indicative bid value: <strong>{moneyHkd.format(result.currentHkd)}</strong> · target {moneyHkd.format(goal)}.
          </p>
          <div className="rounded-xl border border-slate-700/70 p-3 text-sm">
            <h3 className="font-semibold">One underlying changes now; others unchanged</h3>
            {result.rises.map((item) => <div key={item.symbol} className="mt-2 text-slate-300">
              <p>{item.symbol}: {item.required === null ? 'not reachable by an increase alone'
                : `${moneyUsd.format(item.spot)} → ${moneyUsd.format(item.required)} (${((item.required / item.spot - 1) * 100).toFixed(1)}%)`}</p>
              {item.contracts.map((contract) => <p key={contract.id} className="ml-3 text-xs text-slate-400">
                {contract.expiry} {moneyUsd.format(contract.strike)} {contract.type.toUpperCase()} current bid → model value per share:
                {' '}{moneyUsd.format(contract.bid)} → {moneyUsd.format(contract.requiredBid)}
                {' '}({((contract.requiredBid / contract.bid - 1) * 100).toFixed(1)}%)
              </p>)}
            </div>)}
            <p className="mt-1 text-xs text-slate-400">Theoretical same-day repricing, fixed volatility and FX; not an executable quote.</p>
          </div>
          <div className="rounded-xl border border-slate-700/70 p-3 text-sm">
            <h3 className="font-semibold">Simulated chance of reaching the goal now or at a sampled close by each year end</h3>
            {result.probabilities.map((row) => <p key={row.year} className="mt-1 text-slate-300">
              {row.year}: zero mean log return {interval(row.zero)} · historical mean {interval(row.historical)}
            </p>)}
            <p className="mt-1 text-xs text-slate-400">
              1,000 paths per scenario; brackets show Monte Carlo sampling intervals only, not uncertainty in the model.
            </p>
          </div>
          <p className="text-xs text-slate-400">
            USD/HKD {data.fx.rate.toFixed(4)} as of {data.fx.as_of} ({data.fx.data_source}); fixed in the simulation.
            {' '}{result.observations} aligned historical daily returns, last dates {data.historyAsOf.join('; ')}.
            Yahoo underlying reference dates: {data.asOf.join('; ')}.
            {' '}Retrieved {new Date(data.retrievedAt).toLocaleString()}; market date {data.today}.
            Option bid timestamps are unavailable; prices may be delayed or stale.
          </p>
          <p className="text-xs text-amber-200">
            Hypothetical estimates, not reliable real-world probabilities or financial advice. Daily-close proxy only:
            US weekdays are simulated including holidays, and intraday hits are missed. Past returns and correlations may change.
            Fixed bid-calibrated volatility, zero rates and dividends, European option pricing, no early exercise, fees or taxes.
            At expiry, intrinsic value is retained as USD cash; no further deposits or reinvestment.
            Early exercise, adjusted contracts, volatility changes and FX movements are not modelled.
          </p>
        </>
      )}
    </section>
  );
}
