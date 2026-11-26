"""Read a bounded page of immutable run events. No writes."""
import json
from pathlib import Path
import re
import sys


def read_page(run_path, cursor):
    journal = Path(run_path) / ".research-trail"
    if journal.is_symlink():
        raise ValueError("Journal cannot be a symlink")
    try:
        files = {entry.name: entry for entry in journal.iterdir()
                 if re.fullmatch(r"[0-9]{9}\.json", entry.name)}
    except FileNotFoundError:
        return {"events": [], "missing": True, "gap": False, "more": False}
    latest = max((int(name[:-5]) for name in files), default=0)
    events = []
    for seq in range(cursor + 1, min(latest, cursor + 32) + 1):
        entry = files.get(f"{seq:09d}.json")
        if entry is None or entry.is_symlink() or not entry.is_file():
            return {"events": events, "missing": False, "gap": True, "more": False}
        try:
            with entry.open("rb") as file:
                payload = file.read(12001)
            if len(payload) > 12000:
                raise ValueError("Event too large")
            events.append(json.loads(payload))
        except (OSError, ValueError):
            return {"events": events, "missing": False, "gap": True, "more": False}
    return {"events": events, "missing": False, "gap": latest < cursor, "more": latest > cursor + len(events)}


if __name__ == "__main__":
    print(json.dumps(read_page(sys.argv[1], int(sys.argv[2])), separators=(",", ":")))
