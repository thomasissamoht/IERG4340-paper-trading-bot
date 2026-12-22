'use client';

import axios from 'axios';
import { useEffect, useState, type FormEvent } from 'react';
import { footballApi, type FootballNote, type FootballPrediction, type FootballTag } from '@/lib/api';

const errorMessage = (reason: unknown) =>
  axios.isAxiosError(reason) && typeof reason.response?.data?.error === 'string'
    ? reason.response.data.error : 'Could not access the football journal. Check the backend connection.';

function PredictionCard({ prediction, notes, tags, onSaved }: {
  prediction: FootballPrediction;
  notes: FootballNote[];
  tags: FootballTag[];
  onSaved: () => Promise<void>;
}) {
  const [corners, setCorners] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const addResult = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const count = Number(corners);
    if (!corners.trim() || !Number.isInteger(count) || count < 0 || count > 200) {
      setError('Enter a whole number between 0 and 200.');
      return;
    }
    if (!window.confirm('Save this manual result? Results cannot be edited in this prototype.')) return;
    setSaving(true);
    setError('');
    try {
      await footballApi.addResult(prediction.id, count);
      await onSaved();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const result = prediction.result_corners;
  const outcome = result == null ? null : result === prediction.line ? 'Push'
    : (prediction.direction === 'over' ? result > prediction.line : result < prediction.line) ? 'Correct' : 'Incorrect';

  return (
    <article className="rounded-xl border border-slate-700/70 bg-slate-950/25 p-4 text-sm">
      <h4 className="font-semibold">{prediction.home} vs {prediction.away}</h4>
      <p className="mt-1 text-slate-300">
        Kickoff {new Date(prediction.kickoff).toLocaleString()} · {prediction.period === 'first_half' ? 'First-half' : 'Full-time'} corners
        {' · '}{prediction.direction} {prediction.line} at decimal odds {prediction.odds}
      </p>
      <p className="mt-2 whitespace-pre-wrap text-slate-200">{prediction.reasoning}</p>
      <p className="mt-2 text-xs text-slate-400">Recorded {new Date(prediction.created_at).toLocaleString()}</p>
      {prediction.note_ids.length > 0 && (
        <div className="mt-2 text-xs text-slate-300">
          <p>Observations linked when recorded:</p>
          <ul className="mt-1 space-y-1">
            {prediction.note_ids.map((id) => {
              const item = notes.find((entry) => entry.id === id);
              return <li key={id}>{item
                ? `${item.team}: ${item.note} (${item.tags.map((tag) => tags.find((value) => value.id === tag)?.label || tag).join(', ')})`
                : `Observation #${id} unavailable`}</li>;
            })}
          </ul>
        </div>
      )}
      {result == null ? (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => void addResult(event)}>
          <label className="text-xs text-slate-300">
            Manually recorded {prediction.period === 'first_half' ? 'first-half' : 'full-time'} total corners
            <input className="input-modern mt-1" type="number" min="0" max="200" step="1" value={corners}
              onChange={(event) => setCorners(event.target.value)} required />
          </label>
          <button type="submit" className="btn-secondary text-sm" disabled={saving}>{saving ? 'Saving...' : 'Save result'}</button>
        </form>
      ) : (
        <p className="mt-3 text-slate-200">Manual result: {result} corners · {outcome}
          <span className="block text-xs text-slate-400">Recorded {prediction.result_recorded_at ? new Date(prediction.result_recorded_at).toLocaleString() : 'at unknown time'}</span>
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-rose-300">{error}</p>}
    </article>
  );
}

export default function FootballJournal() {
  const [notes, setNotes] = useState<FootballNote[]>([]);
  const [predictions, setPredictions] = useState<FootballPrediction[]>([]);
  const [tags, setTags] = useState<FootballTag[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedNotes, setSelectedNotes] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingNote, setSavingNote] = useState(false);
  const [savingPrediction, setSavingPrediction] = useState(false);
  const [team, setTeam] = useState('');
  const [note, setNote] = useState('');
  const [source, setSource] = useState('');
  const [home, setHome] = useState('');
  const [away, setAway] = useState('');
  const [kickoff, setKickoff] = useState('');
  const [period, setPeriod] = useState<'first_half' | 'full_time'>('first_half');
  const [direction, setDirection] = useState<'over' | 'under'>('under');
  const [line, setLine] = useState('');
  const [odds, setOdds] = useState('');
  const [reasoning, setReasoning] = useState('');

  const load = async () => {
    const [noteResponse, predictionResponse, tagResponse] = await Promise.all([footballApi.notes(), footballApi.predictions(), footballApi.tags()]);
    setNotes(noteResponse.data.notes);
    setPredictions(predictionResponse.data.predictions);
    setTags(tagResponse.data.tags);
    setError('');
  };

  useEffect(() => {
    void load().catch((reason) => setError(errorMessage(reason))).finally(() => setLoading(false));
  }, []);

  const addNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSavingNote(true);
    setError('');
    try {
      await footballApi.addNote({ team, note, source, tags: selectedTags });
      setNote('');
      setSource('');
      setSelectedTags([]);
      await load();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSavingNote(false);
    }
  };

  const addPrediction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const kickoffDate = new Date(kickoff);
    if (!kickoff || !Number.isFinite(kickoffDate.getTime()) || !line.trim() || !odds.trim()) {
      setError('Enter a valid kickoff, corner line and decimal odds.');
      return;
    }
    setSavingPrediction(true);
    setError('');
    try {
      await footballApi.addPrediction({ home, away, kickoff: kickoffDate.toISOString(), period, direction, line: Number(line), odds: Number(odds), reasoning, note_ids: selectedNotes });
      setReasoning('');
      setSelectedNotes([]);
      await load();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSavingPrediction(false);
    }
  };

  const relevantNotes = notes.filter((item) =>
    item.tags.length > 0 && [home.trim().toLowerCase(), away.trim().toLowerCase()].includes(item.team.toLowerCase())
  );
  const completed = predictions.filter((item) => item.result_corners != null);
  const matchKeys = new Set(completed.map((item) =>
    JSON.stringify([item.home.trim().toLowerCase(), item.away.trim().toLowerCase(), item.kickoff])
  ));
  const taggedCompleted = completed.filter((item) => item.note_ids.length > 0);
  const firstHalfCompleted = completed.filter((item) => item.period === 'first_half').length;
  const kickoffTimes = completed.map((item) => Date.parse(item.kickoff)).filter(Number.isFinite).sort((a, b) => a - b);

  return (
    <div className="space-y-5">
      <section className="card">
        <h2 className="text-2xl font-bold">Football Scenario Journal</h2>
        <p className="mt-2 text-sm text-slate-300">
          Manual English Premier League notes and pre-match corner scenarios. No fixtures, results or odds are verified
          automatically, and no bets are placed. Observations are opinions, not proven team traits.
        </p>
        <p className="mt-2 text-xs text-slate-400">
          Stored unencrypted in the local backend SQLite database. Entries and results cannot be edited or deleted
          in this prototype. Timestamps use the server clock and are not independently verified.
        </p>
        {loading && <p role="status" className="mt-3 text-sm text-slate-300">Loading journal...</p>}
        {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
      </section>

      <section className="card space-y-3">
        <h3 className="text-lg font-semibold">Data for future modelling</h3>
        <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <p>Recorded scenarios: <strong>{predictions.length}</strong></p>
          <p>With a manually entered result: <strong>{completed.length}</strong></p>
          <p>Completed scenarios with linked tags: <strong>{taggedCompleted.length}</strong></p>
          <p>Distinct recorded fixtures with results: <strong>{matchKeys.size}</strong></p>
          <p>First-half / full-time results: <strong>{firstHalfCompleted} / {completed.length - firstHalfCompleted}</strong></p>
          <p>Completed without linked tags: <strong>{completed.length - taggedCompleted.length}</strong></p>
        </div>
        <p className="text-xs text-slate-400">
          Completed fixture date range: {kickoffTimes.length
            ? `${new Date(kickoffTimes[0]).toLocaleDateString()} – ${new Date(kickoffTimes[kickoffTimes.length - 1]).toLocaleDateString()}`
            : 'No results recorded'}.
        </p>
        <p className="text-xs text-slate-400">
          Fixture counts use the entered team names and kickoff; aliases or duplicate entries may distort them.
          Several scenarios for one fixture are not independent matches. Lines and odds are manually entered, not verified.
          User-selected scenarios can be biased and do not represent all matches.
          Event-by-event goal and corner times, historical coverage and an independent time-split test are not available.
          These counts do not establish that the data is sufficient or that a model has an edge. No model is trained.
        </p>
      </section>

      <section className="card space-y-4">
        <h3 className="text-lg font-semibold">Team observations</h3>
        <form className="space-y-3" onSubmit={(event) => void addNote(event)}>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-xs text-slate-300">Team
              <input className="input-modern mt-1" maxLength={80} value={team} onChange={(event) => setTeam(event.target.value)} required />
            </label>
            <label className="text-xs text-slate-300">Source or basis
              <input className="input-modern mt-1" maxLength={300} value={source} onChange={(event) => setSource(event.target.value)} placeholder="e.g. personal observation" required />
            </label>
          </div>
          <label className="block text-xs text-slate-300">Observation or tactical hypothesis
            <textarea className="input-modern mt-1" maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} required />
          </label>
          <fieldset>
            <legend className="text-xs text-slate-300">Optional tactical tags (your interpretation, not verified facts)</legend>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
              {tags.map((tag) => (
                <label key={tag.id} className="inline-flex items-center gap-2 text-xs text-slate-300">
                  <input type="checkbox" checked={selectedTags.includes(tag.id)} onChange={(event) =>
                    setSelectedTags((current) => event.target.checked
                      ? [...current, tag.id] : current.filter((value) => value !== tag.id))} />
                  {tag.label}
                </label>
              ))}
            </div>
          </fieldset>
          <button className="btn-primary disabled:opacity-50" type="submit" disabled={savingNote || loading}>{savingNote ? 'Saving...' : 'Save observation'}</button>
        </form>
        {notes.length === 0 ? <p className="text-sm text-slate-400">No observations recorded.</p> : (
          <div className="space-y-2">{notes.map((item) => (
            <article key={item.id} className="rounded-xl border border-slate-700/70 bg-slate-950/25 p-3 text-sm">
              <p className="font-semibold">{item.team}</p>
              <p className="mt-1 whitespace-pre-wrap">{item.note}</p>
              {item.tags.length > 0 && <p className="mt-1 text-xs text-cyan-200">
                Tags: {item.tags.map((tag) => tags.find((value) => value.id === tag)?.label || tag).join(', ')}
              </p>}
              <p className="mt-2 text-xs text-slate-400">Source: {item.source} · recorded {new Date(item.created_at).toLocaleString()}</p>
            </article>
          ))}</div>
        )}
      </section>

      <section className="card space-y-4">
        <h3 className="text-lg font-semibold">Pre-match corner scenarios</h3>
        <form className="space-y-3" onSubmit={(event) => void addPrediction(event)}>
          <div className="grid gap-3 md:grid-cols-3">
            <label className="text-xs text-slate-300">Home team
              <input className="input-modern mt-1" maxLength={80} value={home} onChange={(event) => { setHome(event.target.value); setSelectedNotes([]); }} required />
            </label>
            <label className="text-xs text-slate-300">Away team
              <input className="input-modern mt-1" maxLength={80} value={away} onChange={(event) => { setAway(event.target.value); setSelectedNotes([]); }} required />
            </label>
            <label className="text-xs text-slate-300">Kickoff (your device time zone)
              <input className="input-modern mt-1" type="datetime-local" value={kickoff} onChange={(event) => setKickoff(event.target.value)} required />
            </label>
            <label className="text-xs text-slate-300">Period
              <select className="input-modern mt-1" value={period} onChange={(event) => setPeriod(event.target.value === 'full_time' ? 'full_time' : 'first_half')}>
                <option value="first_half">First half</option><option value="full_time">Full time</option>
              </select>
            </label>
            <label className="text-xs text-slate-300">Direction
              <select className="input-modern mt-1" value={direction} onChange={(event) => setDirection(event.target.value === 'over' ? 'over' : 'under')}>
                <option value="under">Under</option><option value="over">Over</option>
              </select>
            </label>
            <label className="text-xs text-slate-300">Corner line (whole or half)
              <input className="input-modern mt-1" type="number" min="0" max="100" step="0.5" value={line} onChange={(event) => setLine(event.target.value)} required />
            </label>
            <label className="text-xs text-slate-300">Decimal odds at prediction
              <input className="input-modern mt-1" type="number" min="1.01" max="1000" step="any" value={odds} onChange={(event) => setOdds(event.target.value)} required />
            </label>
          </div>
          <label className="block text-xs text-slate-300">Scenario, reasoning and possible counterarguments
            <textarea className="input-modern mt-1" maxLength={2000} value={reasoning} onChange={(event) => setReasoning(event.target.value)} required />
          </label>
          <fieldset>
            <legend className="text-xs text-slate-300">Link existing tagged observations for these teams (optional, up to 40)</legend>
            <p className="mt-1 text-xs text-slate-400">Team names must match the notes. Links are fixed when the scenario is recorded.</p>
            {relevantNotes.length === 0 ? <p className="mt-2 text-xs text-slate-400">No matching tagged observations.</p> : (
              <div className="mt-2 space-y-2">
                {relevantNotes.map((item) => (
                  <label key={item.id} className="flex items-start gap-2 text-xs text-slate-300">
                    <input type="checkbox" checked={selectedNotes.includes(item.id)}
                      disabled={!selectedNotes.includes(item.id) && selectedNotes.length >= 40}
                      onChange={(event) => setSelectedNotes((current) => event.target.checked
                        ? [...current, item.id] : current.filter((id) => id !== item.id))} />
                    <span>{item.team}: {item.note} — {item.tags.map((tag) => tags.find((value) => value.id === tag)?.label || tag).join(', ')}
                      {' · '}{new Date(item.created_at).toLocaleString()}</span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <button className="btn-primary disabled:opacity-50" type="submit" disabled={savingPrediction || loading}>{savingPrediction ? 'Saving...' : 'Record prediction'}</button>
        </form>
        <p className="text-xs text-slate-400">Only future kickoffs are accepted. Quarter-corner lines and live bets are not supported.</p>
        {predictions.length === 0 ? <p className="text-sm text-slate-400">No scenarios recorded.</p> : (
          <div className="space-y-3">{predictions.map((item) => (
            <PredictionCard key={item.id} prediction={item} notes={notes} tags={tags} onSaved={load} />
          ))}</div>
        )}
      </section>
    </div>
  );
}
