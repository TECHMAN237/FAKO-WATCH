#!/usr/bin/env python
"""Detect seismic events in the downloaded day files and export them for Fako Watch.

For every waveform file (data/raw/seismic/xb_YYYY-MM-DDTHH.mseed or a full-day xb_YYYY-MM-DD.mseed):
  1. keeps one vertical channel per station (sample rate >= --min-sample-rate),
  2. band-pass filters it (--freqmin to --freqmax, default 2-10 Hz),
  3. runs coincidence_trigger("recstalta") and keeps events seen by >= --min-stations stations,
  4. for each event and station: P arrival (STA/LTA onset refined with an AIC picker), peak amplitude
     (counts, band-passed trace), dominant frequency (FFT around the pick) and, when instrument
     responses are available, peak ground velocity (cm/s). S arrival is null: only vertical
     components are downloaded, so S cannot be picked reliably.

Outputs:
  data/processed/seismic_readings.json   envelope + readings[]; each reading follows the PRD
                                          SeismicReading contract (Fako_Watch_PRD.md §14.2)
  data/processed/seismic_stations.json   station positions for the dashboard map

Tune the thresholds with --no-export, which only prints how many events were found per day:
  python scripts/detect_events.py --no-export --thr-on 3.0 --thr-off 1.0 --sta 0.5 --lta 10
"""
from __future__ import annotations

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from seismic_common import (
    G_EDA, MANIFEST_PATH, PROCESSED_DIR, RAW_DIR, REGION_ID, SCHEMA_VERSION, SUMMIT_LAT, SUMMIT_LON, XB,
    distance_km, iso_utc, read_json, setup_logging, station_key, write_json,
)

try:
    from obspy import Stream, UTCDateTime, read, read_inventory
    from obspy.signal.trigger import aic_simple, coincidence_trigger, recursive_sta_lta
except ImportError:  # pragma: no cover
    sys.exit("ObsPy is not installed. Run: .venv\\Scripts\\python -m pip install -r requirements.txt")

log = setup_logging()

DATASETS = {
    "xb": {**XB, "prefix": "xb", "inventory": "stations_xb.xml", "response": "stations_xb_response.xml"},
    "g_eda": {**G_EDA, "prefix": "g_eda", "inventory": "stations_g_eda.xml", "response": "stations_g_eda_response.xml"},
}
CHANNEL_PREFERENCE = ["HHZ", "BHZ", "EHZ", "SHZ"]


# ----------------------------------------------------------------------------- station metadata

def load_stations(path: Path) -> dict:
    inv = read_inventory(str(path))
    stations = {}
    for net in inv:
        for sta in net:
            chans = sorted({c.code for c in sta})
            rates = sorted({float(c.sample_rate) for c in sta if c.sample_rate})
            sensors = sorted({c.sensor.description for c in sta if c.sensor and c.sensor.description})
            starts = [c.start_date for c in sta if c.start_date]
            ends = [c.end_date for c in sta if c.end_date]
            stations[(net.code, sta.code)] = {
                "stationId": station_key(net.code, sta.code),
                "network": net.code,
                "station": sta.code,
                "latitude": round(float(sta.latitude), 5),
                "longitude": round(float(sta.longitude), 5),
                "elevationM": float(sta.elevation),
                "distanceKmFromSummit": round(distance_km(SUMMIT_LAT, SUMMIT_LON, sta.latitude, sta.longitude), 1),
                "channels": chans,
                "sampleRatesHz": rates,
                "sensor": "; ".join(sensors) or None,
                "operatingFrom": iso_utc(min(starts)) if starts else None,
                "operatingTo": iso_utc(max(ends)) if ends else None,
            }
    return stations


# ----------------------------------------------------------------------------- signal processing

