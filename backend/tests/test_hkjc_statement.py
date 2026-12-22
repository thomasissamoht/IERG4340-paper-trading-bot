import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
api = importlib.import_module("api.app")
statement = importlib.import_module("api.hkjc_statement")


def bet(number, selection="大 [9.5 個] @ 2.00", credit=None):
    rows = [str(number), "01/01/2026 12:00", "開出角球大細", "FB1001",
            "Team A 對 Team B", "開出角球大細", selection, "$10", "$10.00"]
    if credit is not None:
        rows.append(f"${credit}")
    return "\n".join(rows)


def document(*blocks):
    return "戶口紀錄 - 下載版只供參考\n" + statement._DIVIDER + statement._DIVIDER.join(blocks) + statement._DIVIDER


class HkjcStatementTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.settings = patch.dict(api.app.config, {
            "TESTING": True,
            "FOOTBALL_JOURNAL_DB": str(self.root / "private.sqlite3"),
            "HKJC_STATEMENT_DIR": str(self.root / "statements"),
        })
        self.settings.start()
        (self.root / "statements").mkdir()
        self.client = api.app.test_client()

    def tearDown(self):
        self.settings.stop()
        self.directory.cleanup()

    def test_confirmed_losses_are_scoped_and_overlaps_are_deduplicated(self):
        folder = self.root / "statements"
        (folder / "first.txt").write_text(document(bet(1, credit="20.00"), bet(2)), encoding="utf-8")
        (folder / "later.txt").write_text(document(
            bet(1, credit="20.00"), bet(2).replace("$10\n", "$10.00\n"), bet(3),
        ), encoding="utf-8")
        with api.app.app_context():
            identity = statement._parse_block(bet(2))["identity"]
            with statement._database() as db:
                statement._confirmed_losses(db)
                db.execute("INSERT INTO hkjc_confirmed_losses VALUES (?)", (identity,))
        response = self.client.get("/api/football/hkjc/summary")
        self.assertEqual(response.status_code, 200)
        result = response.get_json()
        self.assertEqual((result["bets"], result["duplicates"]), (3, 2))
        self.assertEqual((result["inferred_full_wins"], result["confirmed_losses"], result["unconfirmed"]), (1, 1, 1))
        self.assertEqual((result["stake"], result["credit"]), ("30.00", "20.00"))
        self.assertNotIn("Team A", str(result))

    def test_later_payout_supersedes_confirmation_and_partial_is_unconfirmed(self):
        folder = self.root / "statements"
        (folder / "old.txt").write_text(document(bet(1), bet(2, credit="5.00")), encoding="utf-8")
        (folder / "new.txt").write_text(document(bet(1, credit="20.00")), encoding="utf-8")
        with api.app.app_context():
            identity = statement._parse_block(bet(1))["identity"]
            with statement._database() as db:
                statement._confirmed_losses(db)
                db.execute("INSERT INTO hkjc_confirmed_losses VALUES (?)", (identity,))
        result = self.client.get("/api/football/hkjc/summary").get_json()
        self.assertEqual((result["inferred_full_wins"], result["confirmed_losses"], result["unconfirmed"]), (1, 0, 1))

    def test_conflicts_unsupported_and_invalid_files_are_visible(self):
        folder = self.root / "statements"
        (folder / "one.txt").write_text(document(
            bet(1, credit="20.00"),
            bet(1, selection="細 [9.5 個] @ 2.00", credit="20.00"),
            "3\n01/01/2026 12:00\n開出角球大細\nFB1001\nunexpected",
            "4\n01/01/2026 12:00\n存款\n$20.00",
        ), encoding="utf-8")
        result = self.client.get("/api/football/hkjc/summary").get_json()
        self.assertEqual((result["bets"], result["conflicts"], result["unsupported"]), (0, 1, 1))
        (folder / "invalid.txt").write_text("not a statement", encoding="utf-8")
        self.assertEqual(self.client.get("/api/football/hkjc/summary").status_code, 503)

    def test_loss_review_is_explicit_reversible_and_rejects_credited_bets(self):
        folder = self.root / "statements"
        (folder / "one.txt").write_text(document(bet(1), bet(2, credit="20.00")), encoding="utf-8")
        review = self.client.get("/api/football/hkjc/review").get_json()["bets"]
        self.assertEqual(len(review), 1)
        identity = review[0]["identity"]
        self.assertFalse(review[0]["confirmed"])
        self.assertEqual(self.client.post("/api/football/hkjc/confirm-loss",
                                          json={"identity": identity, "confirmed": True}).status_code, 200)
        self.assertTrue(self.client.get("/api/football/hkjc/review").get_json()["bets"][0]["confirmed"])
        self.assertEqual(self.client.get("/api/football/hkjc/summary").get_json()["confirmed_losses"], 1)
        self.assertEqual(self.client.post("/api/football/hkjc/confirm-loss",
                                          json={"identity": identity, "confirmed": False}).status_code, 200)
        self.assertEqual(self.client.get("/api/football/hkjc/summary").get_json()["unconfirmed"], 1)
        paid = statement._parse_block(bet(2, credit="20.00"))["identity"]
        self.assertEqual(self.client.post("/api/football/hkjc/confirm-loss",
                                          json={"identity": paid, "confirmed": True}).status_code, 409)
        self.assertEqual(self.client.post("/api/football/hkjc/confirm-loss",
                                          json={"identity": identity, "confirmed": "true"}).status_code, 400)


if __name__ == "__main__":
    unittest.main()
