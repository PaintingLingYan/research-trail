"""Append one Research Trail event in this run's own directory."""
import argparse
import datetime
import json
import math
import os
from pathlib import Path
import re
import tempfile
import uuid


def text(value, limit):
    return isinstance(value, str) and bool(value.strip()) and len(value.encode("utf-16-le")) <= limit * 2


def integer(value, minimum, maximum):
    return type(value) is int and minimum <= value <= maximum


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def validate_data(kind, data, run_id):
    if kind == "start":
        return (text(data.get("experimentCode"), 11) and re.fullmatch(r"EXP[0-9]{3,8}", data["experimentCode"])
                and text(data.get("title"), 100) and text(data.get("versionTitle"), 100)
                and integer(data.get("version"), 1, 99999999) and integer(data.get("repetition"), 1, 99999999)
                and ("heartbeatSeconds" not in data or integer(data["heartbeatSeconds"], 5, 86400))
                and ("changes" not in data or text(data["changes"], 2500))
                and ("recordId" not in data or text(data["recordId"], 240))
                and ("retryOf" not in data or (str(uuid.UUID(data["retryOf"])) == data["retryOf"] and data["retryOf"] != run_id)))
    if kind == "heartbeat":
        return not data
    if kind == "progress":
        return (text(data.get("phase"), 70) and text(data.get("unit"), 30)
                and number(data.get("current")) and number(data.get("total"))
                and 0 <= data["current"] <= data["total"] and data["total"] > 0)
    if kind == "metric":
        key = data.get("metricKey")
        if "metricKey" in data or "aggregation" in data:
            if not (isinstance(key, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,39}", key)
                    and data.get("aggregation") in ("pooled", "fold_mean", "overall")):
                return False
        return (text(data.get("name"), 70) and text(data.get("unit"), 30) and text(data.get("scope"), 100)
                and number(data.get("value")) and ("step" not in data or integer(data["step"], 0, 2**53 - 1)))
    if kind == "result":
        result = data.get("path")
        return (text(result,500) and not re.search(r"[:\\\x00-\x1f]",result)
                and all(part not in ("", ".", "..") for part in result.split("/")))
    if kind == "finish":
        interrupted = data.get("interrupted", False)
        return integer(data.get("exitCode"), -255, 255) and type(interrupted) is bool and (not interrupted or data["exitCode"] != 0)
    if kind == "verification":
        return data.get("status") in ("verified", "rejected") and integer(data.get("resultSeq"), 2, 999999999)
    return False


def append_event(run_dir, run_id, kind, **data):
    run_id = str(uuid.UUID(run_id))
    if not validate_data(kind, data, run_id):
        raise ValueError("Invalid data for this event")
    journal = Path(run_dir).resolve(strict=True) / ".research-trail"
    journal.mkdir(exist_ok=True)
    if journal.is_symlink() or not journal.is_dir():
        raise ValueError("Expected a journal owned by this run")
    numbers = [int(file.stem) for file in journal.iterdir()
               if re.fullmatch(r"[0-9]{9}\.json", file.name)]
    seq = max(numbers, default=0) + 1
    if (seq == 1) != (kind == "start") or seq > 999999999:
        raise ValueError("Write one start event before other events")
    if seq > 1:
        start = json.loads((journal / "000000001.json").read_text(encoding="utf-8"))
        if start["runId"] != run_id:
            raise ValueError("Run ID does not match the journal")
    if kind in ("heartbeat", "progress", "finish", "verification"):
        finish = result = None
        for number in sorted(numbers, reverse=True):
            entry = json.loads((journal / f"{number:09d}.json").read_text(encoding="utf-8"))
            if entry["type"] == "finish" and finish is None:
                finish = entry
            if entry["type"] == "result" and result is None:
                result = entry
            if finish is not None and (kind != "verification" or result is not None):
                break
        if kind == "verification":
            if not finish or finish["data"]["exitCode"] != 0 or not result or result["seq"] != data["resultSeq"]:
                raise ValueError("Verification requires a successful exit and the current result sequence")
        elif finish is not None:
            raise ValueError("The run already recorded an exit")
    event = {"schema": 1, "runId": run_id, "seq": seq,
             "at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
             "type": kind, "data": data}
    payload = json.dumps(event, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(payload) > 12000:
        raise ValueError("Event exceeds 12,000 bytes")
    fd, temp = tempfile.mkstemp(dir=journal, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        # Publish without replacing an event if two producers race for a sequence.
        target = journal / f"{seq:09d}.json"
        if os.name == "nt":
            os.rename(temp, target)
            temp = None
        else:
            os.link(temp, target)
        if os.name == "posix":
            directory = os.open(journal, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        if temp is not None:
            os.unlink(temp)
    return event


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_dir")
    parser.add_argument("run_id")
    parser.add_argument("type", choices=("start", "heartbeat", "progress", "metric", "result", "finish", "verification"))
    parser.add_argument("--data-file", type=Path, help="UTF-8 JSON object with event fields")
    args = parser.parse_args()
    data = json.loads(args.data_file.read_text(encoding="utf-8-sig")) if args.data_file else {}
    print(append_event(args.run_dir, args.run_id, args.type, **data)["seq"])