def one_vertical_per_station(st: Stream, min_rate: float) -> Stream:
    keep = Stream()
    by_station = {}
    for tr in st:
        if tr.stats.channel[-1] != "Z" or tr.stats.sampling_rate < min_rate:
            continue
        by_station.setdefault((tr.stats.network, tr.stats.station), []).append(tr)
    for traces in by_station.values():
        def rank(tr):
            code = tr.stats.channel
            return (CHANNEL_PREFERENCE.index(code) if code in CHANNEL_PREFERENCE else 99, -tr.stats.sampling_rate)
        best = min(traces, key=rank)
        keep += Stream([t for t in traces if t.id == best.id])
    return keep


def prepare(st: Stream, args):
    """Returns (raw, filtered). raw keeps gaps as masked arrays; filtered fills gaps with zeros."""
    st = one_vertical_per_station(st, args.min_sample_rate)
    st.merge(method=1, fill_value=None)
    raw = st.copy()
    filt = Stream()
    for seg in st.copy().split():
        if seg.stats.npts < seg.stats.sampling_rate * args.lta * 3:
            continue
        seg.data = seg.data.astype(np.float64)
        seg.detrend("demean")
        seg.detrend("linear")
        seg.taper(max_percentage=0.05, max_length=30)
        seg.filter("bandpass", freqmin=args.freqmin, freqmax=args.freqmax, corners=4, zerophase=True)
        filt += seg
    filt.merge(method=1, fill_value=0)
    return raw, filt


def pick_p(tr_filt, search_start: UTCDateTime, search_end: UTCDateTime, args):
    """Onset of the strongest STA/LTA peak between search_start and search_end, refined with AIC.

    Taking the strongest peak, not the first threshold crossing, avoids picking noise blips.
    Returns UTCDateTime or None when no STA/LTA value reaches --thr-on in the window.
    """
    fs = tr_filt.stats.sampling_rate
    w = tr_filt.slice(search_start - args.lta - 30, search_end + 10)
    if w.stats.npts < fs * (args.lta + 5):
        return None
    data = np.asarray(w.data, dtype=np.float64)
    cft = recursive_sta_lta(data, max(1, int(args.sta * fs)), max(2, int(args.lta * fs)))
    i0 = max(0, int((search_start - w.stats.starttime) * fs))
    i1 = min(len(cft), int((search_end - w.stats.starttime) * fs) + 1)
    if i1 <= i0 or cft[i0:i1].max() < args.thr_on:
        return None
    i_max = i0 + int(np.argmax(cft[i0:i1]))
    i_on = i_max
    while i_on > i0 and cft[i_on - 1] >= args.thr_on:  # walk back to where this trigger switched on
        i_on -= 1
    a0, a1 = max(0, i_on - int(3 * fs)), min(len(data), i_on + int(1 * fs))
    i_p = i_on
    if a1 - a0 > 20:
        aic = aic_simple(data[a0:a1])
        k = int(np.argmin(aic[2:-2])) + 2  # ignore the unstable window edges
        i_p = a0 + k
    return w.stats.starttime + i_p / fs


def contiguous(tr_raw, t1, t2):
    w = tr_raw.slice(t1, t2).copy()
    if w.stats.npts < 4:
        return None
    if np.ma.isMaskedArray(w.data):
        if np.ma.count_masked(w.data):
            return None
        w.data = w.data.filled()
    w.data = w.data.astype(np.float64)
    return w


def signal_to_noise(tr_filt, t_p, args):
    """Peak |amplitude| in the first --snr-window seconds after P over the noise std before P."""
    noise = tr_filt.slice(t_p - 11, t_p - 1).data
    signal = tr_filt.slice(t_p, t_p + args.snr_window).data
    if len(noise) < 10 or len(signal) < 2:
        return None
    std = float(np.std(noise))
    return float(np.max(np.abs(signal)) / std) if std > 0 else None


def peak_amplitude(tr_filt, t_p, seconds):
    w = tr_filt.slice(t_p, t_p + seconds)
    if w.stats.npts == 0:
        return None
    return float(np.max(np.abs(w.data)))


