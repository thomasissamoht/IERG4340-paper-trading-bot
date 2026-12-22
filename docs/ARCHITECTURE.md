# Architecture

The Next.js frontend loads market overview and ticker research from a local Flask
API. The ticker research panel is loaded on demand. The backend obtains market
data from Yahoo Finance.

The optional Whale Activity panel is loaded on demand. An explicit request
starts a backend Massive delayed options WebSocket and a contract-reference
verification worker. A bounded queue and 200-print buffer limit memory; a
client-renewed 45-second lease closes inactive connections. There is no
historical backfill. Failures, unverified contracts and buffer losses are
reported, not treated as complete market coverage.

The running API does not initialize a broker or execute orders. A legacy IBKR
data adapter remains disconnected from the API; it is not an implemented
real-account import. Future account integration needs a separate security design,
including an IBKR Gateway/TWS session configured for Read-Only API access.

Existing data from removed features, including watchlists and saved scanner
presets, is preserved but is not used by the current dashboard. The API has no
authentication and must not be exposed publicly.
