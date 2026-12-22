# Local deployment and safety

Run the backend and frontend as described in the [README](../README.md). The
backend defaults to `127.0.0.1:5000`. `BACKEND_HOST` and `BACKEND_PORT` can
override this, but the API has no authentication. Do not expose it to the internet.

For Whale Activity, install backend requirements in the active virtual
environment and set `MASSIVE_API_KEY` in that backend process before starting
it. Never put the key in frontend variables, source files, URLs or logs.
The feature needs a Massive plan with delayed options WebSocket access. It only
connects after an explicit start and stops after the client lease expires.
If the frontend uses a non-default origin, add that trusted origin to the
comma-separated `WHALE_FLOW_ALLOWED_ORIGINS` environment variable. Origin
checks do not authenticate local clients; keep the API private.

The API does not connect to IBKR or other brokers. The retained legacy IBKR
adapter is not connected to the app and is not a supported real-account import.
Do not connect a live account until a separate read-only import is implemented
and secured. `ib_insync`'s `readonly=True` alone is not a substitute for
enabling Read-Only API in IBKR Gateway/TWS.

Back up `backend/data` before changes; existing watchlists, simulated portfolios
and trade histories are preserved but not displayed.