def dominant_frequency(tr_raw, tr_filt, t_p, args):
    for source in (tr_raw, tr_filt):
        w = contiguous(source, t_p - 1.0, t_p + 3.0)
        if w is None:
            continue
        fs = w.stats.sampling_rate
        x = w.data - w.data.mean()
        x = x * np.hanning(len(x))
        spec = np.abs(np.fft.rfft(x))
        freqs = np.fft.rfftfreq(len(x), d=1.0 / fs)
        band = (freqs >= args.fft_fmin) & (freqs <= min(args.fft_fmax, 0.45 * fs))
        if band.any() and spec[band].max() > 0:
            return float(freqs[band][np.argmax(spec[band])])
    return None


def peak_ground_velocity_cms(tr_raw, t_p, inventory, seconds):
    if inventory is None:
        return None
    w = contiguous(tr_raw, t_p - 60, t_p + 60)
    if w is None:
        return None
    fs = w.stats.sampling_rate
    try:
        w.remove_response(inventory=inventory, output="VEL", pre_filt=(0.5, 1.0, 0.4 * fs, 0.45 * fs), water_level=None)
    except Exception as exc:
        log.debug("response removal failed for %s: %s", w.id, exc)
        return None
    seg = w.slice(t_p, t_p + seconds)
    if seg.stats.npts == 0:
        return None
    return float(np.max(np.abs(seg.data)) * 100.0)  # m/s -> cm/s


def significant(x, digits=4):
    return float(f"{x:.{digits}g}")


# ----------------------------------------------------------------------------- catalog check

def catalog_check(events, readings, args) -> dict:
    """Labels detections that match a USGS catalog earthquake (predicted vs observed first P).

    Queries, per day: M >= --catalog-min-mag worldwide and M >= 2.0 within 15 degrees of the summit.
    Predicted arrival = origin time + first P-type phase from the iasp91 model at the first station.
    Returns a summary dict. Never fails the run: without network the events keep catalogMatch=null.
    """
    from obspy.clients.fdsn import Client
    from obspy.geodetics import locations2degrees
    from obspy.taup import TauPyModel

    summary = {"provider": "USGS ComCat", "checked": False, "matched": 0, "toleranceS": args.catalog_tolerance}
    if not events:
        return summary
    try:
        client = Client("USGS", timeout=60)
    except Exception as exc:
        log.warning("Catalog check skipped (USGS unreachable): %s", exc)
        summary["error"] = str(exc)
        return summary

    model = TauPyModel("iasp91")
    by_id = {r["readingId"]: r for r in readings}
    days = sorted({ev["firstPArrival"][:10] for ev in events})
    catalog = []
    for day in days:
        t0 = UTCDateTime(day) - 3600
        t1 = UTCDateTime(day) + 86400
        for query in (
            dict(minmagnitude=args.catalog_min_mag),
            dict(minmagnitude=2.0, latitude=SUMMIT_LAT, longitude=SUMMIT_LON, maxradius=15.0),
        ):
            try:
                cat = client.get_events(starttime=t0, endtime=t1, orderby="time-asc", **query)
                catalog.extend(cat)
            except Exception as exc:  # FDSNNoDataException when the query is empty
                if "No data" not in str(exc):
                    log.warning("USGS query for %s failed: %s", day, str(exc).splitlines()[0])
    summary["checked"] = True
    summary["catalogEventsConsidered"] = len({str(e.resource_id) for e in catalog})

    seen = set()
    unique = []
    for e in catalog:
        if str(e.resource_id) not in seen:
            seen.add(str(e.resource_id))
            unique.append(e)

    for ev in events:
        first = by_id[ev["readingIds"][0]]
        sta_lat, sta_lon = first["location"]["latitude"], first["location"]["longitude"]
        observed = UTCDateTime(ev["firstPArrival"])
        best = None
        for e in unique:
            origin = e.preferred_origin() or (e.origins[0] if e.origins else None)
            if origin is None or abs(origin.time - observed) > 3 * 3600:
                continue
            dist = locations2degrees(origin.latitude, origin.longitude, sta_lat, sta_lon)
            depth = max((origin.depth or 10000.0) / 1000.0, 0.0)
            try:
                arrivals = model.get_travel_times(source_depth_in_km=depth, distance_in_degree=dist, phase_list=["ttp"])
            except Exception:
                continue
            if not arrivals:
                continue
            predicted = origin.time + arrivals[0].time
            residual = float(observed - predicted)
            if abs(residual) <= args.catalog_tolerance and (best is None or abs(residual) < abs(best["residualS"])):
                mag = e.preferred_magnitude() or (e.magnitudes[0] if e.magnitudes else None)
                desc = e.event_descriptions[0].text if e.event_descriptions else None
                best = {
                    "provider": "usgs",
                    "id": str(e.resource_id).split("eventid=")[-1].split("&")[0].split("/")[-1],
                    "originTime": iso_utc(origin.time),
                    "latitude": round(float(origin.latitude), 3),
                    "longitude": round(float(origin.longitude), 3),
                    "depthKm": round(depth, 1),
                    "magnitude": round(float(mag.mag), 1) if mag else None,
                    "magnitudeType": mag.magnitude_type if mag else None,
                    "place": desc,
                    "distanceDeg": round(float(dist), 2),
                    "phase": arrivals[0].name,
                    "predictedArrival": iso_utc(predicted),
                    "residualS": round(residual, 2),
                }
        ev["catalogMatch"] = best
        if best:
            summary["matched"] += 1
    return summary


