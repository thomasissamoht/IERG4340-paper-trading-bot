
'use client';
export default PortfolioChart;

import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';

// Simple skeleton loader for charts
function ChartSkeleton() {
  return (
    <div className="card animate-pulse flex flex-col items-center justify-center h-[300px] bg-slate-800/40">
      <div className="w-3/4 h-6 bg-slate-700 rounded mb-4" />
      <div className="w-full h-40 bg-slate-700 rounded" />
    </div>
  );
}


function PortfolioChart({ history, source, snapshotTimestamp }) {
  // Show skeleton if history is undefined (still loading)
  if (history === undefined) {
    return <ChartSkeleton />;
  }
  if (!history || history.length === 0) {
    return <div className="card text-center text-slate-300">No portfolio history available yet.</div>;
  }

  const normalizedSource = String(source || 'ibkr').toLowerCase();
  let sourceLabel = 'Unknown source';
  if (normalizedSource === 'live_broker') {
    sourceLabel = 'IBKR live broker (positions-based)';
  } else if (normalizedSource.includes('snapshot')) {
    sourceLabel = 'Cached IBKR snapshot (fallback)';
  } else if (normalizedSource === 'ibkr') {
    sourceLabel = 'IBKR broker (positions-based)';
  } else {
    sourceLabel = `Source: ${normalizedSource.toUpperCase()}`;
  }

  const sourceTimeLabel = snapshotTimestamp
    ? `Data time: ${new Date(snapshotTimestamp).toLocaleString()}`
    : 'Data time: unavailable';

  const start = Number(history[0]?.cumulative_pnl ?? 0);
  const end = Number(history[history.length - 1]?.cumulative_pnl ?? 0);
  const hasCumulativeValues = history.some((point) => Number(point?.cumulative_pnl ?? 0) !== 0);
  const isUp = end >= start;
  const cumulativeColor = isUp ? '#22e07a' : '#ff5f74';
  const trendLabel = isUp ? 'Uptrend' : 'Drawdown';

  const dailyValues = history.map((d) => Number(d?.daily_pnl ?? 0));
  const hasDailyValues = dailyValues.some((value) => value !== 0);
  const dailyMin = Math.min(...dailyValues);
  const dailyMax = Math.max(...dailyValues);
  const rawOffset =
    dailyMax <= 0
      ? 0
      : dailyMin >= 0
        ? 1
        : dailyMax / (dailyMax - dailyMin);
  const zeroOffset = Math.max(0, Math.min(1, rawOffset));

  return (
    <div className="grid grid-cols-1 gap-6">
      {/* Cumulative P&L Chart */}
      <div className="card">
        <div className="flex items-center justify-between gap-3 mb-1">
          <h2 className="text-xl md:text-2xl font-bold">Cumulative P&L</h2>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="rounded-full px-3 py-1 text-xs font-semibold border text-cyan-200 border-cyan-400/50 bg-cyan-900/30">
              {sourceLabel}
            </span>
            <span className="rounded-full px-3 py-1 text-xs font-semibold border text-slate-200 border-slate-500/50 bg-slate-800/40">
              {sourceTimeLabel}
            </span>
            <span className={`rounded-full px-3 py-1 text-xs font-semibold border ${isUp ? 'text-profit border-emerald-400/50 bg-emerald-900/35' : 'text-loss border-rose-400/50 bg-rose-900/35'}`}>
              {trendLabel} ({isUp ? '+' : ''}${(end - start).toFixed(2)})
            </span>
          </div>
        </div>
        <p className="text-sm text-slate-300 mb-4">
          Last 30 trading days from broker account and position marks
        </p>
        <p className="text-xs text-slate-400 mb-4">
          History begins on the first recorded open lot for each holding, so unrealized P&L only appears after you actually own the shares.
        </p>
        {hasCumulativeValues ? (
          <ResponsiveContainer width="100%" height={300}>
            <LineChart data={history}>
              <CartesianGrid strokeDasharray="4 4" stroke="#29394f" />
              <XAxis dataKey="date" stroke="#9aabc0" />
              <YAxis stroke="#9aabc0" />
              <Tooltip
                contentStyle={{ backgroundColor: '#101a29', border: '1px solid #29394f', borderRadius: 10 }}
                formatter={(value: any) => `$${value?.toFixed(2)}`}
              />
              <Legend />
              <Line
                type="monotone"
                dataKey="cumulative_pnl"
                stroke={cumulativeColor}
                strokeWidth={2.5}
                dot={{ r: 2, fill: cumulativeColor }}
                name="Cumulative P&L"
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex h-44 flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/80 bg-slate-950/20 px-6 text-center">
            <p className="font-medium text-slate-200">No portfolio movement yet</p>
            <p className="mt-1 max-w-md text-sm text-slate-400">Cumulative performance will appear here once trades or position marks create P&amp;L.</p>
          </div>
        )}
      </div>

      {/* Daily P&L Chart */}
      <div className="card">
        <h2 className="text-xl md:text-2xl font-bold mb-1">Daily P&L</h2>
        <p className="text-sm text-slate-300 mb-4">Day-by-day mark-to-market outcome, not a synthetic trade log</p>
        {hasDailyValues ? (
          <ResponsiveContainer width="100%" height={250}>
            <LineChart data={history}>
              <defs>
                <linearGradient id="dailyPnLZeroSplit" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#45d6a0" />
                  <stop offset={`${zeroOffset * 100}%`} stopColor="#45d6a0" />
                  <stop offset={`${zeroOffset * 100}%`} stopColor="#ff7185" />
                  <stop offset="100%" stopColor="#ff7185" />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="4 4" stroke="#29394f" />
              <XAxis dataKey="date" stroke="#9aabc0" />
              <YAxis stroke="#9aabc0" />
              <Tooltip
                contentStyle={{ backgroundColor: '#101a29', border: '1px solid #29394f', borderRadius: 10 }}
                formatter={(value: any) => `$${value?.toFixed(2)}`}
              />
              <Line
                type="monotone"
                dataKey="daily_pnl"
                stroke="url(#dailyPnLZeroSplit)"
                strokeWidth={2.2}
                dot={{ r: 2, fill: '#d9f2f6' }}
                name="Daily P&L"
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex h-40 flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/80 bg-slate-950/20 px-6 text-center">
            <p className="font-medium text-slate-200">No daily P&amp;L recorded</p>
            <p className="mt-1 text-sm text-slate-400">Daily changes will be plotted as account activity is recorded.</p>
          </div>
        )}
      </div>
    </div>
  );
}
