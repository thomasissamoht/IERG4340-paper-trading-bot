"""Flask API for market and ticker research."""
import logging
import math
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from flask import Flask, jsonify, request, g
from flask_cors import CORS
from datetime import datetime
import yfinance as yf

if __package__:
    from .whale_flow import WhaleFlow
    from .football_journal import football
    from . import football_history
    from . import football_ml
    from . import hkjc_statement
else:
    from whale_flow import WhaleFlow
    from football_journal import football
    import football_history
    import football_ml
    import hkjc_statement

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

def _configure_dependency_log_levels() -> None:
    """Reduce verbose third-party logs while keeping warnings/errors visible."""
    # Yahoo can be flaky in hosted environments; avoid flooding error logs.
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)


_configure_dependency_log_levels()

# Initialize Flask app
app = Flask(__name__)
CORS(app)
app.register_blueprint(football)

# Global state
state = {
    "ops_metrics": {
        "started_at": datetime.now().isoformat(),
        "total_requests": 0,
        "status_2xx": 0,
        "status_4xx": 0,
        "status_5xx": 0,
        "total_errors": 0,
        "total_latency_ms": 0.0,
        "max_latency_ms": 0.0,
        "endpoints": {},
    },
    "ticker_research_cache": {},
}

OPS_METRICS_LOCK = threading.Lock()
whale_flow = WhaleFlow()


def _record_request_metrics(path: str, status_code: int, latency_ms: float) -> None:
    with OPS_METRICS_LOCK:
        metrics = state.get("ops_metrics")
        if not isinstance(metrics, dict):
            return

        metrics["total_requests"] = int(metrics.get("total_requests", 0)) + 1
        if status_code >= 500:
            metrics["status_5xx"] = int(metrics.get("status_5xx", 0)) + 1
            metrics["total_errors"] = int(metrics.get("total_errors", 0)) + 1
        elif status_code >= 400:
            metrics["status_4xx"] = int(metrics.get("status_4xx", 0)) + 1
        else:
            metrics["status_2xx"] = int(metrics.get("status_2xx", 0)) + 1

        metrics["total_latency_ms"] = float(metrics.get("total_latency_ms", 0.0) or 0.0) + float(latency_ms)
        metrics["max_latency_ms"] = max(float(metrics.get("max_latency_ms", 0.0) or 0.0), float(latency_ms))

        endpoints = metrics.get("endpoints")
        if not isinstance(endpoints, dict):
            endpoints = {}
            metrics["endpoints"] = endpoints

        key = str(path or "unknown")[:120]
        bucket = endpoints.get(key)
        if not isinstance(bucket, dict):
            if len(endpoints) >= 200 and key not in endpoints:
                # Keep memory bounded by dropping the least-hit endpoint.
                least_key = min(endpoints.keys(), key=lambda k: int(endpoints.get(k, {}).get("count", 0) or 0))
                endpoints.pop(least_key, None)
            bucket = {"count": 0, "errors": 0, "last_status": 200, "avg_latency_ms": 0.0, "max_latency_ms": 0.0}
            endpoints[key] = bucket

        count = int(bucket.get("count", 0)) + 1
        prev_avg = float(bucket.get("avg_latency_ms", 0.0) or 0.0)
        bucket["count"] = count
        bucket["last_status"] = int(status_code)
        bucket["errors"] = int(bucket.get("errors", 0)) + (1 if status_code >= 500 else 0)
        bucket["avg_latency_ms"] = ((prev_avg * (count - 1)) + float(latency_ms)) / count
        bucket["max_latency_ms"] = max(float(bucket.get("max_latency_ms", 0.0) or 0.0), float(latency_ms))


def _format_timestamp(value: Any) -> str:
    isoformat = getattr(value, "isoformat", None)
    return str(isoformat()) if callable(isoformat) else str(value)


def _run_with_timeout(fn, timeout_seconds: float, default=None):
    """Run a blocking callable with a short timeout and safe default fallback."""
    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(fn)
            return future.result(timeout=max(0.1, float(timeout_seconds)))
    except Exception:
        return default