# ----------------------------------------------------------------------------- main loop

def detect_day(path: Path, ds, stations, resp_inv, args):
    st = read(str(path))
    raw, filt = prepare(st, args)
    codes = sorted({tr.stats.station for tr in filt})
    min_sta = args.min_stations
    if len(codes) < min_sta:
        if ds["prefix"] == "g_eda" and codes:
            log.warning("%s: single-station fallback data, using min-stations=1", path.name)
            min_sta = 1
        else:
            log.info("%s: %d usable station(s) (%s) < min-stations=%d, no coincidence possible",
                     path.name, len(codes), ", ".join(codes) or "none", min_sta)
            return codes, [], []

    triggers = coincidence_trigger(
        "recstalta", args.thr_on, args.thr_off, filt, min_sta,
        sta=args.sta, lta=args.lta, max_trigger_length=args.max_trigger_length,
        delete_long_trigger=True, trigger_off_extension=args.trigger_off_extension, details=True,
    )

    # Filter tapers and the STA/LTA warm-up create simultaneous fake triggers at the start and end of
    # each station's data, so triggers that close to an edge are ignored.
    extents = {tr.id: (tr.stats.starttime, tr.stats.endtime) for tr in filt}

    def near_edge(t, trace_ids):
        return any(t - extents[i][0] < args.edge_guard or extents[i][1] - t < args.edge_guard for i in trace_ids if i in extents)

    events, readings, used_refs = [], [], set()
    for trig in triggers:
        t_event, duration = trig["time"], float(trig["duration"])
        if near_edge(t_event, trig["trace_ids"]):
            log.debug("trigger at %s ignored: within %.0f s of the data edge", t_event, args.edge_guard)
            continue
        stamp = t_event.strftime("%Y%m%dT%H%M%S")
        ref = f"{ds['prefix']}_evt_{stamp}"
        n = 2
        while ref in used_refs:
            ref, n = f"{ds['prefix']}_evt_{stamp}_{n}", n + 1

        # Pass 1: pick every triggered station in a wide window around the coincidence trigger.
        cands = {}
        for trace_id in sorted(set(trig["trace_ids"])):
            tr_f = filt.select(id=trace_id)
            tr_r = raw.select(id=trace_id)
            if not tr_f or not tr_r:
                continue
            tr_f, tr_r = tr_f[0], tr_r[0]
            meta = stations.get((tr_f.stats.network, tr_f.stats.station))
            if meta is None:
                log.warning("%s has no station metadata, skipped", trace_id)
                continue
            t_p = pick_p(tr_f, t_event - args.pick_lead, t_event + duration + args.pick_lag, args)
            if t_p is not None:
                cands[trace_id] = [tr_f, tr_r, meta, t_p, signal_to_noise(tr_f, t_p, args) or 0.0]
        if not cands:
            continue

        # Pass 2 (moveout constraint): a P wave cannot reach two stations further apart in time than
        # their distance allows. Weaker stations are re-picked inside the window allowed by their
        # distance from the clearest station, at --min-velocity km/s plus --moveout-tolerance.
        best_id = max(cands, key=lambda k: cands[k][4])
        best_meta, best_tp = cands[best_id][2], cands[best_id][3]
        for trace_id in list(cands):
            if trace_id == best_id:
                continue
            tr_f, _, meta, t_p, _ = cands[trace_id]
            d = distance_km(best_meta["latitude"], best_meta["longitude"], meta["latitude"], meta["longitude"])
            max_dt = d / args.min_velocity + args.moveout_tolerance
            if abs(t_p - best_tp) <= max_dt:
                continue
            t_new = pick_p(tr_f, best_tp - max_dt, best_tp + max_dt, args)
            if t_new is None:
                del cands[trace_id]
                continue
            cands[trace_id][3] = t_new
            cands[trace_id][4] = signal_to_noise(tr_f, t_new, args) or 0.0

        ev_readings = []
        for trace_id, (tr_f, tr_r, meta, t_p, snr) in cands.items():
            sta = tr_f.stats.station
            if snr < args.min_snr:
                continue
            amp = peak_amplitude(tr_f, t_p, args.amp_window)
            freq = dominant_frequency(tr_r, tr_f, t_p, args)
            if amp is None or not freq:
                continue
            reading = {
                "schemaVersion": SCHEMA_VERSION,
                "readingId": f"{ref}_{sta}",
                "regionId": REGION_ID,
                "stationId": meta["stationId"],
                "location": {"latitude": meta["latitude"], "longitude": meta["longitude"], "elevationM": meta["elevationM"]},
                "recordedAt": iso_utc(t_p),
                "pArrival": iso_utc(t_p),
                "sArrival": None,
                "amplitude": {"value": round(amp, 1), "unit": "counts"},
                "dominantFrequencyHz": round(freq, 2),
                "mode": "parametric",
                "source": "replay",
            }
            pgv = peak_ground_velocity_cms(tr_r, t_p, resp_inv, args.amp_window)
            if pgv is not None and pgv > 0:
                reading["pgvCmS"] = significant(pgv)
            ev_readings.append((t_p, reading, round(snr, 1)))

        if len(ev_readings) < min_sta:
            log.debug("%s dropped: only %d station(s) above SNR %.1f", ref, len(ev_readings), args.min_snr)
            continue
        if max(s for _, _, s in ev_readings) < args.min_best_snr:
            log.debug("%s dropped: best station SNR below %.1f", ref, args.min_best_snr)
            continue
        picks = [t for t, _, _ in ev_readings]
        spread = float(max(picks) - min(picks))
        if spread > args.max_pick_spread:
            log.debug("%s dropped: P picks spread over %.1f s", ref, spread)
            continue
        used_refs.add(ref)
        ev_readings.sort(key=lambda x: x[0])
        events.append({
            "eventRef": ref,
            "triggerTime": iso_utc(t_event),
            "durationS": round(duration, 2),
            "coincidenceSum": float(trig["coincidence_sum"]),
            "stations": [r["stationId"] for _, r, _ in ev_readings],
            "snrByStation": {r["stationId"]: s for _, r, s in ev_readings},
            "pickQuality": {r["stationId"]: ("clear" if s >= args.clear_snr else "weak") for _, r, s in ev_readings},
            "firstPArrival": iso_utc(min(picks)),
            "pickSpreadS": round(spread, 2),
            "readingIds": [r["readingId"] for _, r, _ in ev_readings],
            "catalogMatch": None,
        })
        readings.extend(r for _, r, _ in ev_readings)
    return codes, events, readings


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("dates", nargs="*", help="only these days (YYYY-MM-DD); default: every downloaded day")
    p.add_argument("--dataset", choices=["auto", "xb", "g_eda"], default="auto",
                   help="auto = XB when XB day files exist, otherwise the G.EDA fallback")
    p.add_argument("--freqmin", type=float, default=2.0)
    p.add_argument("--freqmax", type=float, default=10.0)
    p.add_argument("--sta", type=float, default=0.5, help="STA window, seconds (default: %(default)s)")
    p.add_argument("--lta", type=float, default=10.0, help="LTA window, seconds (default: %(default)s)")
    p.add_argument("--thr-on", type=float, default=3.0, help="trigger-on STA/LTA ratio (default: %(default)s)")
    p.add_argument("--thr-off", type=float, default=1.0, help="trigger-off STA/LTA ratio (default: %(default)s)")
    p.add_argument("--min-stations", type=int, default=3, help="coincidence sum required (default: %(default)s)")
    p.add_argument("--max-trigger-length", type=float, default=60.0, help="drop longer triggers, s (default: %(default)s)")
    p.add_argument("--trigger-off-extension", type=float, default=0.0)
    p.add_argument("--max-pick-spread", type=float, default=20.0,
                   help="drop events whose P picks span more than this, s (default: %(default)s)")
    p.add_argument("--pick-lead", type=float, default=5.0, help="search P this many s before the trigger (default: %(default)s)")
    p.add_argument("--pick-lag", type=float, default=15.0,
                   help="keep searching P this many s after the trigger ends, for distant stations (default: %(default)s)")
    p.add_argument("--min-velocity", type=float, default=5.0,
                   help="slowest P velocity allowed by the moveout constraint, km/s (default: %(default)s)")
    p.add_argument("--moveout-tolerance", type=float, default=1.0,
                   help="extra seconds allowed by the moveout constraint (default: %(default)s)")
    p.add_argument("--min-snr", type=float, default=4.0,
                   help="drop station picks whose signal-to-noise ratio is below this (default: %(default)s)")
    p.add_argument("--clear-snr", type=float, default=6.0,
                   help="picks at or above this SNR are labelled 'clear', below it 'weak' (default: %(default)s). "
                        "Use --min-snr 6 to export only clear picks.")
    p.add_argument("--min-best-snr", type=float, default=10.0,
                   help="keep an event only if its clearest station reaches this SNR (default: %(default)s)")
    p.add_argument("--edge-guard", type=float, default=60.0,
                   help="ignore triggers this close to the start or end of a station's data, s (default: %(default)s)")
    p.add_argument("--snr-window", type=float, default=5.0, help="seconds after P used for the SNR (default: %(default)s)")
    p.add_argument("--no-catalog", action="store_true", help="skip the USGS catalog cross-check")
    p.add_argument("--catalog-min-mag", type=float, default=4.5, help="worldwide magnitude cut for the catalog check")
    p.add_argument("--catalog-tolerance", type=float, default=15.0, help="max |observed - predicted P| for a match, s")
    p.add_argument("--amp-window", type=float, default=20.0, help="peak amplitude window after P, s")
    p.add_argument("--fft-fmin", type=float, default=1.0)
    p.add_argument("--fft-fmax", type=float, default=20.0)
    p.add_argument("--min-sample-rate", type=float, default=20.0, help="ignore slower channels such as LHZ")
    p.add_argument("--raw-dir", type=Path, default=RAW_DIR, help="where the miniSEED and StationXML files are")
    p.add_argument("--out-dir", type=Path, default=PROCESSED_DIR, help="where the JSON files are written")
    p.add_argument("--no-export", action="store_true", help="only print events per day (for tuning)")
    p.add_argument("--verbose", action="store_true")
    args = p.parse_args()
    if args.verbose:
        log.setLevel("DEBUG")

    raw_dir, out_dir = args.raw_dir, args.out_dir
    name = args.dataset
    if name == "auto":
        name = "xb" if any(raw_dir.glob("xb_*.mseed")) else "g_eda"
    ds = DATASETS[name]
    files = sorted(raw_dir.glob(f"{ds['prefix']}_*.mseed"))
    # A window file (xb_2006-02-15T08) is skipped when the full-day file of that date is present,
    # so the same event is never counted twice.
    full_days = {f.stem.split("_")[-1] for f in files if "T" not in f.stem.split("_")[-1]}
    covered = [f for f in files if "T" in f.stem.split("_")[-1] and f.stem.split("_")[-1].split("T")[0] in full_days]
    for f in covered:
        log.info("%s skipped: covered by the full-day file of the same date", f.name)
    files = [f for f in files if f not in covered]
    if args.dates:
        wanted = set(args.dates)
        files = [f for f in files if f.stem.split("_")[-1] in wanted or f.stem.split("_")[-1].split("T")[0] in wanted]
    if not files:
        log.error("No %s waveform files in %s. Run scripts/fetch_seismic_xb.py first.", ds["prefix"], raw_dir)
        return 1
    if name == "g_eda":
        log.warning("Using the G.EDA FALLBACK dataset (provenance %s).", ds["provenance"])

    inv_path = raw_dir / ds["inventory"]
    if not inv_path.exists():
        log.error("Missing station metadata %s. Run the fetch script first.", inv_path)
        return 1
    stations = load_stations(inv_path)
    resp_path = raw_dir / ds["response"]
    resp_inv = read_inventory(str(resp_path)) if resp_path.exists() else None
    if resp_inv is None:
        log.warning("No instrument responses (%s): pgvCmS will be omitted.", resp_path.name)

    log.info("Settings: band %.1f-%.1f Hz, STA %.2fs, LTA %.1fs, on %.2f, off %.2f, min stations %d, max trigger %.0fs",
             args.freqmin, args.freqmax, args.sta, args.lta, args.thr_on, args.thr_off, args.min_stations, args.max_trigger_length)

    all_events, all_readings, days = [], [], []
    for path in files:
        day = path.stem.split("_")[-1]
        try:
            codes, events, readings = detect_day(path, ds, stations, resp_inv, args)
        except Exception as exc:
            log.error("%s: processing failed: %s", path.name, exc)
            days.append({"date": day, "error": str(exc)})
            continue
        log.info("%s: %d station(s) [%s] -> %d event(s), %d reading(s)",
                 day, len(codes), ", ".join(codes), len(events), len(readings))
        days.append({"date": day, "stations": [station_key(ds["network"], c) for c in codes], "events": len(events)})
        all_events.extend(events)
        all_readings.extend(readings)

    log.info("TOTAL: %d event(s), %d reading(s) over %d day(s)", len(all_events), len(all_readings), len(files))

    catalog_summary = {"checked": False, "skipped": True}
    if not args.no_catalog:
        catalog_summary = catalog_check(all_events, all_readings, args)
        if catalog_summary.get("checked"):
            log.info("Catalog check: %d of %d event(s) match a USGS earthquake (|residual| <= %.0f s)",
                     catalog_summary["matched"], len(all_events), args.catalog_tolerance)
            for ev in all_events:
                m = ev.get("catalogMatch")
                if m:
                    log.info("  %s = USGS %s M%s %s, %.1f deg, residual %+.1f s",
                             ev["eventRef"], m["id"], m["magnitude"], m["place"], m["distanceDeg"], m["residualS"])
    for d in days:
        if "events" in d:
            d["catalogMatches"] = sum(1 for ev in all_events if ev["firstPArrival"].startswith(d["date"]) and ev.get("catalogMatch"))
    if args.no_export:
        return 0

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest = read_json(MANIFEST_PATH, default={}) or {}
    envelope = {
        "dataset": "Fako Watch seismic station readings",
        "contract": "Each item of readings[] is a SeismicReading, schemaVersion 1.0 (Fako_Watch_PRD.md section 14.2).",
        "provenance": ds["provenance"],
        "network": ds["network"],
        "fallbackUsed": name == "g_eda",
        "citation": ds["citation"],
        "doi": ds["doi"],
        "generatedAt": now,
        "generator": "scripts/detect_events.py",
        "downloadedAt": manifest.get("lastRun"),
        "detection": {
            "bandpassHz": [args.freqmin, args.freqmax],
            "trigger": "recstalta",
            "staS": args.sta,
            "ltaS": args.lta,
            "thrOn": args.thr_on,
            "thrOff": args.thr_off,
            "minStations": args.min_stations,
            "maxTriggerLengthS": args.max_trigger_length,
            "maxPickSpreadS": args.max_pick_spread,
            "pickLeadS": args.pick_lead,
            "pickLagS": args.pick_lag,
            "minSnr": args.min_snr,
            "minBestSnr": args.min_best_snr,
            "clearSnr": args.clear_snr,
            "moveoutMinVelocityKmS": args.min_velocity,
            "moveoutToleranceS": args.moveout_tolerance,
            "edgeGuardS": args.edge_guard,
            "snrWindowS": args.snr_window,
            "pPicker": "onset of the strongest STA/LTA peak near the trigger, refined with AIC (obspy aic_simple)",
        },
        "catalogCheck": catalog_summary,
        "notes": [
            "All readings are real archived waveform data; none are synthetic. 'source': 'replay' marks archived data that will be replayed into the ingestion API.",
            "amplitude.value is the peak absolute value, in raw counts, of the band-passed vertical trace in the amplitudeWindow after P.",
            "pgvCmS is the peak ground velocity after removing the instrument response (0.5-1 Hz high-pass). It is omitted when the response is unavailable.",
            "sArrival is null for every reading: only vertical components were downloaded, so S waves cannot be picked reliably.",
            "Detected events can include regional and teleseismic earthquakes as well as local Mount Cameroon events. events[].catalogMatch names the USGS earthquake when the first P matches its predicted iasp91 arrival; null means no catalog match (often a small local event, which USGS does not list).",
            "events[].snrByStation is the peak band-passed amplitude in the snrWindowS after P divided by the noise standard deviation in the 10 s before P.",
            "events[].pickQuality: 'clear' picks (SNR >= clearSnr) sit on a visible arrival. 'weak' picks are at noise level: the station triggered, but its pArrival may not be the true P onset, so give weak picks little or no weight in triangulation. The three XB stations are 42-88 km apart, so small local events are often clear at only one or two of them.",
        ],
        "amplitudeWindowS": args.amp_window,
        "days": days,
        "events": all_events,
        "readings": all_readings,
    }
    out = out_dir / "seismic_readings.json"
    write_json(out, envelope)
    log.info("Wrote %s (%d readings)", out, len(all_readings))

    days_by_station = {}
    for d in days:
        for sid in d.get("stations", []):
            days_by_station.setdefault(sid, []).append(d["date"])
    station_list = []
    for meta in sorted(stations.values(), key=lambda m: m["distanceKmFromSummit"]):
        station_list.append({**meta, "deviceKind": "station", "daysWithData": days_by_station.get(meta["stationId"], [])})
    stations_doc = {
        "dataset": "Fako Watch seismic stations",
        "provenance": ds["provenance"],
        "network": ds["network"],
        "citation": ds["citation"],
        "generatedAt": now,
        "summit": {"latitude": SUMMIT_LAT, "longitude": SUMMIT_LON},
        "stations": station_list,
    }
    sout = out_dir / "seismic_stations.json"
    write_json(sout, stations_doc)
    log.info("Wrote %s (%d stations)", sout, len(station_list))
    return 0


if __name__ == "__main__":
    sys.exit(main())
