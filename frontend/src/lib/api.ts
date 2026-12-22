import axios from 'axios';

const resolveApiBase = () => {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  if (typeof window !== 'undefined') {
    const { protocol, hostname } = window.location;
    return `${protocol}//${hostname}:5000/api`;
  }
  return 'http://localhost:5000/api';
};

const api = axios.create({
  baseURL: resolveApiBase(),
  headers: { 'Content-Type': 'application/json' },
});

export const tickerApi = {
  research: (
    symbol: string,
    market: 'us' | 'hk' | 'jp' | 'kr' = 'us',
    period: '1m' | '3m' | '6m' | '1y' | '5y' = '1y',
    interval: '1d' | '1h' | '30m' | '15m' | '5m' | '1wk' = '1d'
  ) => api.get('/ticker/research', { params: { symbol, market, period, interval } }),
};

export const marketApi = {
  getRegime: () => api.get('/market-regime'),
  getIndices: () => api.get('/market/indices'),
  getUsdHkd: () => api.get<{ rate: number; as_of: string; data_source: string }>('/market/usdhkd'),
};

export type OptionContract = {
  contract_symbol: string;
  strike: number;
  bid: number | null;
  ask: number | null;
  last_price: number | null;
  implied_volatility: number | null;
  volume: number | null;
  open_interest: number | null;
};

export type OptionsChain = {
  symbol: string;
  price: number | null;
  realized_vol_20d: number | null;
  trend: 'up' | 'down' | 'mixed';
  history_as_of: string | null;
  expirations: string[];
  expiry: string | null;
  calls: OptionContract[];
  puts: OptionContract[];
  data_source: string;
};

export const optionsApi = {
  getChain: (symbol: string, expiry?: string) =>
    api.get<OptionsChain>('/options/chain', { params: { symbol, ...(expiry ? { expiry } : {}) } }),
};

export type FootballNote = {
  id: number;
  team: string;
  note: string;
  source: string;
  created_at: string;
  tags: string[];
};

export type FootballTag = { id: string; label: string };

export type FootballHistory = {
  source: string;
  season: string;
  fetched_at: string;
  insights: {
    matches: number;
    completed: number;
    excluded_missing: number;
    excluded_inconsistent: number;
    included: number;
    first_half_under_3_5: number;
    states: Record<'trailing' | 'leading' | 'level', { team_halves: number; average: number | null }>;
  };
};

export type FootballMlExperiment = {
  season: string;
  snapshot_time: string;
  experiment: {
    trained_at: string;
    train_matches: number;
    test_matches: number;
    excluded_without_features: number;
    train_first: string;
    train_last: string;
    test_first: string;
    test_last: string;
    baseline_probability: number;
    test_event_rate: number;
    model_brier: number;
    baseline_brier: number;
    model_log_loss: number;
    baseline_log_loss: number;
  };
};

export type HkjcSummary = {
  files: number;
  bets: number;
  inferred_full_wins: number;
  confirmed_losses: number;
  unconfirmed: number;
  unsupported: number;
  duplicates: number;
  conflicts: number;
  stake: string;
  credit: string;
  first_date: string | null;
  last_date: string | null;
  full_time_corner_bets: number;
};

export type HkjcReviewBet = {
  identity: string;
  timestamp: string;
  market: string;
  match: string;
  selection: string;
  confirmed: boolean;
};

export type FootballPrediction = {
  id: number;
  home: string;
  away: string;
  kickoff: string;
  period: 'first_half' | 'full_time';
  direction: 'over' | 'under';
  line: number;
  odds: number;
  reasoning: string;
  created_at: string;
  result_corners: number | null;
  result_recorded_at: string | null;
  note_ids: number[];
};

export const footballApi = {
  historicalInsights: () => api.get<FootballHistory>('/football/history/insights', { timeout: 30000 }),
  historicalMlExperiment: () => api.get<FootballMlExperiment>('/football/history/ml-experiment', { timeout: 30000 }),
  hkjcSummary: () => api.get<HkjcSummary>('/football/hkjc/summary'),
  hkjcReview: () => api.get<{ bets: HkjcReviewBet[] }>('/football/hkjc/review'),
  hkjcConfirmLoss: (identity: string, confirmed: boolean) =>
    api.post('/football/hkjc/confirm-loss', { identity, confirmed }),
  tags: () => api.get<{ tags: FootballTag[] }>('/football/tags'),
  notes: () => api.get<{ notes: FootballNote[] }>('/football/notes'),
  addNote: (data: Pick<FootballNote, 'team' | 'note' | 'source' | 'tags'>) => api.post('/football/notes', data),
  predictions: () => api.get<{ predictions: FootballPrediction[] }>('/football/predictions'),
  addPrediction: (data: Pick<FootballPrediction, 'home' | 'away' | 'kickoff' | 'period' | 'direction' | 'line' | 'odds' | 'reasoning' | 'note_ids'>) =>
    api.post('/football/predictions', data),
  addResult: (id: number, corners: number) => api.post(`/football/predictions/${id}/result`, { corners }),
};

export type WhaleTrade = {
  id: string;
  contract: string;
  underlying: string;
  option_type: 'call' | 'put';
  strike: number;
  expiry: string;
  dte: number;
  traded_at: string;
  price: number;
  contracts: number;
  premium_usd: number;
  exchange_id: number;
  conditions: number[];
};

export type WhaleFlowSnapshot = {
  status: 'idle' | 'connecting' | 'streaming' | 'error';
  error: string | null;
  source: string;
  delay_minutes: number;
  minimum_premium_usd: number;
  started_at: string | null;
  trades: WhaleTrade[];
  dropped_candidates: number;
  reference_failures: number;
  unverified_contracts: number;
  malformed_events: number;
  discarded_rows: number;
};

export const whaleFlowApi = {
  start: () => api.post<WhaleFlowSnapshot>('/whale-flow/start', {}),
  get: () => api.get<WhaleFlowSnapshot>('/whale-flow'),
};
