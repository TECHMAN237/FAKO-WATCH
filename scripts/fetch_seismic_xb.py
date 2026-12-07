#!/usr/bin/env python
"""Download a small, demo-sized set of real seismic data around Mount Cameroon.

Primary source: FDSN temporary network XB (2005-2007), "Broadband Seismic Investigation of the
Cameroon Volcanic Line", served free by EarthScope/IRIS FDSN web services (no API key).

Demo-sized by design (full-day requests were far too slow on a weak connection):
  * only the --max-stations XB stations closest to the summit (default 5; 3 exist within 1 degree),
  * vertical channel only (BHZ, or HHZ), one location code per station,
  * short windows (--window-minutes, default 60), never full days,
  * Client("IRIS", timeout=30), 2 attempts per request, failures are skipped,
  * stops when --budget-minutes or --max-mb is reached.

Windows are given as YYYY-MM-DDTHH (window starts at HH:00 UTC). The defaults are the two hours
of 2006-02-15 that contain the three events detected in the archive (00:36, 08:02 and 08:43 UTC).

Outputs (data/raw/seismic/, not committed):
  stations_xb.xml            StationXML, level=channel (reused if present; --refresh-metadata to redo)
  stations_xb_response.xml   StationXML, level=response, used for peak ground velocity (reused if present)
  xb_YYYY-MM-DDTHH.mseed     miniSEED, one file per window
  fetch_manifest.json        what was requested and what came back

Fallback: if no XB waveform data can be downloaded at all, the script downloads GEOSCOPE station
G.EDA (Edea, Cameroon) for recent windows instead and says so in the log and the manifest.

Examples:
  python scripts/fetch_seismic_xb.py
  python scripts/fetch_seismic_xb.py 2006-04-15T03 2006-04-15T04 --budget-minutes 5
  python scripts/fetch_seismic_xb.py --fallback-only
"""
from __future__ import annotations

import argparse
import socket
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from seismic_common import (
    G_EDA, MANIFEST_PATH, RAW_DIR, SUMMIT_LAT, SUMMIT_LON, XB, distance_km, read_json, setup_logging, write_json,
)

try:
    from obspy import Stream, UTCDateTime, read_inventory
    from obspy.clients.fdsn import Client
    from obspy.clients.fdsn.header import FDSNException, FDSNNoDataException
except ImportError:  # pragma: no cover
    sys.exit("ObsPy is not installed. Run: .venv\\Scripts\\python -m pip install -r requirements.txt")

log = setup_logging()

DEFAULT_WINDOWS = ["2006-02-15T00", "2006-02-15T08"]
DEFAULT_FALLBACK_WINDOWS = ["2024-03-15T00", "2024-06-15T00", "2024-09-15T00"]
# "IRIS" is ObsPy's alias for service.iris.edu, now EarthScope; the others are tried if it fails.
DATA_CENTRES = ["IRIS", "https://service.earthscope.org", "RESIF"]


def make_client(timeout: int, centres=DATA_CENTRES):
    for centre in centres:
        try:
            client = Client(centre, timeout=timeout)
            log.info("Connected to FDSN data centre %s (timeout %ds)", centre, timeout)
            return client
        except Exception as exc:
            log.warning("Could not connect to %s: %s", centre, str(exc).splitlines()[0] if str(exc) else exc)
    return None


def attempt(what: str, func, attempts: int, *args, **kwargs):
    """Calls func up to `attempts` times on network errors. FDSNNoDataException is raised at once."""
    for i in range(1, attempts + 1):
        try:
            return func(*args, **kwargs)
        except FDSNNoDataException:
            raise
        except (FDSNException, socket.timeout, TimeoutError, ConnectionError, OSError) as exc:
            msg = str(exc).splitlines()[0] if str(exc) else exc.__class__.__name__
            if "No data" in msg or "204" in msg:
                raise FDSNNoDataException(msg) from exc
            if i == attempts:
                raise
            log.warning("%s failed (%s), attempt %d/%d", what, msg, i + 1, attempts)
            time.sleep(2)


def parse_window(text: str) -> UTCDateTime:
    for fmt in ("%Y-%m-%dT%H", "%Y-%m-%dT%H:%M", "%Y-%m-%d"):
        try:
            return UTCDateTime(datetime.strptime(text, fmt).replace(tzinfo=timezone.utc))
        except ValueError:
            continue
    raise argparse.ArgumentTypeError(f"invalid window {text!r}, expected YYYY-MM-DDTHH")


def window_label(t: UTCDateTime) -> str:
    return t.strftime("%Y-%m-%dT%H") if t.minute == 0 else t.strftime("%Y-%m-%dT%H%M")


