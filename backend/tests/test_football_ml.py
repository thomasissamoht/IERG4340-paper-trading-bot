import importlib
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
api = importlib.import_module("api.app")
ml = importlib.import_module("api.football_ml")


def matches(count=80):
    rows = []
    for index in range(count):
        first_half = 3 if index % 3 == 0 else 4
        rows.append({
            "id": index + 1, "status": "complete", "date_unix": 1700000000 + index * 86400,
            "home_name": "Home", "away_name": "Away",
            "corner_timings_recorded": 2, "corner_fh_count": first_half,
            "corner_2h_count": 4, "totalCornerCount": first_half + 4,
            "team_a_2h_corners": 2, "team_b_2h_corners": 2,
            "ht_goals_team_a": 1, "ht_goals_team_b": 0,
        })
    return rows


class FootballMlTests(unittest.TestCase):
    def test_features_use_only_earlier_results_and_skip_inconsistent_matches(self):
        rows = matches(6)
        rows[3]["date_unix"] = rows[2]["date_unix"] + 3600
        rows[4]["totalCornerCount"] += 1
        examples = ml._examples(rows)
        self.assertEqual(len(examples), 1)
        self.assertEqual(examples[0]["kickoff"], rows[5]["date_unix"])
        self.assertEqual(examples[0]["features"], [3.5, 3.5])

    def test_test_period_outcomes_do_not_fit_the_model(self):
        rows = matches()
        first = ml._fit(rows)
        test_start = first["test_first"]
        cutoff = next(row["date_unix"] for row in rows
                      if ml.datetime.fromtimestamp(row["date_unix"], ml.timezone.utc).isoformat() == test_start)
        changed = []
        for row in rows:
            row = row.copy()
            if row["date_unix"] >= cutoff:
                row["corner_fh_count"] = 4 if row["corner_fh_count"] == 3 else 3
                row["totalCornerCount"] = row["corner_fh_count"] + row["corner_2h_count"]
            changed.append(row)
        second = ml._fit(changed)
        self.assertLess(first["train_last"], first["test_first"])
        self.assertEqual(first["artifact"], second["artifact"])
        self.assertNotEqual(first["test_event_rate"], second["test_event_rate"])

    def test_experiment_is_saved_and_reused(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.dict(api.app.config, {"TESTING": True, "FOOTBALL_JOURNAL_DB": os.path.join(directory, "test.sqlite3")}):
                with patch.object(ml, "_snapshot", return_value=("2026-01-01T00:00:00+00:00", matches())):
                    client = api.app.test_client()
                    first = client.get("/api/football/history/ml-experiment")
                    self.assertEqual(first.status_code, 200)
                    with patch.object(ml, "_fit", side_effect=AssertionError("Model should be cached")):
                        second = client.get("/api/football/history/ml-experiment")
                    self.assertEqual(first.get_json(), second.get_json())
                    self.assertNotIn("artifact", first.get_json()["experiment"])

    def test_insufficient_data_is_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.dict(api.app.config, {"TESTING": True, "FOOTBALL_JOURNAL_DB": os.path.join(directory, "test.sqlite3")}):
                with patch.object(ml, "_snapshot", return_value=("snapshot", matches(10))):
                    response = api.app.test_client().get("/api/football/history/ml-experiment")
                    self.assertEqual(response.status_code, 503)


if __name__ == "__main__":
    unittest.main()