def _normalize_market(value: str | None) -> str:
    market = str(value or "us").strip().lower()
    return market if market in {"us", "hk", "jp", "kr"} else "us"


def _ticker_with_market(symbol: str, market: str) -> str:
    raw = str(symbol or "").strip().upper()
    if not raw:
        return raw
    if "." in raw:
        return raw

    mkt = _normalize_market(market)
    if mkt == "hk":
        # Yahoo HK format uses 4-digit code, e.g. 0700.HK
        if raw.isdigit() and len(raw) <= 4:
            raw = raw.zfill(4)
        return f"{raw}.HK"
    if mkt == "jp":
        return f"{raw}.T"
    if mkt == "kr":
        # Yahoo KR commonly uses 6-digit code + .KS for KOSPI
        if raw.isdigit() and len(raw) <= 6:
            raw = raw.zfill(6)
        return f"{raw}.KS"
    return raw


def _safe_float(value: Any) -> float | None:
    try:
        if value is None:
            return None
        out = float(value)
        return out if out == out else None
    except Exception:
        return None


def _first_non_empty(*values: Any) -> Any:
    for value in values:
        if value is None:
            continue
        if isinstance(value, str) and not value.strip():
            continue
        return value
    return None


def _fast_info_value(fast_info: Any, *keys: str) -> Any:
    if fast_info is None:
        return None

    getter = getattr(fast_info, "get", None)
    for key in keys:
        try:
            value = getter(key) if callable(getter) else getattr(fast_info, key, None)
        except Exception:
            value = None
        if value is not None:
            return value
    return None


def _estimate_dcf(info: dict, current_price: float) -> dict[str, Any]:
    """Estimate a simple 5-year DCF fair value per share from Yahoo fundamentals."""
    fcf = _safe_float(info.get("freeCashflow"))
    shares = _safe_float(info.get("sharesOutstanding"))

    if not fcf or not shares or fcf <= 0 or shares <= 0:
        return {
            "available": False,
            "reason": "Missing or non-positive free cash flow / shares outstanding",
        }

    revenue_growth = _safe_float(info.get("revenueGrowth"))
    growth_rate = 0.08
    if revenue_growth is not None:
        growth_rate = max(0.02, min(0.18, float(revenue_growth)))

    discount_rate = 0.10
    terminal_growth = 0.025

    projected_fcfs = []
    running_fcf = fcf
    pv_sum = 0.0

    for year in range(1, 6):
        running_fcf *= (1.0 + growth_rate)
        projected_fcfs.append(running_fcf)
        pv_sum += running_fcf / ((1.0 + discount_rate) ** year)

    terminal_fcf = projected_fcfs[-1] * (1.0 + terminal_growth)
    terminal_value = terminal_fcf / max(1e-9, (discount_rate - terminal_growth))
    terminal_pv = terminal_value / ((1.0 + discount_rate) ** 5)

    enterprise_value = pv_sum + terminal_pv
    fair_value_per_share = enterprise_value / shares
    upside_pct = ((fair_value_per_share / max(1e-9, current_price)) - 1.0) * 100.0 if current_price > 0 else None

    return {
        "available": True,
        "fair_value": round(fair_value_per_share, 4),
        "current_price": round(current_price, 4),
        "upside_pct": round(upside_pct, 2) if upside_pct is not None else None,
        "assumptions": {
            "growth_rate": round(growth_rate, 4),
            "discount_rate": round(discount_rate, 4),
            "terminal_growth": round(terminal_growth, 4),
            "base_fcf": round(fcf, 2),
            "shares_outstanding": int(shares),
        },
    }


@app.before_request
def _track_request_start():
    g._request_started_at = time.perf_counter()


@app.after_request
def _track_request_end(response):
    started_at = getattr(g, "_request_started_at", None)
    if started_at is not None:
        elapsed_ms = (time.perf_counter() - float(started_at)) * 1000.0
        _record_request_metrics(request.path, int(getattr(response, "status_code", 200)), elapsed_ms)
    return response




