"""Exploratory historical model; not a betting or live prediction service."""
import json
import threading
from datetime import datetime, timezone

import requests
from flask import current_app, jsonify

if __package__:
    from .football_history import _quality, _snapshot
    from .football_journal import _database, _now, football
else:
    from football_history import _quality, _snapshot
    from football_journal import _database, _now, football

_LOCK = threading.Lock()
_VERSION = "first-half-under-3.5-v1"
_RESULT_DELAY_SECONDS = 6 * 60 * 60


def _examples(rows):
    _, _, _, valid = _quality(rows)
    matches = [
        row for row in valid
        if type(row.get("date_unix")) is int and 0 < row["date_unix"] < 4102444800
        and isinstance(row.get("home_name"), str) and row["home_name"].strip()
        and isinstance(row.get("away_name"), str) and row["away_name"].strip()
        and row["home_name"].strip().casefold() != row["away_name"].strip().casefold()
    ]
    matches.sort(key=lambda row: (row["date_unix"], row["id"]))
    examples = []
    for match in matches:
        teams = (match["home_name"].strip().casefold(), match["away_name"].strip().casefold())
        features = []
        for team in teams:
            previous = [
                earlier for earlier in matches
                if earlier["date_unix"] <= match["date_unix"] - _RESULT_DELAY_SECONDS
                and team in (earlier["home_name"].strip().casefold(), earlier["away_name"].strip().casefold())
            ][-5:]
            if len(previous) < 3:
                break
            features.append(sum(item["corner_fh_count"] for item in previous) / len(previous))
        if len(features) == 2:
            examples.append({
                "kickoff": match["date_unix"],
                "features": features,
                "target": int(match["corner_fh_count"] < 3.5),
            })
    return examples


def _fit(rows):
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import brier_score_loss, log_loss
    from sklearn.preprocessing import StandardScaler

    examples = _examples(rows)
    if len(examples) < 50:
        raise ValueError("Not enough usable chronological examples for this experiment.")
    cutoff = examples[int(len(examples) * 0.8)]["kickoff"]
    train = [row for row in examples if row["kickoff"] < cutoff]
    test = [row for row in examples if row["kickoff"] >= cutoff]
    if len(train) < 30 or len(test) < 10 or len({row["target"] for row in train}) != 2:
        raise ValueError("Not enough usable examples or target classes after the time split.")
    train_x = [row["features"] for row in train]
    train_y = [row["target"] for row in train]
    test_x = [row["features"] for row in test]
    test_y = [row["target"] for row in test]
    scaler = StandardScaler().fit(train_x)
    model = LogisticRegression(random_state=0, max_iter=1000).fit(scaler.transform(train_x), train_y)
    if scaler.mean_ is None or scaler.scale_ is None:
        raise ValueError("The feature scaler was not fitted.")
    probabilities = model.predict_proba(scaler.transform(test_x))[:, 1]
    baseline = sum(train_y) / len(train_y)
    baseline_predictions = [baseline] * len(test)
    return {
        "version": _VERSION,
        "trained_at": _now().isoformat(),
        "train_matches": len(train),
        "test_matches": len(test),
        "excluded_without_features": len(rows) - len(examples),
        "train_first": datetime.fromtimestamp(train[0]["kickoff"], timezone.utc).isoformat(),
        "train_last": datetime.fromtimestamp(train[-1]["kickoff"], timezone.utc).isoformat(),
        "test_first": datetime.fromtimestamp(test[0]["kickoff"], timezone.utc).isoformat(),
        "test_last": datetime.fromtimestamp(test[-1]["kickoff"], timezone.utc).isoformat(),
        "baseline_probability": baseline,
        "test_event_rate": sum(test_y) / len(test_y),
        "model_brier": float(brier_score_loss(test_y, probabilities)),
        "baseline_brier": float(brier_score_loss(test_y, baseline_predictions)),
        "model_log_loss": float(log_loss(test_y, probabilities, labels=[0, 1])),
        "baseline_log_loss": float(log_loss(test_y, baseline_predictions, labels=[0, 1])),
        "artifact": {
            "features": ["home_previous_total_fh_corners", "away_previous_total_fh_corners"],
            "mean": scaler.mean_.tolist(),
            "scale": scaler.scale_.tolist(),
            "coefficients": model.coef_[0].tolist(),
            "intercept": float(model.intercept_[0]),
        },
    }


def _experiment(fetched_at, rows):
    with _LOCK:
        with _database() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS football_ml_experiments (
                version TEXT NOT NULL, snapshot_time TEXT NOT NULL, result_json TEXT NOT NULL,
                PRIMARY KEY (version, snapshot_time)
            )""")
            saved = db.execute(
                "SELECT result_json FROM football_ml_experiments WHERE version = ? AND snapshot_time = ?",
                (_VERSION, fetched_at),
            ).fetchone()
        if saved is not None:
            return json.loads(saved["result_json"])
        result = _fit(rows)
        with _database() as db:
            db.execute("INSERT OR IGNORE INTO football_ml_experiments VALUES (?, ?, ?)",
                       (_VERSION, fetched_at, json.dumps(result, allow_nan=False)))
            saved = db.execute(
                "SELECT result_json FROM football_ml_experiments WHERE version = ? AND snapshot_time = ?",
                (_VERSION, fetched_at),
            ).fetchone()
        return json.loads(saved["result_json"])


@football.route("/history/ml-experiment", methods=["GET"])
def ml_experiment():
    try:
        fetched_at, rows = _snapshot()
        result = _experiment(fetched_at, rows)
    except ImportError as exc:
        current_app.logger.warning("Football ML dependency unavailable: %s", exc)
        return jsonify({"error": "ML dependency unavailable. Install backend requirements and restart the backend."}), 503
    except (requests.RequestException, ValueError) as exc:
        current_app.logger.warning("Football ML experiment unavailable: %s", exc)
        return jsonify({"error": "Historical data or ML experiment unavailable. Check backend logs."}), 503
    return jsonify({"season": "2025/26 English Premier League", "snapshot_time": fetched_at,
                    "experiment": {key: value for key, value in result.items() if key != "artifact"}})
