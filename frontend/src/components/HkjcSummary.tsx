'use client';

import axios from 'axios';
import { useEffect, useState } from 'react';
import { footballApi, type HkjcReviewBet, type HkjcSummary } from '@/lib/api';

export default function HkjcSummaryPanel() {
  const [summary, setSummary] = useState<HkjcSummary | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [review, setReview] = useState<HkjcReviewBet[] | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [reviewLoading, setReviewLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    footballApi.hkjcSummary().then((response) => {
      if (active) setSummary(response.data);
    }).catch((reason: unknown) => {
      if (active) setError(axios.isAxiosError(reason) && typeof reason.response?.data?.error === 'string'
        ? reason.response.data.error : 'Could not read the local betting statements.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  const loadReview = async () => {
    setReviewLoading(true);
    setReview(null);
    setReviewError('');
    try {
      const response = await footballApi.hkjcReview();
      setReview(response.data.bets);
      setReviewError('');
    } catch {
      setReviewError('Could not read the transactions for review.');
    } finally {
      setReviewLoading(false);
    }
  };

  const updateConfirmation = async (bet: HkjcReviewBet) => {
    const confirmed = !bet.confirmed;
    if (confirmed && !window.confirm('Confirm that this specific bet has settled as a loss?')) return;
    setSaving(true);
    setReviewError('');
    try {
      await footballApi.hkjcConfirmLoss(bet.identity, confirmed);
      const [summaryResponse, reviewResponse] = await Promise.all([footballApi.hkjcSummary(), footballApi.hkjcReview()]);
      setSummary(summaryResponse.data);
      setReview(reviewResponse.data.bets);
    } catch {
      setReviewError('Could not update or refresh the confirmation. Refresh and check the statement.');
    } finally {
      setSaving(false);
    }
  };

  const resolved = summary ? summary.inferred_full_wins + summary.confirmed_losses : 0;
  return (
    <section className="card space-y-3" aria-label="Local betting history">
      <h2 className="text-lg font-semibold">Local betting history</h2>
      {loading && <p className="text-sm text-slate-300">Reading local statements...</p>}
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      {summary && (summary.files === 0 ? (
        <p className="text-sm text-slate-300">No local HKJC statements found.</p>
      ) : (
        <>
          <p className="text-sm text-slate-300">
            {summary.bets} recognised football bets · {summary.first_date ?? 'unknown date'} to {summary.last_date ?? 'unknown date'}
          </p>
          <p className="text-sm text-slate-300">
            {summary.inferred_full_wins} full-odds payouts · {summary.confirmed_losses} confirmed losses · {summary.unconfirmed} unconfirmed
          </p>
          <p className="text-sm text-slate-300">
            Indicative win rate among resolved bets: {resolved ? `${(100 * summary.inferred_full_wins / resolved).toFixed(1)}% (${resolved} bets)` : 'unavailable'}
          </p>
          <p className="text-sm text-slate-300">
            Recorded stakes ${summary.stake} · recorded credits ${summary.credit}
            {summary.unconfirmed === 0 && summary.unsupported === 0 && summary.conflicts === 0 && summary.bets > 0
              ? ` · recorded net $${(Number(summary.credit) - Number(summary.stake)).toFixed(2)}` : ''}
          </p>
          <p className="text-xs text-slate-400">
            Full wins are inferred by matching payout to stake × odds, not independently verified.
            No-credit bets remain unconfirmed unless explicitly confirmed. Pending, partial, void or unsupported bets are not counted as wins or losses.
            Transfers are excluded. Export coverage may be incomplete.
          </p>
          <p className="text-xs text-slate-400">
            {summary.duplicates} overlapping records deduplicated · {summary.unsupported} unsupported transactions · {summary.conflicts} conflicts excluded.
            {' '}{summary.full_time_corner_bets} recognised full-time corner bets help identify a research topic; they do not train the current first-half model.
          </p>
          {(summary.unconfirmed > 0 || summary.confirmed_losses > 0) && (
            <details onToggle={(event) => {
              if (event.currentTarget.open) void loadReview();
            }}>
              <summary className="cursor-pointer text-sm text-slate-300">Review no-credit bets (optional)</summary>
              <p className="mt-2 text-xs text-slate-400">
                Only confirm a loss after checking settlement. Other credited or partial payouts cannot be confirmed here.
                Times are shown as recorded in the statement, without a verified time zone.
              </p>
              {reviewError && <p role="alert" className="mt-2 text-xs text-rose-300">{reviewError}</p>}
              {reviewLoading && <p className="mt-2 text-xs text-slate-400">Loading transactions...</p>}
              {review && review.length === 0 && <p className="mt-2 text-xs text-slate-400">No no-credit bets available for review.</p>}
              {review?.map((bet) => (
                <div key={bet.identity} className="mt-2 rounded-lg border border-slate-700/70 p-3 text-sm">
                  <p>{bet.match} · {bet.market} · {bet.selection}</p>
                  <p className="text-xs text-slate-400">{bet.timestamp.replace('T', ' ')} · {bet.confirmed ? 'Confirmed loss' : 'Unconfirmed'}</p>
                  <button className="btn-secondary mt-2 text-xs" disabled={saving} onClick={() => void updateConfirmation(bet)}>
                    {bet.confirmed ? 'Undo confirmation' : 'Confirm settled loss'}
                  </button>
                </div>
              ))}
            </details>
          )}
        </>
      ))}
    </section>
  );
}