def load_or_fetch_inventory(client, args, network, station, suffix, out_dir: Path):
    path = out_dir / f"stations_{suffix}.xml"
    rpath = out_dir / f"stations_{suffix}_response.xml"
    query = dict(network=network, station=station, channel=args.channel)
    if network == XB["network"]:
        query.update(latitude=args.lat, longitude=args.lon, maxradius=args.max_radius,
                     starttime=UTCDateTime(args.meta_start), endtime=UTCDateTime(args.meta_end))

    if path.exists() and not args.refresh_metadata:
        inv = read_inventory(str(path))
        log.info("Reusing %s (%d stations)", path.name, sum(len(n) for n in inv))
    else:
        inv = attempt(f"station metadata {network}", client.get_stations, args.attempts, level="channel", **query)
        inv.write(str(path), format="STATIONXML")
        log.info("Saved %s (%d stations)", path.name, sum(len(n) for n in inv))
    if not rpath.exists() or args.refresh_metadata:
        try:
            resp = attempt(f"instrument responses {network}", client.get_stations, args.attempts, level="response", **query)
            resp.write(str(rpath), format="STATIONXML")
            log.info("Saved %s", rpath.name)
        except Exception as exc:
            log.warning("Instrument responses not saved (%s); pgvCmS will be omitted.", str(exc).splitlines()[0])
    return inv


def closest_stations(inventory, network: str, t: UTCDateTime, max_stations: int):
    """Station codes active at time t, closest to the summit first."""
    found = {}
    for net in inventory.select(network=network):
        for sta in net:
            active = any(
                (c.start_date or UTCDateTime(0)) <= t and (c.end_date is None or c.end_date > t) for c in sta
            )
            if active:
                found[sta.code] = distance_km(SUMMIT_LAT, SUMMIT_LON, sta.latitude, sta.longitude)
    return [code for code, _ in sorted(found.items(), key=lambda kv: kv[1])][:max_stations]


def one_location_per_station(st: Stream) -> Stream:
    keep = Stream()
    for code in sorted({tr.stats.station for tr in st}):
        traces = st.select(station=code)
        best = max(traces, key=lambda tr: (tr.stats.sampling_rate, tr.stats.npts))
        keep += traces.select(location=best.stats.location, channel=best.stats.channel)
    return keep


def fetch_window(client, args, network, stations, t0: UTCDateTime, prefix: str, out_dir: Path, budget) -> dict:
    label = window_label(t0)
    path = out_dir / f"{prefix}_{label}.mseed"
    rec = {"window": label, "minutes": args.window_minutes, "file": path.name, "stations": {}}
    if path.exists() and not args.force:
        log.info("%s exists, reused", path.name)
        rec.update(status="cached", bytes=path.stat().st_size)
        return rec

    stream = Stream()
    t1 = t0 + args.window_minutes * 60
    for code in stations:
        if budget.exhausted():
            log.warning("Time budget reached, skipping the remaining stations")
            rec["stations"][code] = {"status": "skipped_budget"}
            continue
        what = f"{network}.{code} {args.channel} {label}"
        try:
            st = attempt(what, client.get_waveforms, args.attempts, network, code, "*", args.channel, t0, t1)
            st = one_location_per_station(st)
            n = sum(tr.stats.npts for tr in st)
            log.info("  %-34s %7d samples %s", what, n, ", ".join(sorted({f"{tr.stats.location}.{tr.stats.channel}" for tr in st})))
            rec["stations"][code] = {"status": "ok", "samples": n}
            stream += st
        except FDSNNoDataException:
            log.info("  %-34s no data", what)
            rec["stations"][code] = {"status": "no_data"}
        except Exception as exc:
            msg = str(exc).splitlines()[0] if str(exc) else exc.__class__.__name__
            log.warning("  %-34s skipped: %s", what, msg)
            rec["stations"][code] = {"status": "error", "error": msg}

    if not stream:
        rec["status"] = "no_data"
        return rec
    stream.write(str(path), format="MSEED")
    rec.update(status="ok", bytes=path.stat().st_size)
    log.info("Saved %s (%.2f MB, %d station(s))", path.name, rec["bytes"] / 1e6, len(stream))
    return rec


class Budget:
    def __init__(self, minutes: float, max_mb: float, out_dir: Path):
        self.deadline = time.monotonic() + minutes * 60
        self.max_bytes = max_mb * 1e6
        self.out_dir = out_dir
        self.start_bytes = self.bytes_now()

    def bytes_now(self) -> int:
        return sum(p.stat().st_size for p in self.out_dir.glob("*.mseed"))

    def downloaded(self) -> int:
        return self.bytes_now() - self.start_bytes

    def exhausted(self) -> bool:
        return time.monotonic() > self.deadline or self.downloaded() > self.max_bytes


