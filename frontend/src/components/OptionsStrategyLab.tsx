'use client';

import axios from 'axios';
import { useMemo, useState } from 'react';
import { optionsApi, type OptionContract, type OptionsChain } from '@/lib/api';

type Outlook = 'bullish' | 'neutral' | 'bearish';
type Strategy = 'call' | 'put' | 'covered-call';
type Evaluation = {
  ready: boolean;
  reasons: string[];
  warnings: string[];
};

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});

const formatPercent = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? 'N/A' : `${(value * 100).toFixed(1)}%`;

const daysUntil = (date: string) => {
  const expiryTime = Date.parse(`${date}T00:00:00Z`);
  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Number.isFinite(expiryTime) ? Math.ceil((expiryTime - todayUtc) / 86400000) : null;
};

const closestContract = (contracts: OptionContract[], price: number | null) => {
  if (!contracts.length || price == null) return '';
  return contracts.reduce((closest, contract) =>
    Math.abs(contract.strike - price) < Math.abs(closest.strike - price) ? contract : closest
  ).contract_symbol;
};

const closestOutOfTheMoneyCall = (contracts: OptionContract[], price: number | null) => {
  if (price == null) return '';
  const outOfTheMoney = contracts.filter((contract) => contract.strike >= price);
  return outOfTheMoney.length
    ? outOfTheMoney.reduce((closest, contract) =>
      contract.strike < closest.strike ? contract : closest
    ).contract_symbol
    : closestContract(contracts, price);
};

function evaluateStrategy(
  strategy: Strategy,
  contract: OptionContract | undefined,
  outlook: Outlook,
  chain: OptionsChain | null,
  dte: number | null,
  sharesHeld: number,
): Evaluation {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const price = chain?.price;
  const realizedVol = chain?.realized_vol_20d;

  if (!contract || price == null || price <= 0) {
    return { ready: false, reasons: ['A valid quote and underlying price are required.'], warnings };
  }
  if (dte == null || dte < 1) reasons.push('Expiration timing is unavailable or has passed.');
  else if (dte < 7) reasons.push('Less than 7 days remain; this prototype avoids near-expiration strategies.');

  if (strategy === 'call' && outlook !== 'bullish') reasons.push('A long call does not match the selected outlook.');
  if (strategy === 'put' && outlook !== 'bearish') reasons.push('A long put does not match the selected outlook.');
  if (strategy === 'covered-call' && outlook === 'bearish') reasons.push('A covered call keeps substantial downside exposure and does not match a bearish outlook.');
  if (strategy === 'covered-call' && sharesHeld < 100) reasons.push('At least 100 shares are needed to cover one standard call contract.');
  if (strategy === 'covered-call' && contract.strike < price) reasons.push('This call is in the money; select an out-of-the-money strike for this covered-call comparison.');

  if (strategy !== 'covered-call' && chain?.trend === 'down' && outlook === 'bullish') {
    reasons.push('The simple 20/50-day trend screen is against the bullish thesis.');
  }
  if (strategy !== 'covered-call' && chain?.trend === 'up' && outlook === 'bearish') {
    reasons.push('The simple 20/50-day trend screen is against the bearish thesis.');
  }
  if (strategy === 'covered-call' && chain?.trend === 'down') {
    reasons.push('The simple 20/50-day trend screen is down; owning shares still carries downside risk.');
  }
  if (chain?.trend === 'mixed') warnings.push('The 20/50-day trend screen is mixed, so there is no clear trend alignment.');

  const bid = contract.bid;
  const ask = contract.ask;
  const mid = bid != null && ask != null ? (bid + ask) / 2 : 0;
  if (bid == null || ask == null || bid < 0 || ask <= 0 || ask < bid || mid <= 0) {
    reasons.push('The bid/ask quote is missing or invalid.');
  } else {
    const spreadPct = (ask - bid) / mid;
    if (spreadPct > 0.2) reasons.push(`The bid/ask spread is wide (${(spreadPct * 100).toFixed(0)}% of midpoint).`);
  }

  if ((contract.open_interest ?? 0) < 50 && (contract.volume ?? 0) < 10) {
    reasons.push('Reported open interest and volume are both low or unavailable.');
  }

  const impliedVol = contract.implied_volatility;
  if (impliedVol == null || impliedVol <= 0 || realizedVol == null || realizedVol <= 0) {
    reasons.push('Implied or realized volatility is missing, so the option premium cannot be screened.');
  } else if (strategy === 'covered-call' && impliedVol < realizedVol * 0.9) {
    warnings.push('Option IV is low versus recent realized volatility; the premium may be small for the upside cap.');
  } else if (strategy !== 'covered-call' && impliedVol > realizedVol * 1.25) {
    reasons.push('Option IV is much higher than recent realized volatility, raising the premium hurdle for buyers.');
  }

  return { ready: reasons.length === 0, reasons, warnings };
}

