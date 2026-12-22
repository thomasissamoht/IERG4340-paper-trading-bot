"""Local, manually entered football research journal."""
import math
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from flask import Blueprint, current_app, jsonify, request

football = Blueprint("football", __name__, url_prefix="/api/football")

TACTICAL_TAGS = {
    "high_press": "High pressing",
    "defend_when_leading": "Defends when leading",
    "attack_when_trailing": "Attacks when trailing",
    "wide_attack": "Wide attacking play",
    "set_piece_focus": "Set-piece focus",
    "late_pressure": "Late attacking pressure",
}


def _now():
    return datetime.now(timezone.utc)


@contextmanager
def _database():
    path = current_app.config.get("FOOTBALL_JOURNAL_DB")
    if not path:
        path = Path(__file__).resolve().parent.parent / "data" / "football_journal.sqlite3"
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    try:
        connection.executescript("""
            CREATE TABLE IF NOT EXISTS team_notes (
                id INTEGER PRIMARY KEY,
                team TEXT NOT NULL,
                note TEXT NOT NULL,
                source TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS predictions (
                id INTEGER PRIMARY KEY,
                home TEXT NOT NULL,
                away TEXT NOT NULL,
                kickoff TEXT NOT NULL,
                period TEXT NOT NULL,
                direction TEXT NOT NULL,
                line REAL NOT NULL,
                odds REAL NOT NULL,
                reasoning TEXT NOT NULL,
                created_at TEXT NOT NULL,
                result_corners INTEGER,
                result_recorded_at TEXT
            );
            CREATE TABLE IF NOT EXISTS team_note_tags (
                note_id INTEGER NOT NULL REFERENCES team_notes(id),
                tag TEXT NOT NULL,
                PRIMARY KEY (note_id, tag)
            );
            CREATE TABLE IF NOT EXISTS prediction_notes (
                prediction_id INTEGER NOT NULL REFERENCES predictions(id),
                note_id INTEGER NOT NULL REFERENCES team_notes(id),
                PRIMARY KEY (prediction_id, note_id)
            );
        """)
        with connection:
            yield connection
    finally:
        connection.close()


@football.before_request
def restrict_origin():
    origin = request.headers.get("Origin")
    allowed = {"http://localhost:3000", "http://127.0.0.1:3000"}
    allowed.update(item.strip() for item in os.getenv("FOOTBALL_ALLOWED_ORIGINS", "").split(",") if item.strip())
    if origin and origin not in allowed:
        return jsonify({"error": "Origin not allowed."}), 403
    if request.method == "POST" and not request.is_json:
        return jsonify({"error": "Send an application/json request."}), 415


def _text(payload, key, limit):
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
        raise ValueError(f"{key} is required and must be at most {limit} characters.")
    return value.strip()


def _payload():
    data = request.get_json()
    if not isinstance(data, dict):
        raise ValueError("JSON body must be an object.")
    return data