@app.route("/api/whale-flow/start", methods=["POST"])
def start_whale_flow():
    if not _whale_flow_origin_allowed():
        return jsonify({"error": "Origin not allowed for options monitoring."}), 403
    if not request.is_json:
        return jsonify({"error": "Send an application/json request."}), 415
    try:
        return jsonify(whale_flow.start()), 200
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 503


@app.route("/api/whale-flow", methods=["GET"])
def get_whale_flow():
    if not _whale_flow_origin_allowed():
        return jsonify({"error": "Origin not allowed for options monitoring."}), 403
    return jsonify(whale_flow.snapshot()), 200


def _whale_flow_origin_allowed() -> bool:
    origin = request.headers.get("Origin")
    allowed = {"http://localhost:3000", "http://127.0.0.1:3000"}
    allowed.update(item.strip() for item in os.getenv("WHALE_FLOW_ALLOWED_ORIGINS", "").split(",") if item.strip())
    return origin is None or origin in allowed


@app.route("/api/ticker/research", methods=["GET"])
def ticker_research():
    """Search ticker and return quote, fundamentals, analyst sentiment, and recommendation."""
    symbol = request.args.get("symbol", "").upper().strip()
    market = _normalize_market(request.args.get("market", "us", type=str))
    chart_period = str(request.args.get("period", "1y", type=str) or "1y").lower().strip()
    chart_interval = str(request.args.get("interval", "1d", type=str) or "1d").lower().strip()
    if not symbol:
        return jsonify({"error": "Query param 'symbol' is required"}), 400

    period_map = {
        "1m": "1mo",
        "3m": "3mo",
        "6m": "6mo",
        "1y": "1y",
        "2y": "2y",
        "5y": "5y",
    }
    if chart_period not in period_map:
        chart_period = "1y"

    interval_map = {"1d", "1h", "30m", "15m", "5m", "1wk"}
    if chart_interval not in interval_map:
        chart_interval = "1d"

    cache_key = f"{symbol}|{market}|{chart_period}|{chart_interval}"
    now_ts = time.time()
    cache = state.setdefault("ticker_research_cache", {})
    cached = cache.get(cache_key) if isinstance(cache, dict) else None
    if isinstance(cached, dict):
        payload = cached.get("payload")
        created_at = float(cached.get("ts", 0.0) or 0.0)
        if isinstance(payload, dict) and (now_ts - created_at) <= 45.0:
            warm = dict(payload)
            warm["cache_hit"] = True
            warm["cache_age_seconds"] = round(now_ts - created_at, 2)
            return jsonify(warm), 200

    try:
        resolved_symbol = _ticker_with_market(symbol, market)
        ticker = yf.Ticker(resolved_symbol)
        info = _run_with_timeout(lambda: ticker.info or {}, timeout_seconds=2.2, default={}) or {}
        fast_info = getattr(ticker, "fast_info", None)
        hist = ticker.history(period=period_map[chart_period], interval=chart_interval)
        if hist.empty:
            hist = ticker.history(period="1d", interval="5m")

        valid_hist = hist.dropna(subset=["Close"]) if not hist.empty and "Close" in hist.columns else hist

        chart_rows = []
        for ts, row in valid_hist.tail(260).iterrows():
            close_value = row.get("Close", 0)
            if close_value is None or close_value != close_value:
                continue
            chart_rows.append({
                "date": _format_timestamp(ts),
                "open": round(float(row.get("Open", 0) or 0), 4),
                "high": round(float(row.get("High", 0) or 0), 4),
                "low": round(float(row.get("Low", 0) or 0), 4),
                "close": round(float(close_value or 0), 4),
                "volume": int(float(row.get("Volume", 0) or 0)),
            })

        last_close = None
        previous_close_from_history = None
        if not valid_hist.empty and "Close" in valid_hist.columns:
            closes = valid_hist["Close"].dropna()
            if not closes.empty:
                last_close = float(closes.iloc[-1])
            if len(closes) >= 2:
                previous_close_from_history = float(closes.iloc[-2])

        price = _safe_float(_first_non_empty(
            last_close,
            info.get("currentPrice"),
            _fast_info_value(fast_info, "lastPrice", "regularMarketPrice"),
        )) or 0.0
        prev_close = _safe_float(_first_non_empty(
            info.get("previousClose"),
            previous_close_from_history,
            _fast_info_value(fast_info, "previousClose", "regularMarketPreviousClose"),
            price,
        )) or 0.0
        change = price - prev_close
        change_pct = (change / prev_close * 100.0) if prev_close else 0.0

        recommendation_mean = _first_non_empty(info.get("recommendationMean"), _fast_info_value(fast_info, "recommendationMean"))
        analyst_count = int(_first_non_empty(info.get("numberOfAnalystOpinions"), _fast_info_value(fast_info, "numberOfAnalystOpinions")) or 0)
        trailing_pe = _first_non_empty(info.get("trailingPE"), _fast_info_value(fast_info, "trailingPE"))
        forward_pe = _first_non_empty(info.get("forwardPE"), _fast_info_value(fast_info, "forwardPE"))
        market_cap = _safe_float(_first_non_empty(info.get("marketCap"), _fast_info_value(fast_info, "marketCap")))
        dcf = _estimate_dcf(info, current_price=price)

        dividend_yield = _safe_float(_first_non_empty(info.get("dividendYield"), _fast_info_value(fast_info, "dividendYield")))
        payout_ratio = _safe_float(_first_non_empty(info.get("payoutRatio"), _fast_info_value(fast_info, "payoutRatio")))
        beta = _safe_float(_first_non_empty(info.get("beta"), _fast_info_value(fast_info, "beta")))
        trailing_eps = _safe_float(_first_non_empty(info.get("trailingEps"), _fast_info_value(fast_info, "trailingEps")))
        forward_eps = _safe_float(_first_non_empty(info.get("forwardEps"), _fast_info_value(fast_info, "forwardEps")))
        earnings_date = None
        try:
            earnings_data = info.get("earningsDate")
            if isinstance(earnings_data, (list, tuple)) and earnings_data:
                earnings_date = str(earnings_data[0])
            elif earnings_data is not None:
                earnings_date = str(earnings_data)
        except Exception:
            earnings_date = None

        dividends_rows = []
        try:
            dividends = _run_with_timeout(lambda: ticker.dividends, timeout_seconds=1.3, default=None)
            if dividends is not None and not dividends.empty:
                for ts, value in dividends.tail(8).items():
                    dividends_rows.append({
                        "date": _format_timestamp(ts),
                        "amount": round(float(value or 0), 4),
                    })
        except Exception:
            dividends_rows = []

        news_rows = []
        try:
            news_feed = _run_with_timeout(lambda: ticker.news or [], timeout_seconds=1.5, default=[])
            for item in (news_feed or [])[:5]:
                title = str(item.get("title") or "")
                if not title:
                    continue
                news_rows.append({
                    "title": title,
                    "publisher": str(item.get("publisher") or ""),
                    "link": str(item.get("link") or ""),
                    "published_at": datetime.fromtimestamp(int(item.get("providerPublishTime") or 0)).isoformat()
                    if item.get("providerPublishTime")
                    else None,
                    "type": str(item.get("type") or ""),
                })
        except Exception:
            news_rows = []

        score = 50.0

        recommendation_mean_value = _safe_float(recommendation_mean)
        if recommendation_mean_value is not None:
            # Yahoo scale: 1=strong buy ... 5=sell
            score += max(-20.0, min(20.0, (3.0 - recommendation_mean_value) * 15.0))
        if analyst_count >= 20:
            score += 5.0
        elif analyst_count < 5:
            score -= 5.0

        if forward_pe is not None and forward_pe > 0:
            if forward_pe <= 20:
                score += 10.0
            elif forward_pe <= 35:
                score += 4.0
            else:
                score -= 8.0
        elif trailing_pe is not None and trailing_pe > 0:
            if trailing_pe <= 20:
                score += 8.0
            elif trailing_pe > 40:
                score -= 8.0

        if change_pct > 4.0:
            score -= 4.0  # avoid chasing sudden spikes

        if dcf.get("available"):
            upside = _safe_float(dcf.get("upside_pct")) or 0.0
            if upside >= 25:
                score += 12.0
            elif upside >= 10:
                score += 6.0
            elif upside <= -20:
                score -= 12.0
            elif upside <= -10:
                score -= 6.0

        score = max(0.0, min(100.0, score))

        if score >= 65:
            action = "buy"
        elif score >= 45:
            action = "watch"
        else:
            action = "avoid"

        reasons = []
        if recommendation_mean_value is not None:
            reasons.append(f"Analyst recommendation mean: {recommendation_mean_value:.2f} (1=strong buy, 5=sell)")
        if _safe_float(forward_pe) is not None:
            reasons.append(f"Forward P/E: {_safe_float(forward_pe):.2f}")
        elif _safe_float(trailing_pe) is not None:
            reasons.append(f"Trailing P/E: {_safe_float(trailing_pe):.2f}")
        if dcf.get("available"):
            fair_value = _safe_float(dcf.get("fair_value"))
            upside_pct = _safe_float(dcf.get("upside_pct"))
            if fair_value is not None and upside_pct is not None:
                reasons.append(
                    f"DCF fair value: {fair_value:.2f} vs price {price:.2f} ({upside_pct:+.2f}% upside)"
                )
            else:
                reasons.append("DCF calculated, but formatting data was incomplete")
        else:
            reasons.append("DCF unavailable due to insufficient cash-flow/share data")

        def finite_info(name: str) -> float | None:
            value = _safe_float(info.get(name))
            return value if value is not None and math.isfinite(value) else None

        response_payload = {
            "symbol": resolved_symbol,
            "input_symbol": symbol,
            "market": market,
            "company_name": _first_non_empty(info.get("longName"), info.get("shortName"), _fast_info_value(fast_info, "longName", "shortName")) or resolved_symbol,
            "summary": _first_non_empty(info.get("longBusinessSummary"), info.get("longBusinessSummaryText"), _fast_info_value(fast_info, "longBusinessSummary")) or "",
            "sector": _first_non_empty(info.get("sector"), _fast_info_value(fast_info, "sector")),
            "industry": _first_non_empty(info.get("industry"), _fast_info_value(fast_info, "industry")),
            "price": round(price, 4),
            "previous_close": round(prev_close, 4),
            "change": round(change, 4),
            "change_pct": round(change_pct, 4),
            "market_cap": market_cap,
            "beta": beta,
            "dividend_yield": dividend_yield,
            "payout_ratio": payout_ratio,
            "trailing_eps": trailing_eps,
            "forward_eps": forward_eps,
            "earnings_date": earnings_date,
            "chart": {
                "period": chart_period,
                "interval": chart_interval,
                "points": chart_rows,
            },
            "dividends": dividends_rows,
            "news": news_rows,
            "trailing_pe": trailing_pe,
            "forward_pe": forward_pe,
            "analyst_recommendation_mean": recommendation_mean,
            "analyst_opinions_count": analyst_count,
            "analyst_target_low": finite_info("targetLowPrice"),
            "analyst_target_mean": finite_info("targetMeanPrice"),
            "analyst_target_high": finite_info("targetHighPrice"),
            "revenue_growth": finite_info("revenueGrowth"),
            "dcf": dcf,
            "recommendation": {
                "action": action,
                "score": round(score, 2),
                "reasons": reasons,
            },
            "data_source": "yfinance_fast_info" if not info else "yfinance_live",
            "cache_hit": False,
        }

        if isinstance(cache, dict):
            cache[cache_key] = {"payload": response_payload, "ts": now_ts}
            # Keep cache bounded.
            if len(cache) > 200:
                oldest_key = min(cache.keys(), key=lambda k: float((cache.get(k) or {}).get("ts", now_ts) or now_ts))
                cache.pop(oldest_key, None)

        return jsonify(response_payload), 200
    except Exception as e:
        logger.error(f"Error researching ticker {symbol}: {e}")
        return jsonify({"error": str(e)}), 500


