# Seismic station data

Real archived seismic recordings from Mount Cameroon, used as the "seismic station" source of Fako Watch and replayed into the ingestion API for the demo. **No synthetic data is included.** Every record carries `"provenance": "real_xb_2005_2007"`.

## Source

- **Network:** FDSN temporary network XB (2005–2007), *Broadband Seismic Investigation of the Cameroon Volcanic Line*. It ran 32 broadband stations from March 2005 to February 2007.
- **Access:** free through the EarthScope (formerly IRIS) FDSN web services. No API key is needed.
- **Stations used:** the XB stations within 1° of the summit (4.20°N, 9.17°E). Only three exist:

| Station | Latitude | Longitude | Elevation | Distance to summit | Recording from |
|---|---|---|---|---|---|
| CM09 | 4.234 | 9.328 | 354 m | 17.9 km | Jan 2005 |
| CM13 | 4.588 | 9.462 | 167 m | 53.9 km | Jan 2006 |
| CM08 | 3.909 | 9.863 | 46 m | 83.4 km | Jan 2006 |

- **Channel:** vertical broadband `BHZ`, 40 samples per second.
- **Events:** three local earthquakes on 2006-02-15, at 00:36, 08:02 and 08:43 UTC. Each was seen by all three stations. A one-minute catalogue query of ISC and USGS lists no events within 1° of the summit for 2005–2007. That is why the events come from our own detection rather than from a catalogue.

### Citation

> Wiens, D., & Nyblade, A. (2005). *Broadband Seismic Investigation of the Cameroon Volcanic Line* [Dataset]. International Federation of Digital Seismograph Networks. https://doi.org/10.7914/SN/XB_2005

Fallback source, used only if XB cannot be downloaded: GEOSCOPE station G.EDA, Edéa, Cameroon, https://doi.org/10.18715/GEOSCOPE.G. The fallback was **not** used for the current files.

## Folders and formats

| Path | Committed | Format | Contents |
|---|---|---|---|
| `raw/seismic/stations_xb.xml` | no | StationXML | Station metadata, channel level |
| `raw/seismic/stations_xb_response.xml` | no | StationXML | Instrument responses, used to compute peak ground velocity |
| `raw/seismic/xb_YYYY-MM-DDTHH.mseed` | no | miniSEED | One 1-hour window, vertical channel, one file per window |
| `raw/seismic/fetch_manifest.json` | no | JSON | What was requested and what came back |
| `processed/seismic_readings.json` | yes | JSON | Detected events and one reading per station per event |
| `processed/seismic_stations.json` | yes | JSON | Station positions and metadata for the dashboard map |

`raw/` is ignored by git because it can be re-created in about 20 seconds with the commands below.

### `seismic_readings.json`

- `readings[]` holds one record per station per event. Each record is a **SeismicReading** that validates against the data contract in `Fako_Watch_PRD.md` §14.2. It can be posted as-is to `POST /v1/ingest/seismic`.
- `events[]` groups the readings by event and adds quality information that does not fit the contract:
  - `snrByStation` is the signal-to-noise ratio of each pick.
  - `pickQuality` labels each pick `clear` (SNR 6 or more) or `weak`.
  - `catalogMatch` names the USGS earthquake that matches the event, or is `null`.
- The top level gives the provenance, the citation, the detection settings and notes.

### Field notes

- `amplitude.value` is the peak absolute value in raw counts of the 2–10 Hz band-passed vertical trace, in the 20 s after P.
- `pgvCmS` is the peak ground velocity in cm/s after removing the instrument response.
- `sArrival` is always `null`. Only vertical channels were downloaded, so S waves cannot be picked reliably.
- `source` is `"replay"`, which marks archived real data in the PRD contract.

## Limitations

- **One clear pick per event.** Each event has one clear pick, at the station nearest the source. The other two picks are labelled `weak`. The stations are 42 to 88 km apart, so these small local earthquakes rise clearly above the noise at only one or two of them. The weak picks lie inside the travel-time window their distance allows, but they may not be the true P onset. Give them little or no weight when locating events.
- **No S picks, so no S−P triangulation.** The PRD locates events from S−P times (COR-02), which these readings cannot support. Location from P times alone is possible but rough.
- **Not in global catalogues.** None of the three events is in the USGS catalogue. That fits small local earthquakes, which global catalogues do not list.
- **Coverage is short.** It is one day of activity, and the full experiment ran 23 months.

## Re-run

Windows PowerShell, from the project root:

```powershell
py -3.13 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt

# 1. Download: 2 one-hour windows x 3 stations, about 1.4 MB and 20 s.
#    Limits: timeout 30 s, 2 attempts, 10-minute budget, 20 MB cap.
.venv\Scripts\python scripts\fetch_seismic_xb.py
#    Other windows: .venv\Scripts\python scripts\fetch_seismic_xb.py 2006-04-15T03 2006-04-15T04

# 2. Detect events and export data/processed/*.json
.venv\Scripts\python scripts\detect_events.py
#    Tune thresholds without writing files:
.venv\Scripts\python scripts\detect_events.py --no-export --thr-on 3.0 --min-best-snr 10
#    Export only clear picks:
.venv\Scripts\python scripts\detect_events.py --min-snr 6

# 3. Load them into Supabase for the dashboard's "Replay real XB event" (idempotent: re-run after step 2).
bun scripts/seed_replay_events.ts --env-file .env.local

# 4. CLI backup: replay into the ingest-station Edge Function. Without --endpoint, the records are printed.
.venv\Scripts\python scripts\replay_seismic.py --speed 60 --max-gap 10 --shift-to-now
.venv\Scripts\python scripts\replay_seismic.py --endpoint https://<project-ref>.supabase.co/functions/v1/ingest-station --keys-file scripts\.device_keys.json --event xb_evt_20060215T003653 --shift-to-now --no-wait
```

### In Supabase (no file needed at run time)

`bun scripts/seed_replay_events.ts` sends both processed files, unchanged, to `seed_seismic_replay()`. That fills
`seismic_replay_stations` (3 rows) and `seismic_replay_events` (one row per event, with its readings exactly as in the file,
provenance `real_xb_2005_2007`, citation and DOI). The dashboard's **Replay real XB event** (`simulation-start`, scenario
`replay_xb`) reads the events from there. It re-times the picks to the run, keeps the real amplitudes, and stores them in
`seismic_readings` with provenance `real_xb_2005_2007` and the run id, so **Reset simulation data** removes them.
Only three XB stations recorded Mount Cameroon, so a replay always has 3 station picks.

`--shift-to-now` moves each event, as one block, to the moment it is sent, so the exact time differences between stations are kept. It also adds a run suffix to `readingId`, so repeated demos are not rejected as duplicates. Per-station keys can be supplied with `--keys-file scripts/.device_keys.json` (from `bun scripts/provision_devices.ts`, git-ignored); with `--batch`, one batch is sent per station. Readings sent by the CLI have provenance `replay` and no run id, so the simulation reset does not remove them.
