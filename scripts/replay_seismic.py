#!/usr/bin/env python
"""Replay data/processed/seismic_readings.json into the Fako Watch ingestion API.

Each reading is sent to POST /v1/ingest/seismic (PRD §7.1), one by one or one batch per event.
Without --endpoint the records are printed instead of sent, so this works before the backend exists.

Timing:
  * Events keep their original relative timing, divided by --speed.
  * --max-gap caps long quiet periods between events (the archive has hours between events).
  * Readings of one event keep their exact time differences between stations, because the
    backend triangulates from them. Only whole events are shifted, never single picks.

--shift-to-now rewrites recordedAt / pArrival / sArrival so each event looks like it is happening
at the moment it is sent, and adds a run suffix to readingId so repeated demos are not dropped by
the API's idempotency on readingId. The readings keep "source": "replay".

Standard library only (no extra dependencies).

CLI backup of the dashboard's "Replay real XB event" (simulation-start reads the same events from the
seismic_replay_events table). Readings sent here are stored with provenance "replay" and no simulation run id,
so "Reset simulation data" does not delete them.

Examples:
  python scripts/replay_seismic.py --max-gap 10 --shift-to-now                      # print only
  python scripts/replay_seismic.py --endpoint https://<project-ref>.supabase.co/functions/v1/ingest-station \
         --keys-file scripts/.device_keys.json --event xb_evt_20060215T003653 --shift-to-now --no-wait
  python scripts/replay_seismic.py --endpoint http://localhost:8080/v1/ingest/seismic \
         --api-key %FAKO_STATION_KEY% --speed 60 --max-gap 15 --shift-to-now --batch
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INPUT = PROJECT_ROOT / "data" / "processed" / "seismic_readings.json"
TIME_FIELDS = ("recordedAt", "pArrival", "sArrival")


def parse_iso(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def to_iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def log(msg: str) -> None:
    print(f"{datetime.now().strftime('%H:%M:%S')} {msg}", flush=True)


def load(path: Path, event_filter, limit):
    with path.open("r", encoding="utf-8") as f:
        doc = json.load(f)
    readings = doc["readings"] if isinstance(doc, dict) else doc
    ref_of = {}
    for ev in doc.get("events", []) if isinstance(doc, dict) else []:
        for rid in ev.get("readingIds", []):
            ref_of[rid] = ev["eventRef"]

    groups = {}
    for r in readings:
        ref = ref_of.get(r["readingId"], r["readingId"])
        if event_filter and ref not in event_filter:
            continue
        groups.setdefault(ref, []).append(r)
    events = []
    for ref, items in groups.items():
        items.sort(key=lambda r: r["pArrival"])
        events.append({"ref": ref, "t0": parse_iso(items[0]["pArrival"]), "readings": items})
    events.sort(key=lambda e: e["t0"])
    if limit:
        events = events[:limit]
    return doc, events


def schedule(events, speed: float, max_gap):
    """Adds 'offset' (seconds after replay start) to each event."""
    offset, prev = 0.0, None
    for ev in events:
        if prev is not None:
            gap = (ev["t0"] - prev).total_seconds() / speed
            if max_gap is not None:
                gap = min(gap, max_gap)
            offset += max(gap, 0.0)
        ev["offset"] = offset
        prev = ev["t0"]


def shifted(reading: dict, delta: timedelta, run_id: str) -> dict:
    out = json.loads(json.dumps(reading))
    for field in TIME_FIELDS:
        if out.get(field):
            out[field] = to_iso(parse_iso(out[field]) + delta)
    if out.get("waveform", {}).get("startTime"):
        out["waveform"]["startTime"] = to_iso(parse_iso(out["waveform"]["startTime"]) + delta)
    out["readingId"] = f"{reading['readingId']}_{run_id}"[:64]
    return out


def post(endpoint: str, payload, key, timeout: float, retries: int) -> tuple[bool, str]:
    body = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json", "User-Agent": "fako-watch-replay/1.0"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(endpoint, data=body, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return True, f"HTTP {resp.status}"
        except urllib.error.HTTPError as exc:
            detail = exc.read(300).decode("utf-8", "replace").strip()
            if exc.code < 500:  # client errors are not retried
                return False, f"HTTP {exc.code} {detail}"
            reason = f"HTTP {exc.code} {detail}"
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            reason = str(getattr(exc, "reason", exc))
        if attempt < retries:
            time.sleep(2 * attempt)
    return False, reason


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    p.add_argument("--endpoint", default=os.environ.get("FAKO_INGEST_SEISMIC_URL"),
                   help="ingestion URL, e.g. http://localhost:8080/v1/ingest/seismic (env FAKO_INGEST_SEISMIC_URL). "
                        "Without it, records are printed instead of sent.")
    p.add_argument("--api-key", default=os.environ.get("FAKO_STATION_KEY"),
                   help="sent as 'Authorization: Bearer <key>' (env FAKO_STATION_KEY)")
    p.add_argument("--keys-file", type=Path, help='JSON map of per-station keys, e.g. {"XB_CM09": "..."} (PRD: one key per station)')
    p.add_argument("--speed", type=float, default=1.0, help="replay speed factor (default: %(default)s = real time)")
    p.add_argument("--max-gap", type=float, default=None, help="cap the wait between events, seconds (after --speed)")
    p.add_argument("--shift-to-now", action="store_true", help="make timestamps look live")
    p.add_argument("--batch", action="store_true", help="send each event's readings as one JSON array")
    p.add_argument("--event", action="append", help="replay only this eventRef (repeatable)")
    p.add_argument("--limit", type=int, help="replay only the first N events")
    p.add_argument("--no-wait", action="store_true", help="send everything immediately")
    p.add_argument("--timeout", type=float, default=10.0)
    p.add_argument("--retries", type=int, default=3)
    args = p.parse_args()
    if args.speed <= 0:
        p.error("--speed must be positive")

    if not args.input.exists():
        print(f"Input not found: {args.input}. Run scripts/detect_events.py first.", file=sys.stderr)
        return 1
    doc, events = load(args.input, set(args.event or []), args.limit)
    if not events:
        print("No readings to replay.", file=sys.stderr)
        return 1
    keys = json.loads(args.keys_file.read_text(encoding="utf-8")) if args.keys_file else {}
    schedule(events, args.speed, args.max_gap)

    n_readings = sum(len(e["readings"]) for e in events)
    provenance = doc.get("provenance", "unknown") if isinstance(doc, dict) else "unknown"
    mode = f"POST {args.endpoint}" if args.endpoint else "PRINT ONLY (no --endpoint)"
    log(f"Replaying {n_readings} readings in {len(events)} events, provenance '{provenance}', mode: {mode}")
    log(f"speed x{args.speed:g}, max gap {args.max_gap if args.max_gap is not None else 'none'}, "
        f"shift-to-now {'on' if args.shift_to_now else 'off'}, total ~{events[-1]['offset']:.0f}s")
    if args.endpoint and not (args.api_key or keys):
        log("WARNING: no API key given; requests are sent without an Authorization header")

    run_id = "r" + datetime.now(timezone.utc).strftime("%y%m%d%H%M%S")
    start = time.monotonic()
    ok = failed = 0
    try:
        for ev in events:
            if not args.no_wait:
                wait = start + ev["offset"] - time.monotonic()
                if wait > 0:
                    time.sleep(wait)
            delta = (datetime.now(timezone.utc) - ev["t0"]) if args.shift_to_now else timedelta(0)
            out = [shifted(r, delta, run_id) if args.shift_to_now else r for r in ev["readings"]]
            log(f"event {ev['ref']} ({len(out)} stations, original {to_iso(ev['t0'])})")

            if args.batch and keys:
                # One key per station (ingest-station checks every reading's station): one batch per station.
                by_station = {}
                for r in out:
                    by_station.setdefault(r["stationId"], []).append(r)
                chunks = [(items, keys.get(st, args.api_key)) for st, items in by_station.items()]
            elif args.batch:
                chunks = [(out, args.api_key)]
            else:
                chunks = []
                for r in out:
                    chunks.append((r, keys.get(r["stationId"], args.api_key)))
            for i, (payload, key) in enumerate(chunks):
                if not args.batch and not args.no_wait and i > 0:
                    # keep the real spacing between stations' picks inside an event (scaled by speed)
                    gap = (parse_iso(payload["pArrival"]) - parse_iso(chunks[i - 1][0]["pArrival"])).total_seconds() / args.speed
                    if gap > 0:
                        time.sleep(gap)
                if not args.endpoint:
                    print(json.dumps(payload, separators=(",", ":")), flush=True)
                    ok += len(payload) if args.batch else 1
                    continue
                success, info = post(args.endpoint, payload, key, args.timeout, args.retries)
                count = len(payload) if args.batch else 1
                label = "batch" if args.batch else payload["readingId"]
                if success:
                    ok += count
                    log(f"  sent {label}: {info}")
                else:
                    failed += count
                    log(f"  FAILED {label}: {info}")
    except KeyboardInterrupt:
        log("Interrupted.")
    log(f"Done: {ok} reading(s) {'sent' if args.endpoint else 'printed'}, {failed} failed")
    return 0 if failed == 0 or ok > 0 else 2


if __name__ == "__main__":
    sys.exit(main())