@app.route("/api/options/chain", methods=["GET"])
def get_options_chain():
    """Return Yahoo Finance option expirations and a selected expiry's chain."""
    symbol = str(request.args.get("symbol", "") or "").strip().upper()
    expiry = str(request.args.get("expiry", "") or "").strip()
    if not symbol:
        return jsonify({"error": "Query param 'symbol' is required"}), 400
    if any(not (character.isalnum() or character in ".-") for character in symbol):
        return jsonify({"error": "Use a valid US ticker symbol."}), 400

    try:
        ticker = yf.Ticker(_ticker_with_market(symbol, "us"))
        expirations = list(ticker.options or ())
        if expiry and expiry not in expirations:
            return jsonify({"error": "The requested expiration is not available."}), 400

        history = ticker.history(period="3mo", interval="1d")
        closes = history["Close"].dropna().astype(float) if not history.empty and "Close" in history else []
        if len(closes):
            price = _safe_float(closes.iloc[-1])
            returns = closes.pct_change().dropna().tail(20)
            realized_vol_20d = _safe_float(returns.std(ddof=1) * (252 ** 0.5)) if len(returns) >= 2 else None
            average_20d = _safe_float(closes.tail(20).mean()) if len(closes) >= 20 else None
            average_50d = _safe_float(closes.tail(50).mean()) if len(closes) >= 50 else None
            history_as_of = _format_timestamp(closes.index[-1])
        else:
            price = None
            realized_vol_20d = None
            average_20d = None
            average_50d = None
            history_as_of = None

        trend = "mixed"
        if price is not None and average_20d is not None and average_50d is not None:
            if price > average_20d > average_50d:
                trend = "up"
            elif price < average_20d < average_50d:
                trend = "down"

        calls = []
        puts = []
        if expiry:
            chain = ticker.option_chain(expiry)

            def serialize_contracts(frame):
                rows = []
                for item in frame.to_dict("records"):
                    strike = _safe_float(item.get("strike"))
                    if strike is None:
                        continue
                    rows.append({
                        "contract_symbol": str(item.get("contractSymbol") or ""),
                        "strike": strike,
                        "bid": _safe_float(item.get("bid")),
                        "ask": _safe_float(item.get("ask")),
                        "last_price": _safe_float(item.get("lastPrice")),
                        "implied_volatility": _safe_float(item.get("impliedVolatility")),
                        "volume": _safe_float(item.get("volume")),
                        "open_interest": _safe_float(item.get("openInterest")),
                    })
                return rows

            calls = serialize_contracts(chain.calls)
            puts = serialize_contracts(chain.puts)

        return jsonify({
            "symbol": _ticker_with_market(symbol, "us"),
            "price": price,
            "realized_vol_20d": realized_vol_20d,
            "trend": trend,
            "history_as_of": history_as_of,
            "expirations": expirations,
            "expiry": expiry or None,
            "calls": calls,
            "puts": puts,
            "data_source": "Yahoo Finance via yfinance",
        }), 200
    except Exception as exc:
        logger.error("Error loading options chain for %s: %s", symbol, exc)
        return jsonify({"error": "Options data is unavailable for this ticker right now."}), 503


