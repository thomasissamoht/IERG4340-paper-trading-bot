"""Historical FootyStats sample, separate from the manual football journal."""
import json
import threading

import requests
from flask import current_app, jsonify

if __package__:
    from .football_journal import _database, _now, football
else:
    from football_journal import _database, _now, football

_IMPORT_LOCK = threading.Lock()
_SAMPLE_URL = "https://api.football-data-api.com/league-matches"
_FIELDS = (
    "id", "status", "date_unix", "home_name", "away_name",
    "ht_goals_team_a", "ht_goals_team_b", "corner_timings_recorded",
    "totalCornerCount", "corner_fh_count", "corner_2h_count",
    "team_a_2h_corners", "team_b_2h_corners",
)


def _sample():
    response = requests.get(_SAMPLE_URL, params={"key": "example", "season_id": 15050}, timeout=20)
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise ValueError("FootyStats did not return a successful sample.")
    rows = payload.get("data")
    pager = payload.get("pager")
    if (not isinstance(rows, list) or not rows or not isinstance(pager, dict)
            or pager.get("max_page") != 1 or pager.get("total_results") != len(rows)
            or any(not isinstance(row, dict) or type(row.get("id")) is not int for row in rows)
            or len({row["id"] for row in rows}) != len(rows)):
        raise ValueError("FootyStats returned an incomplete or invalid sample.")
    return [{field: row.get(field) for field in _FIELDS} for row in rows]


def _snapshot():
    with _IMPORT_LOCK:
        with _database() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS football_history_snapshot (
                source TEXT PRIMARY KEY, fetched_at TEXT NOT NULL, matches_json TEXT NOT NULL
            )""")
            saved = db.execute(
                "SELECT fetched_at, matches_json FROM football_history_snapshot WHERE source = ?",
                ("footystats-epl-2025-26",),
            ).fetchone()
        if saved is not None:
            return saved["fetched_at"], json.loads(saved["matches_json"])

        rows = _sample()
        fetched_at = _now().isoformat()
        with _database() as db:
            db.execute("INSERT OR IGNORE INTO football_history_snapshot VALUES (?, ?, ?)",
                       ("footystats-epl-2025-26", fetched_at, json.dumps(rows)))
            saved = db.execute(
                "SELECT fetched_at, matches_json FROM football_history_snapshot WHERE source = ?",
                ("footystats-epl-2025-26",),
            ).fetchone()
        return saved["fetched_at"], json.loads(saved["matches_json"])


def _nonnegative_int(value):
    return type(value) is int and value >= 0


def _quality(rows):
    complete = [row for row in rows if row.get("status") == "complete"]
    missing = 0
    inconsistent = 0
    valid = []
    for row in complete:
        fields = ("totalCornerCount", "corner_fh_count", "corner_2h_count",
                  "team_a_2h_corners", "team_b_2h_corners",
                  "ht_goals_team_a", "ht_goals_team_b")
        if row.get("corner_timings_recorded") != 2 or any(
                not _nonnegative_int(row.get(field)) for field in fields):
            missing += 1
            continue
        if (row["corner_fh_count"] + row["corner_2h_count"] != row["totalCornerCount"]
                or row["team_a_2h_corners"] + row["team_b_2h_corners"] != row["corner_2h_count"]):
            inconsistent += 1
            continue
        valid.append(row)
    return complete, missing, inconsistent, valid


def _insights(rows):
    complete, missing, inconsistent, valid = _quality(rows)
    states = {"trailing": [], "leading": [], "level": []}
    for row in valid:
        home, away = row["ht_goals_team_a"], row["ht_goals_team_b"]
        home_state = "leading" if home > away else "trailing" if home < away else "level"
        away_state = "leading" if away > home else "trailing" if away < home else "level"
        states[home_state].append(row["team_a_2h_corners"])
        states[away_state].append(row["team_b_2h_corners"])
    return {
        "matches": len(rows),
        "completed": len(complete),
        "excluded_missing": missing,
        "excluded_inconsistent": inconsistent,
        "included": len(valid),
        "first_half_under_3_5": sum(row["corner_fh_count"] < 3.5 for row in valid),
        "states": {
            state: {"team_halves": len(values), "average": round(sum(values) / len(values), 2) if values else None}
            for state, values in states.items()
        },
    }


@football.route("/history/insights", methods=["GET"])
def history_insights():
    try:
        fetched_at, rows = _snapshot()
    except (requests.RequestException, ValueError, json.JSONDecodeError) as exc:
        current_app.logger.warning("FootyStats historical sample unavailable: %s", exc)
        return jsonify({"error": "FootyStats historical sample unavailable or incomplete. Please try again later."}), 503
    return jsonify({
        "source": "FootyStats public example",
        "season": "2025/26 English Premier League",
        "fetched_at": fetched_at,
        "insights": _insights(rows),
    })
