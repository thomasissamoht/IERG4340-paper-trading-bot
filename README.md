# Market Research Dashboard

A local dashboard for market overview and ticker research. Market data
comes from Yahoo Finance and may be delayed, incomplete or unavailable. Heuristic
scores are not predictions or financial advice.

## Recent updates

- Added Options Lab, LEAPS position tracking, and an HKD LEAPS value goal with
  illustrative scenarios, analyst context and exploratory simulations.
- Added delayed options trade monitoring, automatic historical football corner
  insights and an experimental first-half-corners model.
- Added local HKJC statement summaries and an in-app Tuesday export reminder;
  personal statements and the local database are excluded from Git.
- Reworked the app as a local research dashboard. Broker execution, trading
  bots, the previous demo portfolio and backtesting interfaces were removed.

The optional Whale Activity tab monitors individual reported US options trades
with at least $500,000 in premium using delayed Massive data. These are trade
prints, not orders: call/put does not identify a buyer, seller, opening or
closing trade, or the trader's intent.

The Options Lab compares long calls, long puts and covered calls against a
user-selected directional view using Yahoo Finance option quotes and a simple
20/50-day trend and volatility screen. It is an unvalidated research prototype,
not a forecast or trading recommendation. Quotes may be delayed or incomplete;
earnings are not checked automatically, and the app does not place orders.

The LEAPS tab lets you manually enter long US call and put positions and
calculate indicative P&L at the reported bid and hypothetical expiry outcomes.
Positions are stored unencrypted in the current browser's local storage; anyone
using that browser may be able to read them. Only ticker and expiration are sent
to the backend to load quotes. Standard 100-share contracts must be verified
by the user; quote timestamps, Greeks and adjusted-contract checks are unavailable.

The home page includes an options-only LEAPS goal (default HK$1 million), not
the NAV of the full account. It reads positions and the configurable goal from
unencrypted browser storage, requests only tickers/expirations and public market
data, and calculates locally. It uses reported option bids and a Yahoo USD/HKD
daily reference. Same-day hypothetical single-underlying thresholds hold other
underlyings, volatility and FX fixed.

Company and analyst context includes available forward P/E, forward EPS,
revenue growth, analyst opinions and price targets, alongside option bid/ask,
quoted implied volatility and realized volatility. Analyst low/mean/high targets
are used as hypothetical same-day single-stock repricing scenarios, not future
forecasts: other stocks stay at their bids and option volatility and FX remain
fixed. Target dates and field timestamps are unavailable; time decay to a
future target date is not modeled. Missing fields are shown as unavailable.
These fundamentals and analyst estimates do not change the probability model.

The three year-end probabilities are exploratory Monte Carlo estimates of
whether the goal is reached at any sampled daily close, not forecasts or
guarantees. They resample aligned daily log-return vectors from up to one year
of history, comparing historical mean returns with zero mean log returns. The
option model is European, with zero interest/dividends and fixed volatility
calibrated to the reported bid. Expiring options are sold at intrinsic value
and proceeds retained as USD cash; there are no new deposits or reinvestment.
FX is held constant. Simulated US weekdays include market holidays, intraday
hits are missed, and early exercise, volatility/FX changes, fees and taxes
are ignored. Quote timestamps are unavailable and data can be stale. Missing,
inconsistent or uncalibratable quotes and insufficient daily history prevent
the estimate. Sampling intervals do not reflect model uncertainty.

The home page and Football tab automatically show descriptive corner statistics
from the FootyStats public 2025/26 English Premier League sample. On first load,
the backend downloads one season-match response and stores the selected fields
locally in `backend\data\football_journal.sqlite3`; subsequent loads use that
fixed historical snapshot. Missing or inconsistent rows are excluded and counted.
Second-half team averages are grouped by the half-time score, not by the moment
of a goal. This is not live data, individual-corner analysis, a betting
recommendation or a profitability backtest. The provider's historical data
terms should be checked before wider use.

