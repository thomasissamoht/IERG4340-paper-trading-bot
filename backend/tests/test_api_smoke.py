import importlib
import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pandas as pd

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
api = importlib.import_module("api.app")


class FakeTicker:
    def __init__(self):
        self.info = {
            "longName": "Test Corp",
            "shortName": "Test",
            "previousClose": 100.0,
        }
        self.fast_info = {
            "lastPrice": 100.0,
            "previousClose": 99.5,
            "marketCap": 1234567890,
            "shortName": "Test Fast",
        }
        self.dividends = pd.Series(dtype=float)
        self.news = []

    def history(self, period="1y", interval="1d"):
        return pd.DataFrame(
            {
                "Open": [100.0, float("nan")],
                "High": [101.0, float("nan")],
                "Low": [99.5, float("nan")],
                "Close": [100.0, float("nan")],
                "Volume": [1000000, 500000],
            },
            index=pd.to_datetime(["2026-04-06", "2026-04-07"]),
        )


class ApiSmokeTests(unittest.TestCase):
    def setUp(self):
        self.previous_state = dict(api.state)
        api.state["ticker_research_cache"] = {}
        api.app.config["TESTING"] = True
        self.client = api.app.test_client()

    def tearDown(self):
        api.state.clear()
        api.state.update(self.previous_state)

    def test_removed_execution_and_simulation_routes_are_unavailable(self):
        broker = Mock()
        api.state["broker"] = broker
        for path, method in [
            ("/api/trade/place-order", "post"),
            ("/api/trade/cancel-order/1", "post"),
            ("/api/trade/try-buy-sell", "post"),
            ("/api/bot/start", "post"),
            ("/api/bot/mode", "post"),
            ("/api/broker/switch", "post"),
            ("/api/sim-portfolios", "get"),
            ("/api/backtest", "post"),
            ("/api/screen/forex", "get"),
            ("/api/screen/covered-calls", "get"),
            ("/api/account", "get"),
        ]:
            with self.subTest(path=path):
                self.assertEqual(getattr(self.client, method)(path).status_code, 404)
        broker.assert_not_called()
        broker.place_order.assert_not_called()
        broker.cancel_order.assert_not_called()

    def test_health_never_connects_or_autostarts(self):
        with patch.dict(os.environ, {"BROKER_TYPE": "ibkr", "AUTO_START_BOT": "true"}), \
             patch("socket.socket.connect") as connect:
            response = self.client.get("/api/status/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["status"], "healthy")
        self.assertNotIn("broker", api.state)
        self.assertNotIn("bot_running", api.state)
        connect.assert_not_called()

    def test_stock_screening_and_watchlist_routes_are_unavailable(self):
        for path, method in [
            ("/api/screen/blowup-stocks", "get"),
            ("/api/watchlists", "get"),
            ("/api/watchlists", "post"),
            ("/api/watchlists/example", "put"),
            ("/api/watchlists/example", "delete"),
        ]:
            with self.subTest(path=path, method=method):
                self.assertEqual(getattr(self.client, method)(path).status_code, 404)

    def test_ticker_research_handles_missing_yahoo_fields(self):
        with patch.object(api.yf, "Ticker", return_value=FakeTicker()):
            response = self.client.get("/api/ticker/research?symbol=TEST&market=us&period=1y&interval=1d")
        payload = response.get_json()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(payload["symbol"], "TEST")
        self.assertEqual(payload["price"], 100.0)
        self.assertEqual(payload["market_cap"], 1234567890.0)
        self.assertEqual(payload["chart"]["points"][-1]["close"], 100.0)
        self.assertNotIn("Portfolio concentration", str(payload["recommendation"]))
        self.assertIsNone(payload["analyst_target_mean"])
        self.assertIsNone(payload["revenue_growth"])

    def test_ticker_research_exposes_analyst_targets_and_growth(self):
        ticker = FakeTicker()
        ticker.info.update({
            "targetLowPrice": 80, "targetMeanPrice": 110,
            "revenueGrowth": 0.12, "targetHighPrice": float("inf"),
        })
        with patch.object(api.yf, "Ticker", return_value=ticker):
            payload = self.client.get("/api/ticker/research?symbol=TEST").get_json()
        self.assertEqual(payload["analyst_target_low"], 80.0)
        self.assertEqual(payload["analyst_target_mean"], 110.0)
        self.assertIsNone(payload["analyst_target_high"])
        self.assertEqual(payload["revenue_growth"], 0.12)

    def test_market_regime_fails_explicitly_when_data_is_missing(self):
        ticker = Mock()
        ticker.history.return_value = pd.DataFrame()
        with patch.object(api.yf, "Ticker", return_value=ticker):
            response = self.client.get("/api/market-regime")
        self.assertEqual(response.status_code, 503)
        self.assertIn("error", response.get_json())

    def test_options_chain_requires_a_symbol(self):
        response = self.client.get("/api/options/chain")
        self.assertEqual(response.status_code, 400)
        self.assertIn("error", response.get_json())

    def test_usdhkd_returns_reference_and_rejects_missing_data(self):
        ticker = Mock()
        ticker.history.return_value = pd.DataFrame(
            {"Close": [7.75, 7.8]}, index=pd.to_datetime(["2026-01-01", "2026-01-02"]),
        )
        with patch.object(api.yf, "Ticker", return_value=ticker) as constructor:
            response = self.client.get("/api/market/usdhkd")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["rate"], 7.8)
        constructor.assert_called_once_with("HKD=X")
        ticker.history.return_value = pd.DataFrame()
        with patch.object(api.yf, "Ticker", return_value=ticker):
            self.assertEqual(self.client.get("/api/market/usdhkd").status_code, 503)
        ticker.history.return_value = pd.DataFrame({"Close": [0.0]})
        with patch.object(api.yf, "Ticker", return_value=ticker):
            self.assertEqual(self.client.get("/api/market/usdhkd").status_code, 503)

    def test_options_chain_returns_market_stats_and_contracts(self):
        expiry = "2099-01-15"
        ticker = Mock()
        ticker.options = (expiry,)
        ticker.history.return_value = pd.DataFrame(
            {"Close": [100 + index * 0.1 for index in range(60)]},
            index=pd.date_range("2026-01-01", periods=60),
        )
        ticker.option_chain.return_value = SimpleNamespace(
            calls=pd.DataFrame([{
                "contractSymbol": "TESTC100",
                "strike": 100.0,
                "bid": 2.0,
                "ask": 2.2,
                "lastPrice": 2.1,
                "impliedVolatility": 0.25,
                "volume": 200,
                "openInterest": 1000,
            }]),
            puts=pd.DataFrame([{
                "contractSymbol": "TESTP100",
                "strike": 100.0,
                "bid": 1.8,
                "ask": 2.0,
                "lastPrice": 1.9,
                "impliedVolatility": 0.27,
                "volume": 150,
                "openInterest": 900,
            }]),
        )

        with patch.object(api.yf, "Ticker", return_value=ticker):
            response = self.client.get(f"/api/options/chain?symbol=TEST&expiry={expiry}")

        payload = response.get_json()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(payload["symbol"], "TEST")
        self.assertEqual(payload["expiry"], expiry)
        self.assertEqual(payload["calls"][0]["contract_symbol"], "TESTC100")
        self.assertEqual(payload["puts"][0]["contract_symbol"], "TESTP100")
        self.assertGreater(payload["realized_vol_20d"], 0)
        self.assertEqual(payload["trend"], "up")

    def test_options_chain_rejects_an_unavailable_expiration(self):
        ticker = Mock()
        ticker.options = ("2099-01-15",)
        with patch.object(api.yf, "Ticker", return_value=ticker):
            response = self.client.get("/api/options/chain?symbol=TEST&expiry=2099-02-19")
        self.assertEqual(response.status_code, 400)
        self.assertIn("error", response.get_json())


if __name__ == "__main__":
    unittest.main()
