'use client';

import axios from 'axios';
import { useEffect, useState, type FormEvent } from 'react';
import { optionsApi, type OptionsChain } from '@/lib/api';
import { bidValuation, calculatePosition, findContract, isPosition, validBid, type LongOptionPosition } from '@/lib/leaps';

const STORAGE_KEY = 'market-research.leaps-positions.v1';
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function PositionCard({ position, onRemove }: { position: LongOptionPosition; onRemove: () => void }) {
  const [chain, setChain] = useState<OptionsChain | null>(null);
  const [retrievedAt, setRetrievedAt] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [scenario, setScenario] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setChain(null);
    setRetrievedAt('');
    const load = async () => {
      try {
        const { data } = await optionsApi.getChain(position.symbol, position.expiry);
        if (active) {
          setChain(data);
          setRetrievedAt(new Date().toLocaleString());
        }
      } catch (reason) {
        if (active) {
          setError(axios.isAxiosError(reason) && typeof reason.response?.data?.error === 'string'
            ? reason.response.data.error
            : 'Could not load this option chain. Try refreshing.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [position.symbol, position.expiry, refresh]);

  const contracts = position.type === 'call' ? chain?.calls : chain?.puts;
  const contract = contracts ? findContract(contracts, position.strike) : null;
  const bid = validBid(contract);
  const valuation = bid == null ? null : bidValuation(position, bid);
  const referencePrice = chain?.price != null && Number.isFinite(chain.price) && chain.price > 0 ? chain.price : null;
  const target = scenario.trim() === '' ? null : Number(scenario);
  const scenarioValid = target != null && Number.isFinite(target) && target >= 0 && target <= 1_000_000;
  const metrics = calculatePosition(position, 0);

  return (
    <article className="card space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">
            {position.symbol} {money.format(position.strike)} {position.type.toUpperCase()} · {position.expiry}
          </h3>
          <p className="text-sm text-slate-400">
            {position.quantity} contract{position.quantity === 1 ? '' : 's'} · entry premium {money.format(position.premium)} per share
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary text-sm" disabled={loading} onClick={() => setRefresh((value) => value + 1)}>
            {loading ? 'Loading...' : 'Refresh quote'}
          </button>
          <button type="button" className="btn-secondary text-sm" onClick={onRemove}>Remove</button>
        </div>
      </div>

      <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <p>Entry cost: <strong>{money.format(metrics.cost)}</strong></p>
        <p>Max loss: <strong>{money.format(metrics.cost)}</strong></p>
        <p>Expiry breakeven: <strong>{money.format(metrics.breakeven)}</strong></p>
        <p>Underlying reference: <strong>{referencePrice == null ? 'N/A' : money.format(referencePrice)}</strong></p>
      </div>

      {loading && <p role="status" className="text-sm text-slate-300">Loading quote...</p>}
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      {chain && (
        <div className="rounded-xl border border-slate-700/70 bg-slate-950/30 p-3 text-sm">
          {!contract ? (
            <p role="alert" className="text-amber-200">
              No unique contract matches this strike and type. Check the expiration, strike and contract deliverables.
            </p>
          ) : valuation ? (
            <>
              <p>
                Bid / ask: <strong>{bid == null ? 'N/A' : money.format(bid)}</strong> / <strong>{contract.ask == null ? 'N/A' : money.format(contract.ask)}</strong>
                {' · '}IV: <strong>{contract.implied_volatility != null && Number.isFinite(contract.implied_volatility) && contract.implied_volatility > 0
                  ? `${(contract.implied_volatility * 100).toFixed(1)}%` : 'N/A'}</strong>
              </p>
              <p className="mt-1">
                Indicative value at bid: <strong>{money.format(valuation.value)}</strong>
                {' · '}unrealized P&amp;L: <strong>{money.format(valuation.pnl)} ({valuation.pnlPercent.toFixed(1)}%)</strong>
              </p>
              <p className="mt-1 text-xs text-slate-400">Contract: {contract.contract_symbol || 'identifier unavailable'}</p>
            </>
          ) : (
            <p role="alert" className="text-amber-200">Bid/ask is missing, zero, or crossed; indicative valuation is unavailable.</p>
          )}
          <p className="mt-2 text-xs text-slate-400">
            {chain.data_source}; retrieved {retrievedAt}. Quote time is unavailable; the underlying reference is historical
            {chain.history_as_of ? ` (as of ${chain.history_as_of})` : ''}. Prices may be delayed or stale.
          </p>
        </div>
      )}

      <div>
        <label className="block text-xs text-slate-300">
          Hypothetical underlying price at expiration (USD)
          <input
            className="input-modern mt-1 max-w-xs"
            type="number" min="0" max="1000000" step="any" value={scenario}
            onChange={(event) => setScenario(event.target.value)}
            placeholder="Enter a price"
          />
        </label>
        {scenario.trim() !== '' && !scenarioValid && (
          <p role="alert" className="mt-2 text-xs text-rose-300">Enter a stock price between 0 and 1,000,000.</p>
        )}
        {scenarioValid && (
          <p className="mt-2 text-sm">
            Expiration P&amp;L at {money.format(target)}: <strong>{money.format(calculatePosition(position, target).expiryPnl)}</strong>
          </p>
        )}
        <p className="mt-1 text-xs text-slate-400">
          Expiry intrinsic value only, not a forecast or an estimate of the option value before expiration.
        </p>
      </div>
    </article>
  );
}

export default function LeapsPortfolio() {
  const [positions, setPositions] = useState<LongOptionPosition[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [error, setError] = useState('');
  const [symbol, setSymbol] = useState('');
  const [expiry, setExpiry] = useState('');
  const [type, setType] = useState<'call' | 'put'>('call');
  const [strike, setStrike] = useState('');
  const [quantity, setQuantity] = useState('');
  const [premium, setPremium] = useState('');
  const [standard, setStandard] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved !== null) {
        const parsed: unknown = JSON.parse(saved);
        if (!Array.isArray(parsed) || !parsed.every(isPosition)
          || new Set(parsed.map((item) => item.id)).size !== parsed.length) {
          setError('Saved positions have an invalid format. They have not been overwritten.');
          return;
        }
        setPositions(parsed);
      }
      setStorageReady(true);
    } catch {
      setError('Could not read saved positions. Check browser storage; existing data has not been overwritten.');
    }
  }, []);

  const save = (next: LongOptionPosition[]) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setPositions(next);
      setError('');
    } catch {
      setError('Could not save positions in this browser. Your changes were not applied.');
    }
  };

  const addPosition = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const position: LongOptionPosition = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      symbol: symbol.trim().toUpperCase(),
      expiry,
      type,
      strike: Number(strike),
      quantity: Number(quantity),
      premium: Number(premium),
    };
    if (!isPosition(position) || !standard) {
      setError('Enter a ticker, expiration, positive strike and premium (up to 1,000,000), whole-number quantity (up to 100,000), and confirm the standard contract.');
      return;
    }
    save([...positions, position]);
  };

  return (
    <div className="space-y-5">
      <section className="card">
        <h2 className="text-2xl font-bold">LEAPS Position Analysis</h2>
        <p className="mt-2 text-sm text-slate-300">
          Manually track long calls and puts. Holdings are stored unencrypted in this browser only; anyone using
          this browser may be able to read them. Only ticker and expiration are sent to the backend for quotes.
        </p>
        <form className="mt-4 space-y-3" onSubmit={addPosition}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <label className="text-xs text-slate-300">US ticker
              <input className="input-modern mt-1" value={symbol} onChange={(event) => setSymbol(event.target.value.toUpperCase())} placeholder="MU" maxLength={15} required />
            </label>
            <label className="text-xs text-slate-300">Expiration
              <input className="input-modern mt-1" type="date" value={expiry} onChange={(event) => setExpiry(event.target.value)} required />
            </label>
            <label className="text-xs text-slate-300">Type
              <select className="input-modern mt-1" value={type} onChange={(event) => setType(event.target.value === 'put' ? 'put' : 'call')}>
                <option value="call">Long call</option><option value="put">Long put</option>
              </select>
            </label>
            <label className="text-xs text-slate-300">Strike (USD)
              <input className="input-modern mt-1" type="number" min="0.001" max="1000000" step="any" value={strike} onChange={(event) => setStrike(event.target.value)} required />
            </label>
            <label className="text-xs text-slate-300">Contracts
              <input className="input-modern mt-1" type="number" min="1" max="100000" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} required />
            </label>
            <label className="text-xs text-slate-300">Avg premium per share (USD)
              <input className="input-modern mt-1" type="number" min="0.001" max="1000000" step="any" value={premium} onChange={(event) => setPremium(event.target.value)} required />
            </label>
          </div>
          <label className="flex items-start gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={standard} onChange={(event) => setStandard(event.target.checked)} />
            I verified this is a standard US option with a 100-share deliverable, not an adjusted contract.
          </label>
          <button className="btn-primary disabled:opacity-50" type="submit" disabled={!storageReady}>Add position</button>
        </form>
        {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
      </section>

      {positions.length === 0 && storageReady && <p className="card text-sm text-slate-400">No positions saved yet.</p>}
      {positions.map((position) => (
        <PositionCard key={position.id} position={position} onRemove={() => {
          if (window.confirm(`Remove ${position.symbol} ${position.expiry} ${position.type.toUpperCase()}?`)) {
            save(positions.filter((item) => item.id !== position.id));
          }
        }} />
      ))}
      <aside className="rounded-xl border border-amber-700/50 bg-amber-950/20 p-4 text-xs leading-relaxed text-amber-100">
        Research only, not financial advice or a backtest. P&amp;L excludes fees, taxes and previous realized trades.
        A bid is not a guaranteed fill; quote timestamps, Greeks and adjusted-contract verification are unavailable.
        Time decay and IV changes affect the value before expiry. American options can be exercised early.
        No brokerage account is connected and no orders are placed.
      </aside>
    </div>
  );
}