function ContractSelect({
  label,
  contracts,
  value,
  onChange,
}: {
  label: string;
  contracts: OptionContract[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="text-xs text-slate-300">
      {label}
      <select className="input-modern mt-1" value={value} onChange={(event) => onChange(event.target.value)}>
        {!contracts.length && <option value="">No contracts available</option>}
        {contracts.map((contract, index) => (
          <option key={contract.contract_symbol || `${contract.strike}-${index}`} value={contract.contract_symbol}>
            {money.format(contract.strike)} | bid {contract.bid == null ? 'N/A' : money.format(contract.bid)}
            {' / '}ask {contract.ask == null ? 'N/A' : money.format(contract.ask)}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function OptionsStrategyLab() {
  const [symbolInput, setSymbolInput] = useState('AAPL');
  const [symbol, setSymbol] = useState('');
  const [outlook, setOutlook] = useState<Outlook>('neutral');
  const [sharesHeld, setSharesHeld] = useState(0);
  const [expiry, setExpiry] = useState('');
  const [chain, setChain] = useState<OptionsChain | null>(null);
  const [callSymbol, setCallSymbol] = useState('');
  const [putSymbol, setPutSymbol] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadChain = async (rawSymbol = symbolInput, requestedExpiry?: string) => {
    const nextSymbol = rawSymbol.trim().toUpperCase();
    if (!nextSymbol) {
      setError('Enter a US ticker symbol.');
      return;
    }

    setLoading(true);
    setError('');
    try {
      const { data: available } = await optionsApi.getChain(nextSymbol);
      const expirations = available.expirations || [];
      const preferredExpiry = expirations
        .map((date) => ({ date, dte: daysUntil(date) }))
        .filter((item): item is { date: string; dte: number } => item.dte != null && item.dte >= 14 && item.dte <= 60)
        .sort((left, right) => Math.abs(left.dte - 30) - Math.abs(right.dte - 30))[0]?.date;
      const nextExpiry = requestedExpiry && expirations.includes(requestedExpiry)
        ? requestedExpiry
        : preferredExpiry || expirations[0] || '';
      setSymbol(nextSymbol);
      setExpiry(nextExpiry);

      if (!nextExpiry) {
        setChain(available);
        setCallSymbol('');
        setPutSymbol('');
        return;
      }

      const { data } = await optionsApi.getChain(nextSymbol, nextExpiry);
      setChain(data);
      setCallSymbol(closestOutOfTheMoneyCall(data.calls, data.price));
      setPutSymbol(closestContract(data.puts, data.price));
    } catch (reason) {
      setChain(null);
      setError(axios.isAxiosError(reason) && typeof reason.response?.data?.error === 'string'
        ? reason.response.data.error
        : 'Could not load options data. Please try again later.');
    } finally {
      setLoading(false);
    }
  };

  const selectedCall = chain?.calls.find((contract) => contract.contract_symbol === callSymbol);
  const selectedPut = chain?.puts.find((contract) => contract.contract_symbol === putSymbol);
  const dte = useMemo(() => {
    return expiry ? daysUntil(expiry) : null;
  }, [expiry]);

  const callEvaluation = evaluateStrategy('call', selectedCall, outlook, chain, dte, sharesHeld);
  const putEvaluation = evaluateStrategy('put', selectedPut, outlook, chain, dte, sharesHeld);
  const coveredCallEvaluation = evaluateStrategy('covered-call', selectedCall, outlook, chain, dte, sharesHeld);

  const impliedMove = useMemo(() => {
    if (chain?.price == null || !dte || !selectedCall?.implied_volatility) return null;
    return chain.price * selectedCall.implied_volatility * Math.sqrt(dte / 365);
  }, [chain, dte, selectedCall]);

  const renderDecision = (title: string, evaluation: Evaluation, contract?: OptionContract) => (
    <section className="rounded-xl border border-slate-600/60 bg-slate-900/30 p-4" key={title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-slate-100">{title}</h3>
        <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
          evaluation.ready
            ? 'border-emerald-700 bg-emerald-950/60 text-emerald-200'
            : 'border-rose-800 bg-rose-950/40 text-rose-200'
        }`}>
          {evaluation.ready ? 'Potential fit' : 'No trade'}
        </span>
      </div>
      {contract && chain?.price != null && (
        <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          {title === 'Buy call' && contract.ask != null && (
            <>
              <p>Max loss, assuming standard contract: <strong>{money.format(contract.ask * 100)}</strong></p>
              <p>Breakeven at expiry: <strong>{money.format(contract.strike + contract.ask)}</strong></p>
            </>
          )}
          {title === 'Buy put' && contract.ask != null && (
            <>
              <p>Max loss, assuming standard contract: <strong>{money.format(contract.ask * 100)}</strong></p>
              <p>Breakeven at expiry: <strong>{money.format(contract.strike - contract.ask)}</strong></p>
            </>
          )}
          {title === 'Covered call' && contract.bid != null && (
            <>
              <p>Credit received: <strong>{money.format(contract.bid * 100)}</strong></p>
              <p>Breakeven from current spot: <strong>{money.format(chain.price - contract.bid)}</strong></p>
              <p>Upside cap from current spot: <strong>{money.format(Math.max(0, contract.strike - chain.price + contract.bid) * 100)}</strong></p>
              <p>Loss if shares fall to $0: <strong>{money.format(Math.max(0, chain.price - contract.bid) * 100)}</strong></p>
            </>
          )}
          <p>Selected strike / IV: <strong>{money.format(contract.strike)} / {formatPercent(contract.implied_volatility)}</strong></p>
        </div>
      )}
      <ul className="mt-3 space-y-1 text-xs text-slate-300">
        {evaluation.reasons.map((reason) => <li key={reason}>• {reason}</li>)}
        {evaluation.warnings.map((warning) => <li className="text-amber-200" key={warning}>• Caution: {warning}</li>)}
        {evaluation.ready && evaluation.reasons.length === 0 && evaluation.warnings.length === 0 && (
          <li>Basic view, trend, quote and liquidity checks passed; this is not a profitability prediction.</li>
        )}
      </ul>
    </section>
  );

  return (
    <div className="space-y-5">
      <section className="card">
        <div>
          <h2 className="text-2xl font-bold">Options Strategy Lab</h2>
          <p className="mt-1 text-sm text-slate-300">
            Compare a long call, long put and covered call using the selected thesis and available option quotes.
          </p>
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-5">
          <label className="text-xs text-slate-300">
            US ticker
            <input
              className="input-modern mt-1"
              value={symbolInput}
              onChange={(event) => setSymbolInput(event.target.value.toUpperCase())}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void loadChain();
              }}
              maxLength={15}
              placeholder="AAPL"
            />
          </label>
          <label className="text-xs text-slate-300">
            Your price view
            <select className="input-modern mt-1" value={outlook} onChange={(event) => setOutlook(event.target.value as Outlook)}>
              <option value="bullish">Bullish</option>
              <option value="neutral">Neutral / range-bound</option>
              <option value="bearish">Bearish</option>
            </select>
          </label>
          <label className="text-xs text-slate-300">
            Shares already held
            <input
              className="input-modern mt-1"
              type="number"
              min="0"
              step="1"
              value={sharesHeld}
              onChange={(event) => setSharesHeld(Math.max(0, Number(event.target.value) || 0))}
            />
          </label>
          <label className="text-xs text-slate-300">
            Expiration
            <select
              className="input-modern mt-1"
              value={expiry}
              onChange={(event) => void loadChain(symbol, event.target.value)}
              disabled={!chain?.expirations.length || loading}
            >
              {(chain?.expirations || []).map((date) => <option key={date} value={date}>{date}</option>)}
            </select>
          </label>
          <div className="flex items-end">
            <button className="btn-primary w-full disabled:opacity-50" onClick={() => void loadChain()} disabled={loading}>
              {loading ? 'Loading...' : 'Analyze options'}
            </button>
          </div>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
        {chain && (
          <div className="mt-4 grid gap-3 rounded-xl border border-slate-700/70 bg-slate-950/30 p-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <p>Underlying: <strong>{chain.symbol}</strong></p>
            <p>Reference price: <strong>{chain.price == null ? 'N/A' : money.format(chain.price)}</strong></p>
            <p>20-day realized volatility: <strong>{formatPercent(chain.realized_vol_20d)}</strong></p>
            <p>Trend screen: <strong className="capitalize">{chain.trend}</strong></p>
            <p>Days to expiry: <strong>{dte ?? 'N/A'}</strong></p>
            <p className="sm:col-span-2 lg:col-span-4 text-xs text-slate-400">
              {chain.data_source}; history as of {chain.history_as_of ? new Date(chain.history_as_of).toLocaleString() : 'unavailable'}.
              {impliedMove != null && ` Approx. one-standard-deviation move from selected call IV: ±${money.format(impliedMove)} by expiry.`}
            </p>
          </div>
        )}
        {chain && (
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <ContractSelect label="Call contract" contracts={chain.calls} value={callSymbol} onChange={setCallSymbol} />
            <ContractSelect label="Put contract" contracts={chain.puts} value={putSymbol} onChange={setPutSymbol} />
          </div>
        )}
        {chain && !chain.expirations.length && (
          <p className="mt-3 text-sm text-amber-200">No listed expirations were returned for this ticker.</p>
        )}
      </section>

      {chain?.expiry && (
        <section className="card space-y-3">
          <div>
            <h2 className="text-lg font-semibold">Conditional strategy fit</h2>
            <p className="text-xs text-slate-400">
              These rule-based checks use your selected outlook; the app is not forecasting direction or expected profit.
            </p>
          </div>
          <div className="grid gap-3 xl:grid-cols-3">
            {renderDecision('Buy call', callEvaluation, selectedCall)}
            {renderDecision('Buy put', putEvaluation, selectedPut)}
            {renderDecision('Covered call', coveredCallEvaluation, selectedCall)}
          </div>
        </section>
      )}

      <aside className="rounded-xl border border-amber-700/50 bg-amber-950/20 p-4 text-xs leading-relaxed text-amber-100">
        Research prototype only, not a financial recommendation. Yahoo option quotes may be delayed or incomplete.
        IV-versus-realized-volatility and liquidity thresholds (20% spread, 50 open interest / 10 volume) are simple
        screening rules, not validated signals. Contract arithmetic assumes a standard 100-share multiplier; adjusted
        contracts are not identified, so verify contract deliverables independently.
        Earnings and other catalysts are not checked automatically. Covered-call figures are per one 100-share contract,
        measured from the current spot price; they do not include your share cost basis, taxes, fees, early assignment or dividends.
        No orders are placed.
      </aside>
    </div>
  );
}
