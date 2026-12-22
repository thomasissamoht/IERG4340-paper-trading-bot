"""Read locally exported HKJC statements without transmitting account data."""
import hashlib
import re
from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path

from flask import current_app, jsonify, request

if __package__:
    from .football_journal import _database, football
else:
    from football_journal import _database, football

_DIVIDER = "*" * 40
_MONEY = re.compile(r"^\$([\d,]+(?:\.\d{1,2})?)$")
_ODDS = re.compile(r"@\s*(\d+(?:\.\d+)?)\s*$")
_FOOTBALL = re.compile(r"^FB\d+$")
_DATE = "%d/%m/%Y %H:%M"


def _folder():
    return Path(current_app.config.get(
        "HKJC_STATEMENT_DIR",
        Path(__file__).resolve().parents[2] / "hkjc betting history",
    ))


def _fingerprint(parts):
    return hashlib.sha256("\0".join(parts).encode("utf-8")).hexdigest()


def _parse_block(block):
    lines = [line.strip() for line in block.splitlines() if line.strip()]
    if not any(_FOOTBALL.fullmatch(line) for line in lines):
        if (len(lines) >= 3 and lines[0].isdigit()
                and not any(word in lines[2] for word in ("存款", "提款"))):
            raise ValueError("Unsupported transaction format.")
        return None
    if (len(lines) not in (9, 10) or not lines[0].isdigit()
            or not _FOOTBALL.fullmatch(lines[3]) or lines[2] != lines[5]):
        raise ValueError("Unsupported football transaction format.")
    try:
        timestamp = datetime.strptime(lines[1], _DATE)
        values = []
        for line in lines[7:]:
            amount = _MONEY.fullmatch(line)
            if amount is None:
                raise ValueError("Invalid money field.")
            values.append(Decimal(amount.group(1).replace(",", "")))
        odds_match = _ODDS.search(lines[6])
        if odds_match is None:
            raise ValueError("Missing decimal odds.")
        odds = Decimal(odds_match.group(1))
    except (InvalidOperation, IndexError) as exc:
        raise ValueError("Invalid football transaction.") from exc
    if values[0] <= 0 or values[0] != values[1] or odds <= 1:
        raise ValueError("Invalid stake or odds.")
    transaction = _fingerprint([lines[0], lines[1]])
    identity = _fingerprint([lines[0], lines[1], *lines[2:7], str(values[0].normalize())])
    return {
        "transaction": transaction,
        "identity": identity,
        "timestamp": timestamp,
        "market": lines[2],
        "match": lines[4],
        "selection": lines[6],
        "stake": values[0],
        "odds": odds,
        "credit": values[2] if len(values) == 3 else None,
    }


def _read_statements():
    folder = _folder()
    files = sorted(folder.glob("*.txt")) if folder.is_dir() else []
    records = {}
    conflicts = set()
    unsupported = 0
    duplicates = 0
    for path in files:
        if path.stat().st_size > 5_000_000:
            raise ValueError("A statement exceeds the 5 MB limit.")
        content = path.read_text(encoding="utf-8-sig")
        if _DIVIDER not in content or "戶口紀錄" not in content:
            raise ValueError("A text file is not a supported HKJC account statement.")
        for block in content.split(_DIVIDER):
            try:
                row = _parse_block(block)
            except ValueError:
                unsupported += 1
                continue
            if row is None:
                continue
            key = row["transaction"]
            if key in conflicts:
                continue
            previous = records.get(key)
            if previous is None:
                records[key] = row
            elif (previous["identity"] != row["identity"]
                  or previous["credit"] is not None and row["credit"] is not None
                  and previous["credit"] != row["credit"]):
                del records[key]
                conflicts.add(key)
            else:
                duplicates += 1
                if previous["credit"] is None and row["credit"] is not None:
                    records[key] = row
    return files, list(records.values()), unsupported, duplicates, len(conflicts)


