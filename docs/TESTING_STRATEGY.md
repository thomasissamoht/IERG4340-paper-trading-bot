# Testing

Run `python -m unittest discover -s backend\tests -v` and
`npm --prefix frontend run build` from the repository root.

Backend tests mock market data and check that stock screening, watchlist, trading,
broker, simulated portfolio, forex, backtesting and simulated options routes are
unavailable. They also cover ticker research with missing provider fields.

Before any future real-account import, add dedicated read-only connection,
privacy, data isolation, currency conversion and option valuation tests.