@app.route("/api/market/usdhkd", methods=["GET"])
def get_usdhkd():
    """Return the latest available USD/HKD daily reference."""
    try:
        history = yf.Ticker("HKD=X").history(period="5d", interval="1d")
        if history.empty or "Close" not in history:
            return jsonify({"error": "USD/HKD reference is unavailable."}), 503
        closes = history["Close"].dropna()
        if closes.empty:
            return jsonify({"error": "USD/HKD reference is unavailable."}), 503
        rate = float(closes.iloc[-1])
        if not math.isfinite(rate) or rate <= 0:
            return jsonify({"error": "USD/HKD reference is invalid."}), 503
        return jsonify({"rate": rate, "as_of": _format_timestamp(closes.index[-1]),
                        "data_source": "Yahoo Finance via yfinance"})
    except (ValueError, KeyError, TypeError, OSError) as exc:
        logger.warning("USD/HKD reference unavailable: %s", exc)
        return jsonify({"error": "USD/HKD reference is unavailable."}), 503


@app.route("/api/status/health", methods=["GET"])
def health_check():
    """Health check endpoint."""
    return jsonify({"status": "healthy", "timestamp": datetime.now().isoformat()}), 200


@app.route("/api/status/health/counters", methods=["GET"])
def health_counters():
    """Lightweight backend counters for demo validation and runtime monitoring."""
    with OPS_METRICS_LOCK:
        metrics = dict(state.get("ops_metrics") or {})
        endpoints = dict(metrics.get("endpoints") or {})

    total_requests = int(metrics.get("total_requests", 0) or 0)
    total_latency = float(metrics.get("total_latency_ms", 0.0) or 0.0)
    avg_latency = (total_latency / total_requests) if total_requests > 0 else 0.0

    top_by_count = sorted(
        (
            {
                "path": path,
                "count": int(data.get("count", 0) or 0),
                "errors": int(data.get("errors", 0) or 0),
                "avg_latency_ms": round(float(data.get("avg_latency_ms", 0.0) or 0.0), 2),
                "max_latency_ms": round(float(data.get("max_latency_ms", 0.0) or 0.0), 2),
                "last_status": int(data.get("last_status", 200) or 200),
            }
            for path, data in endpoints.items()
        ),
        key=lambda item: item["count"],
        reverse=True,
    )[:10]

    return jsonify(
        {
            "status": "healthy",
            "timestamp": datetime.now().isoformat(),
            "uptime_started_at": metrics.get("started_at"),
            "summary": {
                "total_requests": total_requests,
                "status_2xx": int(metrics.get("status_2xx", 0) or 0),
                "status_4xx": int(metrics.get("status_4xx", 0) or 0),
                "status_5xx": int(metrics.get("status_5xx", 0) or 0),
                "total_errors": int(metrics.get("total_errors", 0) or 0),
                "avg_latency_ms": round(avg_latency, 2),
                "max_latency_ms": round(float(metrics.get("max_latency_ms", 0.0) or 0.0), 2),
            },
            "top_endpoints": top_by_count,
        }
    ), 200