An experimental logistic-regression model trains automatically on this sample
to study first-half under 3.5 corners. Its features are each team's previous
3–5 available match totals, excluding results within six hours of kickoff.
Earlier matches train the model; later matches test it against a training-period
average baseline. The fitted parameters and evaluation are stored locally with
the historical snapshot. A single small test is not evidence of betting edge,
and historical data corrections and point-in-time availability are unverified.
There are no current-fixture predictions or odds-based profit estimates.

The home and Football tabs read Chinese-language HKJC account-statement `.txt`
exports from `hkjc betting history\` in the repository root. Files and the
local database are excluded from Git, but are **not encrypted**. The local,
unauthenticated backend exposes financial data to local clients, including
individual bets when the optional review is opened;
keep it private and do not expose it to the network. The app does not connect
to HKJC or send statements to FootyStats. Refresh the page after exporting.
Overlapping records are deduplicated; conflicts and unsupported records are
reported. A full win is inferred only when the recorded credit equals stake
times odds; no-credit bets are unconfirmed unless individually confirmed.
Other payouts, including partial settlements, are not treated as wins or
losses. Coverage is limited to the exported files, not necessarily all bets.
Previously confirmed losses are stored locally in the football database.
The optional no-credit review lets you confirm or undo an individual loss;
it cannot classify partial or other credited settlements.
The history identifies research interests but is not used to fit the current
model: personal bet selection and settlement data are not an unbiased match
dataset. Each Tuesday, a reminder appears in the app using device local time
while the page is open; it does not send notifications when closed.

The optional Football Journal is a manual English Premier League research diary: record
dated team observations and pre-match first-half or full-time corner scenarios,
then enter results yourself. Fixtures, odds, results and timestamps are not
independently verified. It does not make predictions or place bets. Journal entries are stored unencrypted in
`backend\data\football_journal.sqlite3` and cannot currently be edited or
deleted in the app; back up this private file separately if needed. Entries
are excluded from Git. Keep the unauthenticated backend local.
Optional tactical tags describe the user's interpretations, not verified team
traits. New scenarios can link previously recorded tagged observations; the
data summary counts completed scenarios and fixtures without claiming a model
is ready. The manual journal itself is not used to train the model. There is
no event-level history or automated betting signal.

The app does not connect to a broker, place orders, or run trading bots. The
Options Lab only filters a user-selected thesis; it does not forecast direction
or recommend execution. Real-account import, broker-synced portfolio valuation, and options
backtesting are **not implemented yet**.

## Run locally (Windows)

In one PowerShell terminal:

With Python 3.11 installed:

```powershell
cd backend
py -3.11 -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:MASSIVE_API_KEY = "your-key" # Optional; set privately in this terminal
python api\app.py
```

In another terminal:

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`. The backend listens on `127.0.0.1:5000` by default.
Set `NEXT_PUBLIC_API_URL` in `frontend\.env.local` if the backend URL differs.

Whale Activity requires a Massive subscription that includes the delayed
options trades WebSocket (for example, Options Developer). Set the API key only
in the backend process environment; do not put it in frontend configuration or
commit it. Install the requirements again in your virtual environment after an
update. Start monitoring from the tab; there is no automatic connection or
historical backfill. Polling stops when the tab is inactive or hidden, and the
backend closes the feed after approximately 45 seconds without a renewal.

The feed is 15 minutes delayed and not exhaustive. Only contracts explicitly
verified as standard 100-share contracts are displayed; contracts with missing
or ambiguous reference metadata, adjusted contracts, interrupted data and
overflow can be missed. The tab reports known gaps and retains at most 200
prints. Premium is trade price × contracts × 100, in US dollars. DTE means
calendar days from the trade date in US Eastern time.

Existing watchlists, configuration, trade history and simulated portfolio files
are left untouched, but are no longer displayed. Saved scanner presets in the
browser are also left untouched. Back up this data before modifying it.

The API has no authentication. Keep it local; do not expose it or connect a live
brokerage account. See [deployment guidance](docs/DEPLOYMENT.md) and the
[API reference](docs/API.md).

## Checks

```powershell
python -m unittest discover -s backend\tests -v
npm --prefix frontend run build
node --test frontend\tests\leaps.test.mjs # Node.js 22.18+ with TypeScript stripping
```
