import importlib
import json
import os
import queue
import sys
import threading
import time
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
flow_module = importlib.import_module("api.whale_flow")
api = importlib.import_module("api.app")


def trade(**changes):
    event = {
        "ev": "T",
        "sym": "O:AAPL260406C00100000",
        "p": 5,
        "s": 1000,
        "t": int(datetime(2026, 4, 4, 3, 30, tzinfo=timezone.utc).timestamp() * 1000),
        "q": 17,
        "x": 1,
        "c": [233],
    }
    event.update(changes)
    return event


class WhaleFlowTests(unittest.TestCase):
    def test_threshold_call_put_and_eastern_dte(self):
        candidate, error = flow_module.parse_candidate(trade())
        self.assertIsNone(error)
        self.assertEqual(candidate["premium_usd"], 500000)
        self.assertEqual(candidate["option_type"], "call")
        self.assertEqual(candidate["dte"], 3)
        put, error = flow_module.parse_candidate(trade(sym="O:AAPL260406P00100000"))
        self.assertIsNone(error)
        self.assertEqual(put["option_type"], "put")
        self.assertEqual(flow_module.parse_candidate(trade(p=4.999)), (None, None))
        after_midnight = int(datetime(2026, 4, 4, 4, 0, tzinfo=timezone.utc).timestamp() * 1000)
        self.assertEqual(flow_module.parse_candidate(trade(t=after_midnight))[0]["dte"], 2)

    def test_malformed_events_and_unverified_contracts(self):
        for event in (trade(s=True), trade(p="NaN"), trade(sym="bad"), trade(c=["bad"])):
            with self.subTest(event=event):
                self.assertEqual(flow_module.parse_candidate(event), (None, "malformed"))
        standard = {"results": {"type": "standard", "shares_per_contract": 100}}
        self.assertTrue(flow_module.is_standard_contract(standard))
        for changes in ({"type": "binary"}, {"type": None}, {"shares_per_contract": 10},
                        {"additional_underlyings": [{"amount": 1}]}, {"correction": 1}):
            with self.subTest(changes=changes):
                self.assertFalse(flow_module.is_standard_contract(
                    {"results": {**standard["results"], **changes}}
                ))
        with self.assertRaises(ValueError):
            flow_module.is_standard_contract({})

    def test_missing_key_and_no_implicit_start(self):
        instance = flow_module.WhaleFlow()
        with patch.dict(os.environ, {}, clear=True), patch.object(api, "whale_flow", instance), \
             patch.object(flow_module.websocket, "create_connection") as connect:
            client = api.app.test_client()
            self.assertEqual(client.get("/api/whale-flow").get_json()["status"], "idle")
            response = client.post("/api/whale-flow/start", json={})
            self.assertEqual(response.status_code, 503)
            self.assertIn("MASSIVE_API_KEY", response.get_json()["error"])
            connect.assert_not_called()

    def test_browser_origins_cannot_start_or_extend_monitoring(self):
        client = api.app.test_client()
        with patch.object(api.whale_flow, "start") as start, patch.object(api.whale_flow, "snapshot") as snapshot:
            self.assertEqual(client.post("/api/whale-flow/start", json={},
                                         headers={"Origin": "https://untrusted.example"}).status_code, 403)
            self.assertEqual(client.get("/api/whale-flow",
                                        headers={"Origin": "https://untrusted.example"}).status_code, 403)
            self.assertEqual(client.post("/api/whale-flow/start", data="{}").status_code, 415)
            start.assert_not_called()
            snapshot.assert_not_called()

    def test_allowed_browser_can_start_and_read_snapshot(self):
        client = api.app.test_client()
        payload = {"status": "connecting", "trades": []}
        with patch.object(api.whale_flow, "start", return_value=payload) as start, \
             patch.object(api.whale_flow, "snapshot", return_value=payload) as snapshot:
            headers = {"Origin": "http://localhost:3000"}
            self.assertEqual(client.post("/api/whale-flow/start", json={}, headers=headers).get_json(), payload)
            self.assertEqual(client.get("/api/whale-flow", headers=headers).get_json(), payload)
            start.assert_called_once()
            snapshot.assert_called_once()

    def test_expired_lease_is_not_revived_by_snapshot(self):
        instance = flow_module.WhaleFlow()
        instance._thread = Mock()
        instance._thread.is_alive.return_value = True
        instance._deadline = 10
        with patch.object(flow_module.time, "monotonic", return_value=11):
            instance.snapshot()
        self.assertEqual(instance._deadline, 10)

    def test_expired_session_is_replaced_on_start(self):
        instance = flow_module.WhaleFlow()
        instance._thread = Mock()
        instance._thread.is_alive.return_value = True
        instance._session = 1
        instance._status = "streaming"
        instance._deadline = 10
        instance._rows.append({"id": "old"})
        with patch.object(flow_module.time, "monotonic", return_value=11), \
             patch.dict(os.environ, {"MASSIVE_API_KEY": "secret-key"}), \
             patch.object(flow_module.threading, "Thread") as thread:
            snapshot = instance.start()
        self.assertEqual(instance._session, 2)
        self.assertEqual(snapshot["status"], "connecting")
        self.assertEqual(snapshot["trades"], [])
        thread.return_value.start.assert_called_once()

    def test_full_queue_and_duplicate_prints_are_accounted_for(self):
        instance = flow_module.WhaleFlow()
        instance._session = 1
        instance._deadline = time.monotonic() + 10
        connection = Mock()
        events = [trade(q=i) for i in range(1001)]
        events.append(events[0])
        connection.recv.side_effect = [
            json.dumps([{"ev": "status", "status": "auth_success"}]),
            json.dumps(events),
            "",
        ]
        with patch.object(flow_module.websocket, "create_connection", return_value=connection), \
             patch.object(instance, "_verify_candidates"):
            instance._run(1, "secret-key")
        self.assertEqual(instance.snapshot()["dropped_candidates"], 1001)
        self.assertEqual(instance.snapshot()["trades"], [])

    def test_authentication_and_subscription_errors_are_sanitized(self):
        instance = flow_module.WhaleFlow()
        instance._session = 1
        instance._deadline = time.monotonic() + 10
        connection = Mock()
        connection.recv.side_effect = [
            json.dumps([{"ev": "status", "status": "auth_success"}]),
            json.dumps([{"ev": "status", "status": "error", "message": "secret-key"}]),
        ]
        with patch.object(flow_module.websocket, "create_connection", return_value=connection), \
             patch.object(instance, "_verify_candidates"):
            instance._run(1, "secret-key")
        self.assertEqual(json.loads(connection.send.call_args_list[1].args[0]),
                         {"action": "subscribe", "params": "T.*"})
        self.assertEqual(instance.snapshot()["status"], "error")
        self.assertNotIn("secret-key", json.dumps(instance.snapshot()))
        connection.close.assert_called_once()

    def test_reference_redirect_is_rejected_and_key_is_not_in_url(self):
        instance = flow_module.WhaleFlow()
        instance._session = 1
        candidate = flow_module.parse_candidate(trade())[0]
        candidates = queue.Queue()
        candidates.put(candidate)
        stop = threading.Event()
        client = Mock()
        client.get.return_value.status_code = 302
        with patch.object(flow_module.requests, "Session", return_value=client):
            worker = threading.Thread(target=instance._verify_candidates, args=(1, "secret-key", candidates, stop))
            worker.start()
            deadline = time.monotonic() + 2
            while instance.snapshot()["reference_failures"] == 0 and time.monotonic() < deadline:
                time.sleep(0.01)
            stop.set()
            worker.join(2)
        self.assertFalse(worker.is_alive())
        self.assertEqual(instance.snapshot()["reference_failures"], 1)
        self.assertEqual(instance.snapshot()["trades"], [])
        self.assertNotIn("secret-key", client.get.call_args.args[0])
        self.assertFalse(client.get.call_args.kwargs["allow_redirects"])

    def test_verified_print_is_displayed(self):
        instance = flow_module.WhaleFlow()
        instance._session = 1
        candidates = queue.Queue()
        candidates.put(flow_module.parse_candidate(trade())[0])
        stop = threading.Event()
        client = Mock()
        client.get.return_value.status_code = 200
        client.get.return_value.json.return_value = {
            "results": {"type": "standard", "shares_per_contract": 100}
        }
        with patch.object(flow_module.requests, "Session", return_value=client):
            worker = threading.Thread(target=instance._verify_candidates, args=(1, "secret-key", candidates, stop))
            worker.start()
            deadline = time.monotonic() + 2
            while not instance.snapshot()["trades"] and time.monotonic() < deadline:
                time.sleep(0.01)
            stop.set()
            worker.join(2)
        self.assertFalse(worker.is_alive())
        self.assertEqual(instance.snapshot()["trades"][0]["premium_usd"], 500000)
        self.assertEqual(client.get.call_args.kwargs["params"], {"as_of": "2026-04-03"})

    def test_inflight_verification_is_discarded_after_stop(self):
        instance = flow_module.WhaleFlow()
        instance._session = 1
        candidates = queue.Queue()
        candidates.put(flow_module.parse_candidate(trade())[0])
        stop, entered, release = threading.Event(), threading.Event(), threading.Event()
        client = Mock()

        def get(*args, **kwargs):
            entered.set()
            release.wait(2)
            response = Mock(status_code=200)
            response.json.return_value = {"results": {"type": "standard", "shares_per_contract": 100}}
            return response

        client.get.side_effect = get
        with patch.object(flow_module.requests, "Session", return_value=client):
            worker = threading.Thread(target=instance._verify_candidates, args=(1, "secret-key", candidates, stop))
            worker.start()
            self.assertTrue(entered.wait(2))
            stop.set()
            release.set()
            worker.join(2)
        self.assertFalse(worker.is_alive())
        self.assertEqual(instance.snapshot()["trades"], [])
        self.assertEqual(instance.snapshot()["dropped_candidates"], 1)


if __name__ == "__main__":
    unittest.main()