# ============ Error Handlers ============



@app.route("/api/market-regime", methods=["GET"])
def get_market_regime():
    """Detect current market regime (bull/bear/range-bound/high-volatility)."""
    try:
        # Get SPY as market proxy  
        ticker = yf.Ticker("SPY")
        hist = ticker.history(period="90d", interval="1d")
        
        if hist.empty or len(hist["Close"].dropna()) < 20:
            return jsonify({"error": "Insufficient SPY history for market regime"}), 503
        
        vix_ticker = yf.Ticker("^VIX")
        vix_hist = vix_ticker.history(period="1d", interval="1d")
        if vix_hist.empty or vix_hist["Close"].dropna().empty:
            return jsonify({"error": "VIX data unavailable"}), 503
        vix = float(vix_hist["Close"].dropna().iloc[-1])

        short_average = float(hist["Close"].dropna().tail(5).mean())
        long_average = float(hist["Close"].dropna().tail(20).mean())
        if vix > 25:
            regime = "high_volatility"
        elif short_average > long_average * 1.02:
            regime = "bull"
        elif short_average < long_average * 0.98:
            regime = "bear"
        else:
            regime = "range_bound"
        
        return jsonify({
            "regime": regime,
            "vix": round(float(vix), 2),
            "market_indicator": "SPY",
            "description": {
                "bull": "Trending up, low VIX - favor growth strategies",
                "bear": "Trending down, high VIX - reduce exposure, tighter stops",
                "range_bound": "Consolidating - mean-revert strategies work well",
                "high_volatility": "Choppy markets - wider stops, smaller positions",
            }.get(regime, "Unknown"),
        }), 200
    except Exception as e:
        logger.error(f"Error detecting market regime: {e}")
        return jsonify({"error": str(e)}), 503


