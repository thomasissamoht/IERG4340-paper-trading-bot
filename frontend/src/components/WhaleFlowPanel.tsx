'use client';

import axios from 'axios';
import { useEffect, useMemo, useState } from 'react';
import { whaleFlowApi, type WhaleFlowSnapshot } from '@/lib/api';
import { startPolling } from '@/lib/polling';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const timeInHongKong = (value: string) => new Date(value).toLocaleString('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  dateStyle: 'medium',
  timeStyle: 'medium',
});

export default function WhaleFlowPanel() {
  const [snapshot, setSnapshot] = useState<WhaleFlowSnapshot | null>(null);
  const [monitoring, setMonitoring] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [optionType, setOptionType] = useState<'all' | 'call' | 'put'>('all');
  const [expiry, setExpiry] = useState<'all' | 'three' | 'up-to-three'>('all');

  const start = async () => {
    setStarting(true);
    setError('');
    try {
      const { data } = await whaleFlowApi.start();
      setSnapshot(data);
      setMonitoring(true);
    } catch (reason) {
      setError(axios.isAxiosError(reason) && typeof reason.response?.data?.error === 'string'
        ? reason.response.data.error
        : 'Could not start options monitoring. Check the backend connection.');
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    if (!monitoring) return;
    let canceled = false;
    const stopPolling = startPolling(async () => {
      try {
        const { data } = await whaleFlowApi.get();
        if (canceled) return;
        setSnapshot(data);
        setError('');
        if (data.status === 'idle' || data.status === 'error') setMonitoring(false);
      } catch {
        if (!canceled) {
          setError('Could not refresh options flow. Monitoring will stop if the connection is not restored.');
        }
      }
    }, 10000);
    return () => {
      canceled = true;
      stopPolling();
    };
  }, [monitoring]);

  const trades = useMemo(() => (snapshot?.trades || []).filter((trade) => {
    if (optionType !== 'all' && trade.option_type !== optionType) return false;
    if (expiry === 'three' && trade.dte !== 3) return false;
    if (expiry === 'up-to-three' && trade.dte > 3) return false;
    return true;
  }), [snapshot, optionType, expiry]);

  const gaps = snapshot && (
    snapshot.dropped_candidates + snapshot.reference_failures + snapshot.unverified_contracts
      + snapshot.malformed_events + snapshot.discarded_rows
  );

  return (
    <div className="space-y-5">
      <section className="card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold">Whale Activity</h2>
            <p className="mt-1 text-sm text-slate-300">US options trade prints of at least $500,000 in premium.</p>
          </div>
          {monitoring ? (
            <button className="btn-secondary" onClick={() => { setMonitoring(false); setSnapshot(null); setError(''); }}>
              Stop monitoring
            </button>
          ) : (
            <button className="btn-primary" onClick={() => void start()} disabled={starting}>
              {starting ? 'Starting...' : 'Start monitoring'}
            </button>
          )}
        </div>
        <p className="mt-4 text-sm text-slate-300">
          Massive data is delayed 15 minutes. Results include only verified standard 100-share contracts observed
          while monitoring; older trades, adjusted contracts and interruptions can be missed.
        </p>
        <p className="mt-2 text-sm text-slate-300">
          A large print may be part of a spread or a closing trade. Calls and puts do not reveal whether someone
          bought or sold, the trader&apos;s identity, or their intent.
        </p>
        {monitoring && snapshot && (
          <p role="status" className="mt-3 text-sm text-cyan-200">
            {snapshot.status === 'streaming'
              ? `Connected since ${snapshot.started_at ? timeInHongKong(snapshot.started_at) : 'subscription confirmation'} HKT; prints are delayed.`
              : 'Connecting to the delayed feed...'}
          </p>
        )}
        {!monitoring && <p className="mt-3 text-sm text-slate-400">The feed stops within about 45 seconds when monitoring is stopped or this tab is closed or hidden. No history is loaded.</p>}
        {(error || snapshot?.error) && <p role="alert" className="mt-3 text-sm text-rose-300">{error || snapshot?.error}</p>}
        {gaps ? (
          <p role="alert" className="mt-3 text-sm text-amber-200">
            Feed may be incomplete: {snapshot?.dropped_candidates} queued trades dropped, {snapshot?.reference_failures} reference
            lookups failed, {snapshot?.unverified_contracts} contracts not verified as standard, {snapshot?.malformed_events} malformed
            events, {snapshot?.discarded_rows} older results discarded.
          </p>
        ) : null}
      </section>

      <section className="card">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold">Reported trades</h3>
            <p className="text-xs text-slate-400">DTE is calendar days at the trade time in US Eastern time.</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <label className="text-xs text-slate-300">
              Type
              <select className="input-modern mt-1" value={optionType} onChange={(event) => setOptionType(event.target.value as typeof optionType)}>
                <option value="all">Calls and puts</option>
                <option value="call">Calls</option>
                <option value="put">Puts</option>
              </select>
            </label>
            <label className="text-xs text-slate-300">
              Expiration
              <select className="input-modern mt-1" value={expiry} onChange={(event) => setExpiry(event.target.value as typeof expiry)}>
                <option value="all">All DTE</option>
                <option value="three">Exactly 3 DTE</option>
                <option value="up-to-three">0–3 DTE</option>
              </select>
            </label>
          </div>
        </div>
        {trades.length === 0 ? (
          <p className="mt-5 text-sm text-slate-400">
            {monitoring ? 'No matching qualifying prints observed yet.' : 'Start monitoring to receive new delayed prints.'}
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="text-xs uppercase text-slate-400">
                <tr>
                  <th className="p-2">Time HKT</th><th className="p-2">Contract</th><th className="p-2">Expiry / DTE</th>
                  <th className="p-2">Price</th><th className="p-2">Contracts</th><th className="p-2">Premium</th>
                  <th className="p-2">Exchange / conditions</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((trade) => (
                  <tr key={trade.id} className="border-t border-slate-700/60">
                    <td className="p-2">{timeInHongKong(trade.traded_at)}</td>
                    <td className="p-2">
                      <span className="font-semibold">{trade.underlying} {money.format(trade.strike)} {trade.option_type.toUpperCase()}</span>
                      <span className="block text-xs text-slate-400">{trade.contract}</span>
                    </td>
                    <td className="p-2">{trade.expiry} / {trade.dte}</td>
                    <td className="p-2">{money.format(trade.price)}</td>
                    <td className="p-2">{trade.contracts.toLocaleString('en-US')}</td>
                    <td className="p-2 font-semibold">{money.format(trade.premium_usd)}</td>
                    <td className="p-2">{trade.exchange_id} / {trade.conditions.join(', ') || 'none reported'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