def _number(value, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number.")
    return float(value)


@football.route("/tags", methods=["GET"])
def tags():
    return jsonify({"tags": [{"id": key, "label": label} for key, label in TACTICAL_TAGS.items()]})


@football.route("/notes", methods=["GET", "POST"])
def notes():
    if request.method == "POST":
        try:
            data = _payload()
            team = _text(data, "team", 80)
            note = _text(data, "note", 2000)
            source = _text(data, "source", 300)
            tags = data.get("tags", [])
            if (not isinstance(tags, list)
                    or any(not isinstance(tag, str) or tag not in TACTICAL_TAGS for tag in tags)
                    or len(set(tags)) != len(tags)):
                raise ValueError("Tags must be a list of unique supported tactical tags.")
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        with _database() as db:
            cursor = db.execute("INSERT INTO team_notes (team, note, source, created_at) VALUES (?, ?, ?, ?)",
                                (team, note, source, _now().isoformat()))
            db.executemany("INSERT INTO team_note_tags (note_id, tag) VALUES (?, ?)",
                           [(cursor.lastrowid, tag) for tag in tags])
        return jsonify({"message": "Note saved."}), 201
    with _database() as db:
        rows = [dict(row) for row in db.execute("SELECT * FROM team_notes ORDER BY id DESC")]
        tags_by_note = {}
        for row in db.execute("SELECT note_id, tag FROM team_note_tags ORDER BY tag"):
            tags_by_note.setdefault(row["note_id"], []).append(row["tag"])
        for row in rows:
            row["tags"] = tags_by_note.get(row["id"], [])
    return jsonify({"notes": rows})


@football.route("/predictions", methods=["GET", "POST"])
def predictions():
    if request.method == "POST":
        try:
            data = _payload()
            home = _text(data, "home", 80)
            away = _text(data, "away", 80)
            if home.casefold() == away.casefold():
                raise ValueError("Home and away teams must differ.")
            period = _text(data, "period", 20)
            direction = _text(data, "direction", 10)
            if period not in {"first_half", "full_time"} or direction not in {"over", "under"}:
                raise ValueError("Choose first half or full time, and over or under.")
            line = _number(data.get("line"), "line")
            odds = _number(data.get("odds"), "odds")
            if line < 0 or line > 100 or line * 2 != int(line * 2):
                raise ValueError("Line must be a whole or half number between 0 and 100.")
            if not 1 < odds <= 1000:
                raise ValueError("Decimal odds must be greater than 1 and at most 1000.")
            reasoning = _text(data, "reasoning", 2000)
            note_ids = data.get("note_ids", [])
            if (not isinstance(note_ids, list) or len(note_ids) > 40
                    or any(type(note_id) is not int or note_id <= 0 for note_id in note_ids)
                    or len(set(note_ids)) != len(note_ids)):
                raise ValueError("note_ids must contain up to 40 unique note IDs.")
            kickoff = datetime.fromisoformat(_text(data, "kickoff", 40).replace("Z", "+00:00"))
            if kickoff.tzinfo is None or kickoff.utcoffset() is None:
                raise ValueError("Kickoff must include a time zone.")
            kickoff = kickoff.astimezone(timezone.utc)
            created_at = _now()
            if kickoff <= created_at:
                raise ValueError("Kickoff must be in the future when the prediction is recorded.")
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        with _database() as db:
            for note_id in note_ids:
                row = db.execute("""SELECT team, created_at,
                    EXISTS(SELECT 1 FROM team_note_tags WHERE note_id = team_notes.id) AS tagged
                    FROM team_notes WHERE id = ?""", (note_id,)).fetchone()
                if (row is None or row["team"].casefold() not in {home.casefold(), away.casefold()}
                        or row["created_at"] > created_at.isoformat() or not row["tagged"]):
                    return jsonify({"error": "Select only tagged observations for these teams recorded before the prediction."}), 400
            cursor = db.execute("""INSERT INTO predictions
                (home, away, kickoff, period, direction, line, odds, reasoning, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (home, away, kickoff.isoformat(), period, direction, line, odds, reasoning, created_at.isoformat()))
            db.executemany("INSERT INTO prediction_notes (prediction_id, note_id) VALUES (?, ?)",
                           [(cursor.lastrowid, note_id) for note_id in note_ids])
        return jsonify({"message": "Prediction saved."}), 201
    with _database() as db:
        rows = [dict(row) for row in db.execute("SELECT * FROM predictions ORDER BY id DESC")]
        notes_by_prediction = {}
        for row in db.execute("SELECT prediction_id, note_id FROM prediction_notes ORDER BY note_id"):
            notes_by_prediction.setdefault(row["prediction_id"], []).append(row["note_id"])
        for row in rows:
            row["note_ids"] = notes_by_prediction.get(row["id"], [])
    return jsonify({"predictions": rows})


@football.route("/predictions/<int:prediction_id>/result", methods=["POST"])
def record_result(prediction_id):
    try:
        data = _payload()
        corners = data.get("corners")
        if isinstance(corners, bool) or not isinstance(corners, int) or not 0 <= corners <= 200:
            raise ValueError("Corners must be a whole number between 0 and 200.")
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    now = _now().isoformat()
    with _database() as db:
        row = db.execute("SELECT kickoff, result_corners FROM predictions WHERE id = ?", (prediction_id,)).fetchone()
        if row is None:
            return jsonify({"error": "Prediction not found."}), 404
        if row["result_corners"] is not None:
            return jsonify({"error": "A result has already been recorded."}), 409
        if row["kickoff"] > now:
            return jsonify({"error": "Result cannot be recorded before kickoff."}), 400
        updated = db.execute("""UPDATE predictions SET result_corners = ?, result_recorded_at = ?
            WHERE id = ? AND result_corners IS NULL""", (corners, now, prediction_id))
        if updated.rowcount != 1:
            return jsonify({"error": "A result has already been recorded."}), 409
    return jsonify({"message": "Result saved."})