@app.route("/api/market/indices", methods=["GET"])
def get_market_indices():
    """Get major index snapshots with intraday chart points for homepage overview."""
    try:
        now = datetime.now()
        index_specs = [
            {"symbol": "^GSPC", "name": "S&P 500", "region": "US"},
            {"symbol": "^IXIC", "name": "NASDAQ", "region": "US"},
            {"symbol": "^DJI", "name": "Dow Jones", "region": "US"},
            {"symbol": "^HSI", "name": "Hang Seng", "region": "HK"},
            {"symbol": "^N225", "name": "Nikkei 225", "region": "JP"},
        ]

        def _to_float(v: Any, default: float = 0.0) -> float:
            try:
                out = float(v)
                return out if out == out else default
            except Exception:
                return default

        rows = []
        for spec in index_specs:
            ticker = yf.Ticker(spec["symbol"])
            intraday = ticker.history(period="1d", interval="5m")

            use_hist = intraday
            if use_hist is None or use_hist.empty or "Close" not in use_hist.columns:
                # Fallback for weekends/holidays or unavailable intraday endpoints.
                use_hist = ticker.history(period="5d", interval="1d")

            points = []
            closes = []
            if use_hist is not None and not use_hist.empty and "Close" in use_hist.columns:
                for idx, price in use_hist["Close"].dropna().items():
                    px = _to_float(price, 0.0)
                    if px <= 0:
                        continue
                    closes.append(px)
                    try:
                        converter = getattr(idx, "to_pydatetime", None)
                        ts = _format_timestamp(converter()) if callable(converter) else str(idx)
                    except Exception:
                        ts = str(idx)
                    points.append({"time": ts, "price": round(px, 4)})

            if not closes:
                continue

            latest = closes[-1]
            previous_close = closes[-2] if len(closes) > 1 else closes[-1]

            try:
                fast_info = getattr(ticker, "fast_info", None)
                if fast_info is not None:
                    prev_candidate = fast_info.get("previousClose") if hasattr(fast_info, "get") else None
                    if prev_candidate is not None:
                        previous_close = _to_float(prev_candidate, previous_close)
            except Exception:
                pass

            delta = latest - previous_close
            delta_pct = (delta / previous_close * 100.0) if previous_close else 0.0

            rows.append(
                {
                    "symbol": spec["symbol"],
                    "name": spec["name"],
                    "region": spec["region"],
                    "price": round(latest, 4),
                    "previous_close": round(previous_close, 4),
                    "change": round(delta, 4),
                    "change_pct": round(delta_pct, 3),
                    "trend": "up" if delta >= 0 else "down",
                    "points": points,
                    "point_count": len(points),
                }
            )

        return jsonify({"indices": rows, "as_of": now.isoformat()}), 200
    except Exception as e:
        logger.error(f"Error getting market indices: {e}")
        return jsonify({"indices": [], "as_of": datetime.now().isoformat(), "error": str(e)}), 200


# ============================================================================
# Trade History & Performance Endpoints
# ============================================================================


@app.errorhandler(404)
def not_found(error):
    return jsonify({"error": "Not found"}), 404


@app.errorhandler(500)
def internal_error(error):
    return jsonify({"error": "Internal server error"}), 500


if __name__ == "__main__":
    host = os.getenv("BACKEND_HOST", "127.0.0.1")
    port = int(os.getenv("BACKEND_PORT", "5000"))
    app.run(debug=False, host=host, port=port)