def _confirmed_losses(db):
    db.execute("""CREATE TABLE IF NOT EXISTS hkjc_confirmed_losses (
        identity TEXT PRIMARY KEY
    )""")
    return {row["identity"] for row in db.execute("SELECT identity FROM hkjc_confirmed_losses")}


def _summary(files, rows, unsupported, duplicates, conflicts, losses):
    wins = 0
    confirmed_losses = 0
    unknown = 0
    for row in rows:
        credit = row["credit"]
        expected = (row["stake"] * row["odds"]).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if credit is not None and credit == expected:
            wins += 1
        elif credit is None and row["identity"] in losses:
            confirmed_losses += 1
        else:
            unknown += 1
    dates = [row["timestamp"] for row in rows]
    return {
        "files": len(files),
        "bets": len(rows),
        "inferred_full_wins": wins,
        "confirmed_losses": confirmed_losses,
        "unconfirmed": unknown,
        "unsupported": unsupported,
        "duplicates": duplicates,
        "conflicts": conflicts,
        "stake": str(sum((row["stake"] for row in rows), Decimal("0.00"))),
        "credit": str(sum((row["credit"] or Decimal("0.00") for row in rows), Decimal("0.00"))),
        "first_date": min(dates).date().isoformat() if dates else None,
        "last_date": max(dates).date().isoformat() if dates else None,
        "full_time_corner_bets": sum(row["market"] == "開出角球大細" for row in rows),
    }


@football.route("/hkjc/summary", methods=["GET"])
def hkjc_summary():
    try:
        files, rows, unsupported, duplicates, conflicts = _read_statements()
        with _database() as db:
            losses = _confirmed_losses(db)
    except (OSError, UnicodeError, ValueError) as exc:
        current_app.logger.warning("Could not read local HKJC statements: %s", exc)
        return jsonify({"error": "Could not read local HKJC statements. Check their format and backend logs."}), 503
    return jsonify(_summary(files, rows, unsupported, duplicates, conflicts, losses))


@football.route("/hkjc/review", methods=["GET"])
def hkjc_review():
    try:
        _, rows, _, _, _ = _read_statements()
        with _database() as db:
            losses = _confirmed_losses(db)
    except (OSError, UnicodeError, ValueError) as exc:
        current_app.logger.warning("Could not read local HKJC statements: %s", exc)
        return jsonify({"error": "Could not read local HKJC statements. Check their format and backend logs."}), 503
    return jsonify({"bets": [
        {"identity": row["identity"], "timestamp": row["timestamp"].isoformat(),
         "market": row["market"], "match": row["match"], "selection": row["selection"],
         "confirmed": row["identity"] in losses}
        for row in rows if row["credit"] is None
    ]})


@football.route("/hkjc/confirm-loss", methods=["POST"])
def hkjc_confirm_loss():
    data = request.get_json()
    identity = data.get("identity") if isinstance(data, dict) else None
    confirmed = data.get("confirmed") if isinstance(data, dict) else None
    if (not isinstance(identity, str) or re.fullmatch(r"[a-f0-9]{64}", identity) is None
            or type(confirmed) is not bool):
        return jsonify({"error": "A valid transaction identity and confirmation are required."}), 400
    try:
        _, rows, _, _, _ = _read_statements()
        if not any(row["identity"] == identity and row["credit"] is None for row in rows):
            return jsonify({"error": "This no-credit transaction is no longer available for confirmation."}), 409
        with _database() as db:
            _confirmed_losses(db)
            if confirmed:
                db.execute("INSERT OR IGNORE INTO hkjc_confirmed_losses (identity) VALUES (?)", (identity,))
            else:
                db.execute("DELETE FROM hkjc_confirmed_losses WHERE identity = ?", (identity,))
    except (OSError, UnicodeError, ValueError) as exc:
        current_app.logger.warning("Could not confirm local HKJC loss: %s", exc)
        return jsonify({"error": "Could not confirm the transaction. Check backend logs."}), 503
    return jsonify({"message": "Loss confirmation updated."})
