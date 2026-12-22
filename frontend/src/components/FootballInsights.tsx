'use client';

import axios from 'axios';
import { useEffect, useState } from 'react';
import { footballApi, type FootballHistory, type FootballMlExperiment } from '@/lib/api';

export default function FootballInsights() {
  const [history, setHistory] = useState<FootballHistory | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [experiment, setExperiment] = useState<FootballMlExperiment | null>(null);
  const [mlError, setMlError] = useState('');
  const [mlLoading, setMlLoading] = useState(true);

  useEffect(() => {
    let active = true;
    footballApi.historicalInsights().then((response) => {
      if (active) setHistory(response.data);
    }).catch((reason: unknown) => {
      if (active) setError(axios.isAxiosError(reason) && typeof reason.response?.data?.error === 'string'
        ? reason.response.data.error : 'Could not load historical football data. Check the backend connection.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    footballApi.historicalMlExperiment().then((response) => {
      if (active) setExperiment(response.data);
    }).catch((reason: unknown) => {
      if (active) setMlError(axios.isAxiosError(reason) && typeof reason.response?.data?.error === 'string'
        ? reason.response.data.error : 'Could not load the historical ML experiment.');
    }).finally(() => {
      if (active) setMlLoading(false);
    });
    return () => { active = false; };
  }, []);

  return (
    <section className="card space-y-4" aria-label="Historical football insights">
      <div>
        <h2 className="text-lg font-semibold">Football: historical corner insights</h2>
        <p className="text-sm text-slate-400">Automatic research · historical sample, not today&apos;s fixtures or live data</p>
      </div>
      {loading && <p className="text-sm text-slate-300">Loading the FootyStats sample...</p>}
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      {history && (() => {
        const data = history.insights;
        const under = data.included ? (100 * data.first_half_under_3_5 / data.included).toFixed(1) : null;
        return (
          <>
            <p className="text-xs text-slate-400">
              {history.season} · {history.source} · imported {new Date(history.fetched_at).toLocaleString()}
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-xl border border-slate-700/70 p-3">
                <h3 className="font-medium">First half: fewer than 3.5 corners</h3>
                <p className="mt-1 text-xl font-semibold">{under === null ? 'Insufficient data' : `${under}%`}</p>
                <p className="text-xs text-slate-400">{data.first_half_under_3_5} of {data.included} included matches</p>
              </div>
              <div className="rounded-xl border border-slate-700/70 p-3">
                <h3 className="font-medium">Second-half corners per team</h3>
                {(['trailing', 'leading', 'level'] as const).map((state) => {
                  const item = data.states[state];
                  return <p key={state} className="mt-1 text-sm text-slate-300">
                    {state[0].toUpperCase() + state.slice(1)} at half-time: {item.average === null ? 'insufficient data' : item.average.toFixed(2)}
                    {' '}<span className="text-xs text-slate-400">({item.team_halves} team-halves)</span>
                  </p>;
                })}
              </div>
            </div>
            <p className="text-xs text-slate-400">
              {data.included} of {data.completed} completed matches included; {data.excluded_missing} excluded for missing fields
              {' '}and {data.excluded_inconsistent} for inconsistent corner totals. {data.matches - data.completed} not completed.
              A match can contribute two team-halves; these observations are not independent.
            </p>
            <p className="text-xs text-slate-400">
              These descriptive figures are not tactical labels, predictions, machine learning or betting advice.
              These totals cover the whole second half, not the 15 minutes after a goal. Odds and profitability are not assessed.
            </p>
          </>
        );
      })()}
      <div className="space-y-2 border-t border-slate-700/70 pt-4">
        <h3 className="font-semibold">Experimental ML: first-half under 3.5</h3>
        {mlLoading && <p className="text-sm text-slate-300">Loading historical model evaluation...</p>}
        {mlError && <p role="alert" className="text-sm text-rose-300">{mlError}</p>}
        {experiment && (() => {
          const model = experiment.experiment;
          return <>
            <p className="text-sm text-slate-300">
              Logistic regression · {model.train_matches} earlier matches trained · {model.test_matches} later matches tested
            </p>
            <p className="text-sm text-slate-300">
              Test Brier score: model {model.model_brier.toFixed(4)} · training-average baseline {model.baseline_brier.toFixed(4)} (lower is better).
            </p>
            <p className="text-xs text-slate-400">
              Test period: {model.test_first.slice(0, 10)} to {model.test_last.slice(0, 10)} UTC.
              {' '}{model.excluded_without_features}{' '}source matches excluded before modelling.
              Features use each team&apos;s previous 3–5 available match totals; results within six hours are excluded.
            </p>
            <p className="text-xs text-slate-400">
              One small historical test is not evidence of an edge. Exclusions based on final results may bias it.
              Provider corrections and historical availability were not verified.
              No current fixtures, odds, team tactics, live recommendations or profit estimates are supplied.
            </p>
          </>;
        })()}
      </div>
    </section>
  );
}
