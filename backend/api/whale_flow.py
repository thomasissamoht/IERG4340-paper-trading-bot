"""On-demand, delayed options trade monitoring from Massive."""

import json
import logging
import math
import os
import queue
import re
import threading
import time
from collections import OrderedDict, deque
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote

import pytz
import requests
import websocket

MIN_PREMIUM = Decimal("500000")
LEASE_SECONDS = 45
OPTION_SYMBOL = re.compile(r"^O:([A-Z0-9.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$")
EASTERN = pytz.timezone("America/New_York")
logger = logging.getLogger(__name__)


def parse_candidate(event: dict[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
    """Parse a possible standard-contract trade; return an error for malformed data."""
    symbol = event.get("sym")
    match = OPTION_SYMBOL.fullmatch(symbol) if isinstance(symbol, str) else None
    size, timestamp, sequence = event.get("s"), event.get("t"), event.get("q")
    if (
        not match
        or not isinstance(size, int) or isinstance(size, bool)
        or not isinstance(timestamp, int) or isinstance(timestamp, bool)
        or not isinstance(sequence, int) or isinstance(sequence, bool)
    ):
        return None, "malformed"
    if size <= 0 or timestamp <= 0 or sequence < 0:
        return None, "malformed"
    try:
        price = Decimal(str(event.get("p")))
        if not price.is_finite() or price <= 0:
            return None, "malformed"
        premium = price * size * 100
        if not math.isfinite(float(price)) or not math.isfinite(float(premium)):
            return None, "malformed"
        expiry = date(2000 + int(match[2]), int(match[3]), int(match[4]))
        traded_at = datetime.fromtimestamp(timestamp / 1000, tz=timezone.utc)
    except (InvalidOperation, ValueError, OverflowError, OSError):
        return None, "malformed"

    dte = (expiry - traded_at.astimezone(EASTERN).date()).days
    if dte < 0:
        return None, "malformed"
    if premium < MIN_PREMIUM:
        return None, None
    conditions = event.get("c", [])
    if not isinstance(conditions, list) or not all(type(item) is int for item in conditions):
        return None, "malformed"
    exchange = event.get("x")
    if type(exchange) is not int:
        return None, "malformed"
    return {
        "id": f"{symbol}:{sequence}",
        "contract": symbol,
        "underlying": match[1],
        "option_type": "call" if match[5] == "C" else "put",
        "strike": int(match[6]) / 1000,
        "expiry": expiry.isoformat(),
        "dte": dte,
        "traded_at": traded_at.isoformat(),
        "price": float(price),
        "contracts": size,
        "premium_usd": float(premium),
        "exchange_id": exchange,
        "conditions": conditions,
    }, None


def is_standard_contract(payload: Any) -> bool:
    """Only accept contracts whose current reference data verifies standard terms."""
    if not isinstance(payload, dict) or not isinstance(payload.get("results"), dict):
        raise ValueError("Invalid contract reference response")
    contract = payload["results"]
    return (
        contract.get("type") == "standard"
        and contract.get("shares_per_contract") == 100
        and not contract.get("additional_underlyings")
        and contract.get("correction", 0) == 0
    )


class WhaleFlow:
    """Collect a bounded feed only while a client renews its monitoring lease."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._thread: threading.Thread | None = None
        self._deadline = 0.0
        self._session = 0
        self._status = "idle"
        self._error: str | None = None
        self._started_at: str | None = None
        self._rows: deque[dict[str, Any]] = deque(maxlen=200)
        self._dropped_candidates = 0
        self._reference_failures = 0
        self._unverified_contracts = 0
        self._malformed_events = 0
        self._discarded_rows = 0

    def start(self) -> dict[str, Any]:
        key = os.getenv("MASSIVE_API_KEY", "").strip()
        if not key:
            raise ValueError("Set MASSIVE_API_KEY on the backend before starting monitoring.")
        with self._lock:
            now = time.monotonic()
            running = (
                self._thread is not None
                and self._thread.is_alive()
                and now < self._deadline
                and self._status in {"connecting", "streaming"}
            )
            self._deadline = now + LEASE_SECONDS
            if not running:
                self._session += 1
                session = self._session
                self._rows.clear()
                self._status = "connecting"
                self._error = None
                self._started_at = None
                self._dropped_candidates = 0
                self._reference_failures = 0
                self._unverified_contracts = 0
                self._malformed_events = 0
                self._discarded_rows = 0
                self._thread = threading.Thread(target=self._run, args=(session, key), daemon=True)
                self._thread.start()
            return self._snapshot_locked()

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            if self._thread is not None and self._thread.is_alive() and time.monotonic() < self._deadline:
                self._deadline = time.monotonic() + LEASE_SECONDS
            return self._snapshot_locked()

    def _snapshot_locked(self) -> dict[str, Any]:
        return {
            "status": self._status,
            "error": self._error,
            "source": "Massive delayed options trades",
            "delay_minutes": 15,
            "minimum_premium_usd": int(MIN_PREMIUM),
            "started_at": self._started_at,
            "trades": list(reversed(self._rows)),
            "dropped_candidates": self._dropped_candidates,
            "reference_failures": self._reference_failures,
            "unverified_contracts": self._unverified_contracts,
            "malformed_events": self._malformed_events,
            "discarded_rows": self._discarded_rows,
        }

    def _active(self, session: int) -> bool:
        with self._lock:
            return session == self._session and time.monotonic() < self._deadline

    def _set_error(self, session: int, message: str) -> None:
        with self._lock:
            if session == self._session:
                self._status = "error"
                self._error = message

    def _mark_streaming(self, session: int) -> None:
        with self._lock:
            if session == self._session:
                self._status = "streaming"
                if self._started_at is None:
                    self._started_at = datetime.now(timezone.utc).isoformat()

    def _run(self, session: int, key: str) -> None:
        candidates: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=1000)
        stop = threading.Event()
        worker = threading.Thread(target=self._verify_candidates, args=(session, key, candidates, stop), daemon=True)
        worker.start()
        connection = None
        seen: OrderedDict[str, None] = OrderedDict()
        authenticated = False
        subscribed = False
        handshake_deadline = time.monotonic() + 15
        try:
            connection = websocket.create_connection("wss://delayed.massive.com/options", timeout=5)
            connection.settimeout(1)
            connection.send(json.dumps({"action": "auth", "params": key}))
            while self._active(session):
                if not subscribed and time.monotonic() >= handshake_deadline:
                    self._set_error(session, "Massive did not confirm the subscription. Check your API plan.")
                    break
                try:
                    raw = connection.recv()
                except websocket.WebSocketTimeoutException:
                    continue
                if not raw:
                    self._set_error(session, "Massive closed the connection. Restart monitoring to reconnect.")
                    break
                try:
                    events = json.loads(raw)
                except (ValueError, TypeError):
                    self._set_error(session, "Massive returned an invalid feed message.")
                    break
                if not isinstance(events, list):
                    self._set_error(session, "Massive returned an unexpected feed message.")
                    break
                for event in events:
                    if not isinstance(event, dict):
                        with self._lock:
                            if session == self._session:
                                self._malformed_events += 1
                        continue
                    if event.get("ev") == "status":
                        status = str(event.get("status", ""))
                        if status == "auth_success" and not authenticated:
                            authenticated = True
                            connection.send(json.dumps({"action": "subscribe", "params": "T.*"}))
                        elif status == "success" and authenticated and "subscribed" in str(event.get("message", "")).lower():
                            subscribed = True
                            self._mark_streaming(session)
                        elif status in {"error", "auth_failed"}:
                            self._set_error(session, "Massive rejected the connection or subscription. Check your API key and plan.")
                            return
                    elif event.get("ev") == "T" and authenticated:
                        subscribed = True
                        self._mark_streaming(session)
                        candidate, error = parse_candidate(event)
                        if error:
                            with self._lock:
                                if session == self._session:
                                    self._malformed_events += 1
                        if candidate is None or candidate["id"] in seen:
                            continue
                        seen[candidate["id"]] = None
                        if len(seen) > 10000:
                            seen.popitem(last=False)
                        try:
                            candidates.put_nowait(candidate)
                        except queue.Full:
                            with self._lock:
                                if session == self._session:
                                    self._dropped_candidates += 1
        except (OSError, websocket.WebSocketException):
            self._set_error(session, "Could not maintain the Massive connection. Restart monitoring to retry.")
        finally:
            stop.set()
            if connection is not None:
                try:
                    connection.close()
                except (OSError, websocket.WebSocketException):
                    logger.warning("Failed to close the Massive connection cleanly.")
            dropped = 0
            while True:
                try:
                    candidates.get_nowait()
                    dropped += 1
                except queue.Empty:
                    break
            with self._lock:
                if session == self._session and self._status != "error":
                    self._status = "idle"
                if session == self._session:
                    self._dropped_candidates += dropped

    def _verify_candidates(
        self, session: int, key: str, candidates: queue.Queue[dict[str, Any]], stop: threading.Event
    ) -> None:
        cache: OrderedDict[tuple[str, str], bool] = OrderedDict()
        client = requests.Session()
        client.trust_env = False
        try:
            while not stop.is_set():
                try:
                    candidate = candidates.get(timeout=0.5)
                except queue.Empty:
                    continue
                if stop.is_set():
                    with self._lock:
                        if session == self._session:
                            self._dropped_candidates += 1
                    continue
                trade_date = datetime.fromisoformat(candidate["traded_at"]).astimezone(EASTERN).date().isoformat()
                cache_key = (candidate["contract"], trade_date)
                try:
                    if cache_key not in cache:
                        response = client.get(
                            f"https://api.massive.com/v3/reference/options/contracts/{quote(candidate['contract'], safe=':')}",
                            headers={"Authorization": f"Bearer {key}"},
                            params={"as_of": trade_date},
                            timeout=5,
                            allow_redirects=False,
                        )
                        if not 200 <= response.status_code < 300:
                            raise ValueError("Unexpected contract reference status")
                        cache[cache_key] = is_standard_contract(response.json())
                        if len(cache) > 4096:
                            cache.popitem(last=False)
                    verified = cache[cache_key]
                except (requests.RequestException, ValueError):
                    with self._lock:
                        if session == self._session:
                            self._reference_failures += 1
                    continue
                with self._lock:
                    if session != self._session:
                        continue
                    if stop.is_set():
                        self._dropped_candidates += 1
                        continue
                    if not verified:
                        self._unverified_contracts += 1
                    else:
                        if len(self._rows) == self._rows.maxlen:
                            self._discarded_rows += 1
                        self._rows.append(candidate)
        finally:
            client.close()