def run(network, windows, stations_for, client, args, out_dir, prefix, budget, section):
    ok = 0
    for text in windows:
        if budget.exhausted():
            log.warning("Budget reached (time or size), not downloading %s", text)
            section["windows"].append({"window": text, "status": "skipped_budget"})
            continue
        t0 = parse_window(text)
        stations = stations_for(t0)
        log.info("%s: %d station(s): %s", text, len(stations), ", ".join(stations) or "none")
        if not stations:
            section["windows"].append({"window": text, "status": "no_active_station"})
            continue
        rec = fetch_window(client, args, network, stations, t0, prefix, out_dir, budget)
        section["windows"].append(rec)
        ok += rec["status"] in ("ok", "cached")
    return ok


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("windows", nargs="*", default=DEFAULT_WINDOWS, help="window starts, YYYY-MM-DDTHH (default: %(default)s)")
    p.add_argument("--window-minutes", type=int, default=60, help="window length (default: %(default)s, max 180)")
    p.add_argument("--channel", default="BHZ,HHZ", help="vertical channels to request (default: %(default)s)")
    p.add_argument("--max-stations", type=int, default=5, help="closest stations to use (default: %(default)s)")
    p.add_argument("--lat", type=float, default=SUMMIT_LAT)
    p.add_argument("--lon", type=float, default=SUMMIT_LON)
    p.add_argument("--max-radius", type=float, default=1.0, help="degrees around the summit (default: %(default)s)")
    p.add_argument("--meta-start", default=XB["metadata_start"])
    p.add_argument("--meta-end", default=XB["metadata_end"])
    p.add_argument("--timeout", type=int, default=30, help="seconds per request (default: %(default)s)")
    p.add_argument("--attempts", type=int, default=2, help="attempts per request (default: %(default)s)")
    p.add_argument("--budget-minutes", type=float, default=10.0, help="stop downloading after this (default: %(default)s)")
    p.add_argument("--max-mb", type=float, default=20.0, help="stop after downloading this much (default: %(default)s)")
    p.add_argument("--out-dir", type=Path, default=RAW_DIR)
    p.add_argument("--refresh-metadata", action="store_true", help="download StationXML again even if present")
    p.add_argument("--force", action="store_true", help="download a window again even if its file exists")
    p.add_argument("--no-fallback", action="store_true", help="never fall back to G.EDA")
    p.add_argument("--fallback-only", action="store_true", help="skip XB and download G.EDA (for testing)")
    p.add_argument("--fallback-windows", nargs="+", default=DEFAULT_FALLBACK_WINDOWS)
    args = p.parse_args()
    if not 1 <= args.window_minutes <= 180:
        p.error("--window-minutes must be between 1 and 180 (full days are too slow)")

    out_dir = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / MANIFEST_PATH.name
    manifest = read_json(manifest_path, default={}) or {}
    manifest["lastRun"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest["request"] = {"windows": args.windows, "windowMinutes": args.window_minutes, "channel": args.channel,
                           "maxStations": args.max_stations, "maxRadiusDeg": args.max_radius}
    budget = Budget(args.budget_minutes, args.max_mb, out_dir)

    xb_ok = 0
    if not args.fallback_only:
        client = make_client(args.timeout)
        if client is None:
            log.error("No FDSN data centre reachable.")
        else:
            try:
                inv = load_or_fetch_inventory(client, args, XB["network"], "*", "xb", out_dir)
                manifest["xb"] = {"windows": []}
                xb_ok = run(XB["network"], args.windows, lambda t: closest_stations(inv, XB["network"], t, args.max_stations),
                            client, args, out_dir, "xb", budget, manifest["xb"])
            except Exception as exc:
                log.error("XB metadata unavailable: %s", str(exc).splitlines()[0])
        log.info("XB: %d of %d window(s) have data", xb_ok, len(args.windows))

    fb_ok = 0
    if args.fallback_only or (xb_ok == 0 and not args.no_fallback):
        log.warning("=" * 70)
        log.warning("FALLBACK: downloading GEOSCOPE station G.EDA (Edea, Cameroon) instead of XB")
        log.warning("=" * 70)
        client = make_client(args.timeout, centres=["IRIS", "RESIF"])
        manifest["fallback"] = {"used": True, "network": "G", "station": "EDA", "windows": []}
        if client is not None:
            try:
                load_or_fetch_inventory(client, args, G_EDA["network"], G_EDA["station"], "g_eda", out_dir)
            except Exception as exc:
                log.error("G.EDA metadata unavailable: %s", str(exc).splitlines()[0])
            fb_ok = run(G_EDA["network"], args.fallback_windows, lambda t: [G_EDA["station"]],
                        client, args, out_dir, "g_eda", budget, manifest["fallback"])
        log.warning("FALLBACK used: %d window(s) of G.EDA data. Provenance will be 'real_g_eda'.", fb_ok)
    else:
        manifest["fallback"] = {"used": False}

    write_json(manifest_path, manifest)
    log.info("Downloaded %.2f MB this run. Manifest: %s", budget.downloaded() / 1e6, manifest_path.name)
    return 0 if (xb_ok or fb_ok) else 1


if __name__ == "__main__":
    sys.exit(main())
