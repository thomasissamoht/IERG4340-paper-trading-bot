# API reference

The local base URL is `http://127.0.0.1:5000/api`. The API has no authentication
and is intended for local use only.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/status/health` | Health check |
| GET | `/status/health/counters` | Runtime request counters |
| GET | `/market/indices` | Available index data |
| GET | `/market/usdhkd` | Latest available Yahoo USD/HKD daily reference; 503 if unavailable |
| GET | `/market-regime` | Heuristic SPY/VIX regime; 503 when data is unavailable |
| GET | `/ticker/research?symbol=AAPL&market=us&period=1y` | Stock research and charts |
| GET | `/options/chain?symbol=AAPL` | US option expirations and underlying trend/volatility context |
| GET | `/options/chain?symbol=AAPL&expiry=YYYY-MM-DD` | Calls and puts for an available expiration |
| GET, POST | `/football/notes` | List or add manually sourced team observations |
| GET, POST | `/football/predictions` | List or record pre-match corner scenarios |
| GET | `/football/tags` | List supported, subjective tactical observation tags |
| GET | `/football/history/insights` | Automatically import once and summarize the historical FootyStats EPL sample |
| GET | `/football/history/ml-experiment` | Train once and evaluate the historical first-half under 3.5 experiment |
| GET | `/football/hkjc/summary` | Summarize locally exported HKJC statements without transmitting them |
| GET | `/football/hkjc/review` | List no-credit bets for optional local review |
| POST | `/football/hkjc/confirm-loss` | Confirm or undo one no-credit loss |
| POST | `/football/predictions/<id>/result` | Record a result once, after the manually entered kickoff |
| POST | `/whale-flow/start` | Start or resume delayed options monitoring; send an `application/json` body such as `{}` |
| GET | `/whale-flow` | Read the in-memory feed and renew its active 45-second lease |

The Options Lab uses Yahoo Finance option quotes. It provides conditional
strategy-fit checks and per-contract expiry arithmetic, not forecasts or
validated trading signals. Quotes may be delayed or incomplete; earnings and
other catalysts are not checked automatically. No orders are placed.

The LEAPS goal calculator runs in the browser. It fetches option chains and
daily ticker history by symbol, plus the public USD/HKD reference; quantities,
strikes, target and calculated portfolio values are not sent to the backend.
Ticker research also supplies available analyst low/mean/high price targets and
revenue growth. The goal screen displays fundamentals and quoted option context
and uses analyst targets as same-day, one-underlying-at-a-time option repricing
illustrations. Target dates are unavailable and no future time decay is modeled.
These fields are not inputs to the probability simulation.
It models long standard contracts using bid-calibrated zero-rate,
zero-dividend European pricing, resampled aligned historical daily returns,
constant FX and expiry settlement into cash. It reports cumulative
sampled-close hit frequencies under historical and zero-log-mean assumptions.
These are not actual probabilities, current account NAV or trading advice.
Quote timestamps, trading-holiday treatment, intraday hits and model risk
remain limitations.

Football journal entries are manually supplied and stored locally without
encryption. The API accepts predictions only before the supplied kickoff, and
results only once after kickoff. The server clock, fixture, odds and result are
not independently verified. Whole and half corner lines are supported; quarter
lines are not. The journal's browser origins default to `http://localhost:3000`
and `http://127.0.0.1:3000`; set `FOOTBALL_ALLOWED_ORIGINS` for other trusted
origins. This restriction is not authentication.

Notes may include a `tags` array containing unique IDs returned by
`/football/tags`. Scenarios may include `note_ids` linking up to 40 previously
recorded tagged notes for either team; links are fixed at creation. Existing
notes and scenarios remain available without tags or links. Observations and
timestamps are not independently verified; journal entries are not used in model training.

The historical insights endpoint downloads the public example season-match
sample on first request and persists selected fields as a fixed local snapshot.
It returns the import time, sample size, excluded missing/inconsistent rows,
first-half under 3.5 count and mean second-half team corners by half-time score
state. Data are descriptive and historical; these are not 15-minute,
per-corner, live, tactical, trained-model or profitability analyses. Provider
or incomplete-response failures return 503. The endpoint sends only the public
sample key and season ID, not journal contents.

The ML experiment fits a regularized logistic regression on earlier matches and
reports Brier score and log loss against a training-rate baseline on later
matches. Features are each team's previous 3–5 usable match first-half totals;
matches within six hours of kickoff are not used as past results. Tied kickoffs
stay on the same side of the time split. Fitted parameters and evaluation are
cached locally by snapshot and model version. Retrospective corrections and
historical availability have not been independently verified. This is a small
exploratory test, not a current prediction, betting signal or profit backtest.
Missing dependencies, insufficient data and import failures return 503.

The HKJC summary reads `.txt` files from the local `hkjc betting history`
directory and returns aggregates only. It supports the observed single-football
bet format; unsupported transactions and conflicting duplicates are counted,
not silently included. A payout equal to stake multiplied by decimal odds is
an inferred full win, not an independently verified settlement. A no-credit
bet is unconfirmed unless explicitly confirmed; partial/other credits remain
unconfirmed. Individual user-confirmed losses are stored in the unencrypted
local football database. Statements and the database are excluded from Git
but accessible to local users; the API is unauthenticated. No account data is
sent to FootyStats or used to train the current match model.

Whale monitoring requires `MASSIVE_API_KEY` in the backend environment and a
Massive options plan with WebSocket access. Start returns 503 when the key is
missing. Provider authentication, subscription and reference failures are
reported in the snapshot without exposing the key. A stopped or interrupted
feed must be started again; it does not backfill history. Results are individual
prints of at least USD 500,000 in standard contract premium, not evidence of
trade direction or intent. Only explicitly verified standard contracts are
included; reference omissions, adjusted contracts, buffering and interruptions
can result in incomplete coverage. The snapshot reports known gaps.

Browser origins on these endpoints are restricted to `http://localhost:3000`
and `http://127.0.0.1:3000` by default. Additional trusted origins can be set
as a comma-separated `WHALE_FLOW_ALLOWED_ORIGINS` backend environment variable.
Requests without an Origin header are permitted for local API clients; this is
not authentication and does not make the API safe to expose.

Market data may be delayed or incomplete; scores are heuristics, not forecasts.
There are no stock screening, watchlist, broker, order, bot, simulated-portfolio,
backtesting, forex or live-broker integration endpoints. Real-account imports
and broker-synced portfolio valuation are not available.
