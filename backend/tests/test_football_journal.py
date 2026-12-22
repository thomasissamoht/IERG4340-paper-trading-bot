import importlib
import os
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
api = importlib.import_module("api.app")
journal = importlib.import_module("api.football_journal")
history = importlib.import_module("api.football_history")


class FootballJournalTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.config = patch.dict(api.app.config, {
            "TESTING": True,
            "FOOTBALL_JOURNAL_DB": os.path.join(self.directory.name, "journal.sqlite3"),
        })
        self.config.start()
        self.client = api.app.test_client()
        self.now = datetime(2026, 12, 22, tzinfo=timezone.utc)
        self.prediction = {
            "home": "Home", "away": "Away",
            "kickoff": (self.now + timedelta(hours=2)).isoformat(),
            "period": "first_half", "direction": "under",
            "line": 3.5, "odds": 1.9, "reasoning": "A test scenario",
        }

    def tearDown(self):
        self.config.stop()
        self.directory.cleanup()

    def test_notes_are_persisted_with_source_and_timestamp(self):
        with patch.object(journal, "_now", return_value=self.now):
            response = self.client.post("/api/football/notes", json={
                "team": "Home", "note": "May defend a lead", "source": "Manual observation",
            })
        self.assertEqual(response.status_code, 201)
        note = self.client.get("/api/football/notes").get_json()["notes"][0]
        self.assertEqual(note["source"], "Manual observation")
        self.assertEqual(note["created_at"], self.now.isoformat())

    def test_prediction_before_kickoff_and_result_are_recorded_once(self):
        with patch.object(journal, "_now", return_value=self.now):
            self.assertEqual(self.client.post("/api/football/predictions", json=self.prediction).status_code, 201)
            self.assertEqual(self.client.post("/api/football/predictions/1/result", json={"corners": 3}).status_code, 400)
        with patch.object(journal, "_now", return_value=self.now + timedelta(hours=3)):
            self.assertEqual(self.client.post("/api/football/predictions/1/result", json={"corners": 3}).status_code, 200)
            self.assertEqual(self.client.post("/api/football/predictions/1/result", json={"corners": 4}).status_code, 409)
            self.assertEqual(self.client.post("/api/football/predictions", json=self.prediction).status_code, 400)
        record = self.client.get("/api/football/predictions").get_json()["predictions"][0]
        self.assertEqual(record["created_at"], self.now.isoformat())
        self.assertEqual(record["result_corners"], 3)

    def test_validation_and_origin_restrictions(self):
        with patch.object(journal, "_now", return_value=self.now):
            for changes in ({"line": 3.25}, {"odds": 1}, {"kickoff": "2027-01-01T10:00:00"},
                            {"home": "Away"}, {"line": True}):
                with self.subTest(changes=changes):
                    response = self.client.post("/api/football/predictions", json={**self.prediction, **changes})
                    self.assertEqual(response.status_code, 400)
        response = self.client.get("/api/football/notes", headers={"Origin": "https://untrusted.example"})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.client.post("/api/football/notes", data="{}").status_code, 415)

    def test_tagged_notes_are_linked_at_prediction_time(self):
        with patch.object(journal, "_now", return_value=self.now):
            note = {"team": "Home", "note": "May defend a lead", "source": "Observation",
                    "tags": ["defend_when_leading", "high_press"]}
            self.assertEqual(self.client.post("/api/football/notes", json=note).status_code, 201)
            self.assertEqual(self.client.post("/api/football/predictions", json={
                **self.prediction, "note_ids": [1],
            }).status_code, 201)
        saved = self.client.get("/api/football/notes").get_json()["notes"][0]
        self.assertEqual(saved["tags"], ["defend_when_leading", "high_press"])
        record = self.client.get("/api/football/predictions").get_json()["predictions"][0]
        self.assertEqual(record["note_ids"], [1])
        self.assertIn("high_press", [tag["id"] for tag in self.client.get("/api/football/tags").get_json()["tags"]])

    def test_invalid_or_future_observations_cannot_be_linked(self):
        base_note = {"team": "Home", "note": "Observation", "source": "Manual"}
        with patch.object(journal, "_now", return_value=self.now):
            for tags in (["unknown"], ["high_press", "high_press"], [True], "high_press"):
                with self.subTest(tags=tags):
                    self.assertEqual(self.client.post("/api/football/notes", json={
                        **base_note, "tags": tags,
                    }).status_code, 400)
            self.assertEqual(self.client.post("/api/football/notes", json=base_note).status_code, 201)
            self.assertEqual(self.client.post("/api/football/notes", json={
                **base_note, "team": "Other", "tags": ["high_press"],
            }).status_code, 201)
        with patch.object(journal, "_now", return_value=self.now + timedelta(minutes=5)):
            self.assertEqual(self.client.post("/api/football/notes", json={
                **base_note, "tags": ["high_press"],
            }).status_code, 201)
        with patch.object(journal, "_now", return_value=self.now):
            for ids in ([1], [2], [3], [99], [True], [1, 1]):
                with self.subTest(note_ids=ids):
                    response = self.client.post("/api/football/predictions", json={
                        **self.prediction, "note_ids": ids,
                    })
                    self.assertEqual(response.status_code, 400)
            self.assertEqual(self.client.get("/api/football/predictions").get_json()["predictions"], [])

    def test_existing_database_rows_remain_visible_without_tags(self):
        path = api.app.config["FOOTBALL_JOURNAL_DB"]
        with closing(sqlite3.connect(path)) as db:
            with db:
                db.execute("""CREATE TABLE team_notes (
                    id INTEGER PRIMARY KEY, team TEXT NOT NULL, note TEXT NOT NULL,
                    source TEXT NOT NULL, created_at TEXT NOT NULL
                )""")
                db.execute("INSERT INTO team_notes VALUES (1, 'Home', 'Original', 'Manual', ?)",
                           (self.now.isoformat(),))
        notes = self.client.get("/api/football/notes").get_json()["notes"]
        self.assertEqual(len(notes), 1)
        self.assertEqual(notes[0]["note"], "Original")
        self.assertEqual(notes[0]["tags"], [])

    def test_historical_insights_exclude_bad_data_and_persist_snapshot(self):
        match = {
            "id": 1, "status": "complete", "corner_timings_recorded": 2,
            "totalCornerCount": 7, "corner_fh_count": 2, "corner_2h_count": 5,
            "team_a_2h_corners": 2, "team_b_2h_corners": 3,
            "ht_goals_team_a": 1, "ht_goals_team_b": 0,
        }
        rows = [
            match,
            {**match, "id": 2, "ht_goals_team_a": 0, "corner_fh_count": 4,
             "corner_2h_count": 4, "team_b_2h_corners": 2, "totalCornerCount": 8},
            {**match, "id": 3, "corner_timings_recorded": -1},
            {**match, "id": 4, "totalCornerCount": 8},
            {**match, "id": 5, "team_b_2h_corners": 4},
            {**match, "id": 6, "status": "scheduled"},
        ]
        with patch.object(history, "_sample", return_value=rows) as sample:
            response = self.client.get("/api/football/history/insights")
            self.assertEqual(response.status_code, 200)
            sample.assert_called_once()
        with patch.object(history, "_sample", side_effect=AssertionError("Snapshot should be reused")):
            cached = self.client.get("/api/football/history/insights").get_json()
        self.assertEqual(response.get_json(), cached)
        stats = cached["insights"]
        self.assertEqual((stats["matches"], stats["completed"], stats["included"]), (6, 5, 2))
        self.assertEqual((stats["excluded_missing"], stats["excluded_inconsistent"]), (1, 2))
        self.assertEqual(stats["first_half_under_3_5"], 1)
        self.assertEqual(stats["states"]["trailing"], {"team_halves": 1, "average": 3.0})
        self.assertEqual(stats["states"]["leading"], {"team_halves": 1, "average": 2.0})
        self.assertEqual(stats["states"]["level"], {"team_halves": 2, "average": 2.0})

    def test_historical_import_reports_failure_and_rejects_partial_data(self):
        with patch.object(history.requests, "get") as get:
            get.return_value.json.return_value = {
                "success": True, "pager": {"max_page": 2, "total_results": 2},
                "data": [{"id": 1}],
            }
            response = self.client.get("/api/football/history/insights")
        self.assertEqual(response.status_code, 503)
        self.assertIn("unavailable or incomplete", response.get_json()["error"])
        with patch.object(history, "_sample", return_value=[{"id": 1, "status": "scheduled"}]) as sample:
            self.assertEqual(self.client.get("/api/football/history/insights").status_code, 200)
            sample.assert_called_once()


if __name__ == "__main__":
    unittest.main()
