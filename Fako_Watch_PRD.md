# Fako Watch — Product Requirements Document

Version 1.1 · 7 December 2026 · Owner: Lambe Emmanuel · Status: Draft for the hackathon build

**v1.1 change note (7 December 2026).** This version maps the PRD to every mandatory requirement of the challenge brief "Multi-Source Seismic & Volcanic Monitoring for Mount Cameroon (Fako)". Each requirement now has an ID (ING, COR, FLT, DASH, RES, INN, EVT, DEMO), testable acceptance criteria, a JSON data contract (§14) and a traceability matrix (§15). The v1.0 text is kept. New text is marked *(Added v1.1)* or *(Updated v1.1)*. Technical choices that v1.0 did not make are marked (Proposed) and need approval. The only v1.0 rule that changed is the "Can it trigger an alert alone?" column in §6, because the brief forbids automatic alerts from instruments without ground confirmation (FLT-02).

## 1. Summary

Fako Watch is a mobile app and backend that watches seismic activity around Mount Cameroon (Fako) and tells ordinary people what is happening, in very simple language.

It collects data from three sources (seismic stations, seismoscopes and eyewitness reports), checks them against each other, rates the current activity, and sends a weekly SMS report plus instant alerts when the data shows danger. The app works offline and shows only the messages sent by the Fako Watch service.

## 2. Problem

The hackathon brief names three problems:

- **Fragmented data:** digital seismic data, seismoscope records and public observations sit in separate places.
- **Blind spots:** few sensors make it hard to locate small, shallow tremors or to see how strongly they were felt in different neighbourhoods.
- **Slow verification:** it is hard to tell background noise from real, felt activity without checking instruments against what people experienced.

There is also a human problem. Technical reports are hard for most residents of Buea, Limbe, Tiko and Mutengene to understand, and many people have weak or no internet.

## 3. Goals and non-goals

### Goals

- **G1.** Take in all three data sources: seismic data, seismoscope records and eyewitness reports.
- **G2.** Match them by time and place, and estimate where a tremor started.
- **G3.** Rate current activity with an Activity Level and a Confidence percentage. The system never claims to predict an eruption.
- **G4.** Write every message in simple English and Pidgin that a non-technical person understands.
- **G5.** Reach people with weak internet through SMS and flash SMS.
- **G6.** Stop prank and duplicate reports from causing false alerts.
- **G7.** Give analysts a live map dashboard.
- **G8.** *(Added v1.1)* Give rapid responders a simple field view and their own alerts.
- **G9.** *(Added v1.1)* Keep working through power and network drops, on phones and on sensor nodes.

### Non-goals for version 1

- Predicting eruption dates or times.
- Replacing official civil protection or observatory alerts.
- Cell Broadcast integration (this is explained in the presentation only).
- Reading SMS inside the app on iPhone (a known limit, solved later).
- Real hardware sensors (the demo uses simulated and public data).

## 4. Users

- **Residents:** receive reports and alerts, and submit eyewitness reports. They have mixed technical skill and often weak internet.
- **Trusted observers:** forest guards, teachers, civil protection staff and similar people, approved by an admin. Their reports count for more. They also enter seismoscope records.
- **Analysts:** geophysicists and civil protection staff who use the dashboard and approve serious alerts.
- **Admin:** the project team, who manage observers, stations and settings.
- **Rapid responders** *(Added v1.1)*: civil protection field teams, fire brigade, Red Cross volunteers and council emergency staff. They need to know fast where to go and how bad it is, often on a phone with weak signal. They get responder SMS alerts (INN-03) and use the dashboard's Responder mode (DASH-06).

## 5. How the system works (plain language)

1. **Data comes in.** Stations and seismoscopes send readings. People send reports.
2. **Matching.** The backend groups readings and reports that happen at the same time and in the same area.
3. **Scoring.** Rules produce an Activity Level (1 to 5) and a Confidence percentage.
4. **Writing.** An AI model turns the numbers into a short, simple message. The rules decide how dangerous things are. The AI only chooses the words.
5. **Approval.** For Level 4 or 5, an analyst approves before the public alert goes out. In the demo this is an “Approve alert” button.
6. **Delivery.** The message goes out as a flash SMS, a normal SMS copy, and an app notification.

*(Added v1.1)* Two rules sit around these steps:

- **Align before matching.** Every input is first put in the same units: time in UTC, places as WGS84 coordinates plus a zone, and shaking strength on the Modified Mercalli Intensity (MMI) scale (COR-04).
- **Two kinds of proof before any automatic alert.** An alert goes out automatically only when instruments and people on the ground agree. Instruments alone, or reports alone, go to the analyst instead (FLT-01, FLT-02).

## 6. Data sources and trust ranking

| Rank | Source | Trust | Can it trigger an alert alone? |
|---|---|---|---|
| 1 | Seismic data (stations) | Highest | Not automatically without ground confirmation *(Updated v1.1)*. With ground confirmation: yes, Level 3 automatically and Level 4–5 after analyst approval. Without it: the analyst is paged and decides. |
| 2 | Seismoscope records | Very high | Only together with seismic data or a second seismoscope, **and** with ground confirmation *(Updated v1.1)*. Otherwise the event goes to the analyst. |
| 3 | Trusted observer report | High | No, it raises confidence and sends the event to review |
| 4 | Report confirmed by an instrument | High | No, it raises confidence |
| 5 | Group report (5 or more different people, same neighbourhood, within 10 minutes) | Medium | No |
| 6 | Report with photo and location | Low to medium | No |
| 7 | Single anonymous report | Lowest | Never, it is only logged |

*(Updated v1.1)* **Change note.** In v1.0, rows 1 and 2 said instruments could trigger an alert alone. The brief requires that instrument triggers without any on-the-ground confirmation do not trigger alerts automatically, just as crowd reports without instruments do not (FLT-01, FLT-02). The intent of v1.0 is kept: instruments remain the most trusted source, Level 4–5 still needs an analyst, and an analyst can still send an alert for an instrument-only event. "Instrumental support" and "ground support" are defined in §7.3.

### What each source contains

- **Seismic data:** station name and location, time, P-wave and S-wave arrival times, amplitude and frequency.
- **Seismoscope records:** station, time, peak movement and direction. A trusted observer enters these through a form, with an optional photo of the trace.
- **Eyewitness reports:** neighbourhood (and optional GPS), time felt, shaking level chosen from simple pictures and words (mapped to the Modified Mercalli scale), sounds (rumble or boom), visible signs (gas, ash, rockfall), optional photo, and an “I felt nothing” option.

*(Updated v1.1)* Every record also carries the ID and WGS84 coordinates of its device (or the reporter's zone and optional GPS), a UTC timestamp and a region ID. Seismoscope records can also come from low-cost digital seismoscopes through an API, with a digitized trace (ING-SCOPE). Eyewitness reports can also arrive by USSD, simulated for the demo (ING-EYE). The full field lists are in the Data Contract (§14).

### Public data for the demo

- **EMSC (Seismic Portal):** real-time earthquake events, a WebSocket feed, and a public catalog of felt reports.
- **USGS:** real-time GeoJSON feeds and an event query service. Example area: 300 km around 4.2°N, 9.17°E.
- These sources mostly record larger earthquakes, so small Fako tremors will be rare. The demo therefore also needs the simulator described below.

## 7. Functional requirements

### 7.1 Data ingestion

- **FR-1.** The backend exposes an endpoint that receives station readings as JSON, with a key for each station.
- **FR-2.** A simulator script sends fake readings from 3 to 5 stations around the mountain every few seconds. A command triggers a “tremor” with a chosen strength and location.
- **FR-3.** A job imports real events from EMSC or USGS for the area around the mountain.
- **FR-4.** Trusted observers enter seismoscope records through a form.
- **FR-5.** Anyone with an account can submit an eyewitness report through the app, a web form, or a coded SMS.
- **FR-6.** If the phone is offline, reports are saved on the phone and sent when the connection returns. The report keeps the time the person felt the event, not the time it was sent.

#### Challenge requirements: data ingestion *(Added v1.1)*

All three sources reach the backend through APIs, file uploads or simulated real-time streams. Everything is converted to the schemas in §14 before anything else happens.

**ING-SEIS — Seismic data from stations.** Extends FR-1, FR-2 and FR-3. *(Updated v1.1)*

- Each reading carries: station ID and coordinates, trigger time, P-wave and S-wave arrival times, amplitude with its unit, peak ground velocity when known, dominant frequency, and the data mode.
- Two modes are accepted. **Parametric** readings (event-based arrival picks and amplitudes) are mandatory for v1. **Waveform** snippets around the trigger, at most 200 samples per second, are optional (Proposed).
- Real-time feeds post single readings. Buffered or historical data is posted in batches of up to 500 readings (Proposed).
- EMSC and USGS imports (FR-3) are catalog events, not station picks. They are stored as Events with `locationMethod: "external_catalog"` (§14.5), and eyewitness reports are matched against them like any other event.
- **Acceptance criteria**
  1. Given a valid station key and a payload that matches the SeismicReading schema (§14.2), when it is posted, then the API answers 201 with the reading ID within 1 second and the reading is used in the next correlation cycle.
  2. Given a payload without `pArrival`, or with a station ID that is not registered, when it is posted, then the API answers 400 or 401 with a field-level error and nothing is stored.
  3. Given a timestamp with a `+01:00` offset, when it is stored, then it is saved in UTC and the original offset is kept in `originalOffsetMinutes`.
  4. Given the same `readingId` posted twice, for example after a network retry, then only one reading is stored.

**ING-SCOPE — Seismoscope records.** Extends FR-4. *(Updated v1.1)*

- Seismoscopes are low-cost or mechanical devices on the mountain's flanks. Each device is registered with an ID, a type (`mechanical` or `low_cost_digital`) and its coordinates.
- Each record carries: device ID and coordinates, time of shaking with its uncertainty, peak displacement in millimetres, directional ground-motion indicators (main axis azimuth and, when available, north-south, east-west and vertical displacement), and a digitized trace.
- Mechanical devices: a trusted observer fills in the form (FR-4) and photographs the trace. The observer reads the device after the shaking, so the time is a window and the record keeps `timeUncertaintyS`.
- Low-cost digital devices post to the API with the digitized trace as CSV or JSON samples (Proposed).
- Analysts and admins can upload a CSV file of past seismoscope records (Proposed).
- **Acceptance criteria**
  1. Given a trusted observer submits the form with device ID, 4 mm peak displacement, direction NE–SW, a 10-minute time window and a photo, then a SeismoscopeReading (§14.3) is stored with the device's registered coordinates and `timeUncertaintyS = 300`.
  2. Given a digital seismoscope posts a reading with a JSON trace, then it is stored with the same schema and `source: "device"`.
  3. Given a record from an unregistered device, or a form submitted by an account without the observer role, then it is rejected with an error.

**ING-EYE — Eyewitness reports.** Extends FR-5 and FR-6. *(Updated v1.1)*

- Channels: mobile app, web form, SMS and USSD. SMS and USSD may be simulated for the demo by a web page that sends exactly what the provider's webhook would send (Proposed).
- Each report carries: zone and optional GPS, time felt (UTC), perceived shaking mapped to MMI (table in COR-04), sounds (rumble, boom), visible volcanic signs (gas or smoke, ash or dust, rockfall), optional text and media, the channel, and the "I felt nothing" answer.
- USSD menu (Proposed): `*XXX#` → 1 Report shaking → zone (1–8) → shaking (0 felt nothing to 4 severe) → sounds → signs → confirm. The phone number given by the network is the reporter's identity.
- **Acceptance criteria**
  1. Given the same observation sent once through each of the four channels, then four EyewitnessReport records (§14.4) are stored that differ only in `channel`, `reportId`, `rawText` and timestamps, and all four have the same `mmi`.
  2. Given a USSD session abandoned before "confirm", then no report is stored.
  3. Given a report with "I felt nothing", then it is stored with `shaking: "none"` and `mmi: 1`, and it counts in the zone average.

**Ingestion endpoints (Proposed).** One HTTPS API serves all sources, and every endpoint validates against the §14 schemas.

| Endpoint | Used by | Authentication | Notes |
|---|---|---|---|
| `POST /v1/ingest/seismic` | stations, simulator | per-station API key | one reading or a batch of up to 500 |
| `POST /v1/ingest/seismoscope` | digital seismoscopes, observer form, simulator | device API key, or Firebase ID token with the observer role | one reading or a batch |
| `POST /v1/ingest/heartbeat` | all sensor nodes | device API key | every 60 s (RES-04) |
| `POST /v1/upload/csv` | analysts, admins | Firebase ID token with the analyst or admin role | bulk station or seismoscope records, converted to the same schemas |
| `POST /v1/reports` | mobile app, web form | Firebase ID token | eyewitness reports, including queued ones |
| `POST /v1/sms/inbound` | SMS provider webhook, SMS simulator | provider signature | coded SMS reports (RES-03) |
| `POST /v1/ussd` | USSD provider, USSD simulator | provider signature | USSD menu sessions |
| `GET /v1/events` | dashboard, app | Firebase ID token | filters: region, time, status, zone |
| `GET /v1/summary` | low-bandwidth clients | Firebase ID token | compact current status, under 5 KB (RES-01) |

### 7.2 Matching and locating events

- **FR-7.** Readings from different stations within a short time window (default 60 seconds) become one candidate event.
- **FR-8.** With 3 or more stations, the backend estimates the epicentre from the gap between P-wave and S-wave arrival times (this gives the distance from each station), and shows an uncertainty circle on the map.
- **FR-9.** Eyewitness reports in the same zone within 10 minutes are attached to the event.
- **FR-10.** The area is divided into named zones, for example Buea, Molyko, Muea, Bokwango, Limbe, Tiko and Mutengene. Users pick a zone, so nobody needs to know coordinates.

#### Challenge requirements: correlation and triangulation *(Added v1.1)*

**COR-01 — One event from all three sources.** Extends FR-7 and FR-9. *(Updated v1.1)*

- A candidate event opens when at least two instrument detections fall in the same 60-second window (FR-7): two stations, a station and a seismoscope, or two seismoscopes. A cluster of at least 5 different reporters in one zone within 10 minutes opens a crowd-only candidate.
- Association rules (Proposed, stored as settings):

| Source | Linked to the event when |
|---|---|
| Station reading | its P arrival is in the 60-second window and fits the location solution with a residual under 2 s |
| Seismoscope record | its time window overlaps the origin time ± (its `timeUncertaintyS` + 120 s), and it is within 30 km of the epicentre |
| Eyewitness report | its zone is within 40 km of the epicentre, and `feltAt` is between 2 minutes before and 10 minutes after the origin time (FR-9) |

- A reading or report belongs to one event only. When it fits two events, it goes to the one with the smaller time difference.
- Correlation runs again for the affected time window when late data arrives (RES-02, RES-04).
- **Acceptance criteria**
  1. Given a simulated scenario with 3 stations, 1 seismoscope, 12 genuine reports in Buea and Molyko, 3 duplicates and 2 prank reports in Tiko 30 minutes later, then exactly one Event is created. It lists the 3 stations and the seismoscope, has `linkedReportCount = 12`, marks the duplicates, and does not include the Tiko reports.
  2. Given a new station reading that completes a candidate event, then the Event is created or updated within 10 seconds.

**COR-02 — Epicentre from P and S arrival times.** Extends FR-8. *(Updated v1.1)*

- Distance from each station: d = (tS − tP) × (Vp × Vs) / (Vp − Vs). Default velocity model: Vp = 6.0 km/s and Vp/Vs = 1.73, which gives about 8.2 km per second of S−P time (Proposed, a per-region setting to be checked by a geophysicist).
- Location: a grid search over the region (0.005° steps; depth 0 to 20 km in 1 km steps) minimises the root-mean-square difference between observed and predicted S−P distances. With exactly 3 stations the depth is fixed at 5 km; with 4 or more it is solved. Origin time is the mean of tP − d/Vp over the stations (Proposed).
- Uncertainty radius: the location is re-run 50 times with each pick shifted by random noise of the configured pick uncertainty (default 0.2 s). The radius is the 90th percentile distance between those solutions and the best one, with a minimum of 1 km (Proposed). The map draws this circle.
- With fewer than 3 stations that have S arrivals, there is no triangulation. The epicentre is the centroid of the contributing stations, seismoscopes and felt-validated zones. The radius is the distance to the farthest of them, at least 10 km, and `locationMethod` is `centroid_fallback` (Proposed).
- **Acceptance criteria**
  1. Given noise-free synthetic arrivals at 3 stations from a known epicentre 5 km deep inside the triangle they form, using the default velocity model, then the estimate is within 1 km of the true epicentre and the origin time within 0.5 s.
  2. Given the same set-up with ±0.2 s random noise on each pick, over 100 runs, then the median error is under 3 km and the true epicentre lies inside the uncertainty circle in at least 80% of the runs.
  3. Given only 2 stations, then `locationMethod` is `centroid_fallback` and `uncertaintyRadiusKm` is at least 10.

**COR-03 — Felt intensity from report density, across elevations and neighbourhoods.** Extends §7.4. *(Updated v1.1)*

- For each zone and event, the system counts different reporters (report density) and computes the weighted share of people who felt it and the weighted median MMI.
- A zone is **felt-validated** when at least 5 different reporters remain after removing duplicate, out-of-region and physically implausible reports, and at least 60% of the weighted reports say they felt shaking (Proposed).
- Each zone has an elevation band (Proposed, to be checked against a terrain map):

| Zone | Elevation band |
|---|---|
| Bokwango, Buea | High (above 800 m) |
| Molyko, Muea | Middle (300 to 800 m) |
| Mutengene, Tiko, Limbe | Low (below 300 m) |
| Other | From GPS when given, otherwise unknown |

- Predicted MMI per zone (Proposed): start from the instrumental MMI at the nearest station. Subtract 1 MMI unit for each doubling of the 3D distance to the hypocentre, R = √(horizontal distance² + (depth + zone elevation)²). Add a per-zone site correction, 0 by default, for example for soft coastal ground at Tiko and Limbe.
- The Analyst mode shows reported and predicted MMI per zone, grouped by elevation band (DASH-06).
- **Acceptance criteria**
  1. Given a simulated event 5 km deep near the summit with 8 genuine reports in Bokwango (mostly "strong") and 8 in Tiko (mostly "light"), then `intensityByZone` lists both zones with their elevation band, both are felt-validated, Bokwango's median MMI is 6, Tiko's is 3, and both have a `predictedMmi`.
  2. Given 6 "severe" reports in Tiko where the predicted MMI is 3, then all 6 are flagged `implausible_intensity`, Tiko is not felt-validated, and they do not raise the Activity Level.
  3. Given only 4 genuine reports in a zone, then the zone is not felt-validated.

**COR-04 — Aligning time, place and intensity.** *(Updated v1.1; v1.0 only named the report-to-MMI mapping)*

- **Time.** Every timestamp is stored in UTC (ISO 8601 ending in `Z`). Local display time is Africa/Douala (UTC+1, no daylight saving). The original offset is kept for audit.
- **Device clocks.** Stations and digital seismoscopes use GNSS or NTP time and say which in `clockSource` (Proposed). For phones, the server compares its receive time with the phone's `sentAt`. If they differ by more than 5 minutes, `feltAt` is corrected by that difference and the report is flagged `clock_corrected` (Proposed).
- **Place.** All coordinates are WGS84 decimal degrees; elevation is in metres above sea level. Every point is also tagged with a zone, using the zone polygons of its region (GeoJSON, Proposed).
- **Intensity.** All three sources are put on the MMI scale:

| Source | Conversion to MMI (Proposed, to be checked by a geophysicist) |
|---|---|
| Station | From peak ground velocity (PGV, cm/s) with the Worden et al. (2012) equation: MMI = 3.78 + 1.47·log10(PGV) when log10(PGV) ≤ 0.53, otherwise 2.89 + 3.16·log10(PGV). From peak ground acceleration (PGA, cm/s²) when PGV is missing: MMI = 1.78 + 1.55·log10(PGA) when log10(PGA) ≤ 1.57, otherwise −1.60 + 3.70·log10(PGA). When the station sends raw counts, PGV = counts ÷ the station gain stored in its registry. |
| Seismoscope | Placeholder table on peak displacement until calibrated: under 0.5 mm → III, 0.5–2 mm → IV, 2–5 mm → V, 5–10 mm → VI, over 10 mm → VII. |
| Eyewitness (app, web, SMS, USSD) | "I felt nothing" (0) → I, Light (1) → III, Moderate (2) → IV, Strong (3) → VI, Severe (4) → VII. MMI VIII and above come only from instruments or an analyst. |

- **Acceptance criteria**
  1. Given a report with `feltAt` `2026-12-07T19:14:00+01:00`, then it is stored as `2026-12-07T18:14:00Z` with `originalOffsetMinutes = 60`.
  2. Given a phone whose clock is 12 minutes fast, then the stored `feltAt` is 12 minutes earlier than the phone's value and the report has the `clock_corrected` flag.
  3. Given a station reading with PGV 2.0 cm/s, then its instrumental MMI is 4.2 (shown as IV), a "moderate" report in the same zone is also IV, and both appear on one MMI axis in `intensityByZone`.
  4. Given coordinates sent as degrees-minutes-seconds text, then the payload is rejected.

**COR-05 — Background noise versus felt activity.** *(Updated v1.1)*

- **Station noise floor.** Each station reports its background noise level in its heartbeat (RES-04). A trigger counts only when its amplitude is at least 3 times the station's rolling 24-hour noise median (Proposed).
- **Coincidence.** A single-station trigger with no other detection within 60 seconds is noise. It is stored and counted in the station's statistics, but it never creates an event.
- **Classification of each event**, stored in `classification`:
  - `instrumental_only`: instruments agree, but no zone is felt-validated. Activity Level 2.
  - `felt`: instruments agree and at least one zone is felt-validated (COR-03), or a trusted observer reports shaking.
  - `crowd_only`: felt reports with no instrument support. Capped at 40% confidence and never public (§7.3).
- **Acceptance criteria**
  1. Given one hour of simulated background with 6 single-station triggers per hour that never coincide, then no Event is created and no alert is sent.
  2. Given a 3-station event with no reports, then the Event is `instrumental_only`, at Level 2, and no alert is sent.
  3. Given the same event plus 6 genuine felt reports from different people in Buea, then within 30 seconds of the fifth valid report the Event becomes `felt`.
  4. Given a trigger whose amplitude is 2 times the station's noise median, then it is ignored.

**EVT-01 — The correlated Event object.** *(Added v1.1)*

The correlation engine outputs one Event per detected event. It exposes at least: event ID, origin time, estimated epicentre (latitude, longitude) and uncertainty radius, contributing stations and seismoscopes, number of linked eyewitness reports, intensity per zone, reported volcanic signs, confidence (0–100), status (`confirmed`, `unverified` or `rejected`, defined in §7.3), and whether the public alert was sent, with its time. The full schema is in §14.5 and an example in §14.7.

- **Acceptance criteria**
  1. Given any event returned by `GET /v1/events/{id}`, then it validates against the Event schema and every field listed above is present (null only where the schema allows it).
  2. Given an event with `alert.sent = true`, then `alert.sentAt` is a UTC timestamp. Given `alert.sent = false`, then `alert.sentAt` is null.

### 7.3 Activity Level and Confidence

The system shows two simple things, like a weather forecast:

- **Activity Level (1 to 5):** how strong the current activity is.
- **Confidence (%):** how sure the system is that this is a real event.

| Level | Name | Meaning |
|---|---|---|
| 1 | Calm | Normal background activity |
| 2 | Small activity | Small tremors, seen mostly by instruments |
| 3 | Noticeable | Felt in some places and confirmed by instruments |
| 4 | Strong | Widely felt, strong shaking, confirmed |
| 5 | Dangerous | Very strong or damaging shaking, or confirmed volcanic signs such as ash or gas |

**Starting confidence rules (placeholder values, to be tuned and reviewed by a geophysicist):**

- 2 or more stations triggered together: +50
- A seismoscope matches the event: +20
- A trusted observer confirms: +15
- A group of 5 or more reports in one zone: +15
- Maximum from all eyewitness reports together: +30
- An event with eyewitness reports and no instrument support is capped at 40% and never goes out as a public alert. It goes to the analyst.
- Total is capped at 100.

The level thresholds are settings in the database, so they can be changed without rebuilding the app.

#### Sensor fusion, Activity Level rules and event status *(Added v1.1)*

**INN-01 — Sensor fusion into the confidence score.** Makes the rules above explicit. *(Updated v1.1)*

- Confidence = min(100, S + K + min(30, E) − P), where:
  - S (stations) = 50 when 2 or more stations triggered together, otherwise 0.
  - K (seismoscopes) = 20 when at least one seismoscope matches, otherwise 0.
  - E (eyewitnesses) = 15 for a trusted observer confirmation, plus 15 for each felt-validated zone (COR-03). E is capped at 30, as in v1.0.
  - P (penalty, Proposed) = 10 when half or more of the linked reports are flagged `implausible_intensity`, otherwise 0.
  - When S = 0 and K = 0, the total is capped at 40 (v1.0 rule).
- Each report's weight is its reporter's reputation times the plausibility multipliers (FLT-03). Zone medians and felt shares use these weights.
- The Event stores `confidenceBreakdown` (stations, seismoscopes, eyewitness, penalty) and the dashboard shows it, so analysts can see why the score is what it is.
- **Acceptance criteria**
  1. Given 3 stations, 1 seismoscope, 1 trusted observer and 2 felt-validated zones, then confidence is 100, with breakdown stations 50, seismoscopes 20, eyewitness 30, penalty 0.
  2. Given 3 felt-validated zones and no instrument detection, then confidence is 30, and it can never exceed 40.
  3. Given 2 stations and 1 trusted observer, then confidence is 65.

**Activity Level rules (Proposed, stored as settings).** These turn the level table above into testable rules.

| Level | Rule |
|---|---|
| 1 Calm | No event, or noise only |
| 2 Small activity | An `instrumental_only` event, or felt zones with a median of MMI III or less |
| 3 Noticeable | Instrumental and ground support, with a felt-validated zone median (or a trusted observer report) of MMI IV–V |
| 4 Strong | Instrumental and ground support, with 3 or more felt-validated zones, or a felt-validated zone median (or a trusted observer report) of MMI VI or more |
| 5 Dangerous | Instrumental and ground support with an instrumental or predicted MMI of VIII or more in a zone; or ash or gas confirmed by a trusted observer and an analyst |

- Without ground support, the automatic level is capped at 2. Only an analyst can raise it (FLT-02).
- Crowd-only levels are shown to analysts but never published (v1.0 rule).
- The Activity Level shown in the app is the highest level among confirmed events in the user's region in the last 24 hours, or 1 when there are none (Proposed).

**Event status (Proposed).**

- **Instrumental support:** at least two instrument detections agree (2 stations, a station and a seismoscope, or 2 seismoscopes).
- **Ground support:** at least one felt-validated zone, or one trusted observer report of shaking.
- `confirmed`: instrumental support with an epicentre triangulated from 3 or more stations; or instrumental support plus ground support; or an analyst confirmed it.
- `unverified`: everything else, including crowd-only clusters and events seen by only two instruments with no ground support. These wait for more data or for the analyst.
- `rejected`: an analyst rejected it, or a crowd-only cluster got no instrument support within 30 minutes and more than half of its reports are flagged.
- Status and alerting are separate. A `confirmed` event without ground support still never sends an automatic alert (FLT-02).
- **Acceptance criteria**
  1. Given 4 stations and no reports, then the event is `confirmed`, `sourceSupport.ground` is false, and no alert is sent.
  2. Given 10 reports in Limbe, no instrument detection for 30 minutes, and 6 of the reports flagged, then the cluster is `rejected` and still visible in the analyst history.
  3. Given an analyst rejects an event, then its status is `rejected`, its reports become "logged only", and any queued alert is cancelled.

### 7.4 Checking eyewitness reports

These rules follow how USGS “Did You Feel It?” and EMSC handle public reports:

- **Group by area.** Reports are averaged by zone. A few extreme reports disappear when enough people report.
- **Minimum group size.** At least 5 different people in a zone before the group counts.
- **One report per person per event** within a 10-minute window.
- **Verified phone number.** Every reporter signs in with a phone number verified by SMS.
- **Location check.** Reports far outside the region are logged and ignored.
- **Physical sense check.** A report much stronger than the instruments allow, or strong shaking far from the estimated epicentre, is flagged and down-weighted.
- **“I felt nothing” counts.** These reports stop the average from being too high.
- **Reputation.** People whose past reports matched instruments gain weight. People who repeatedly report events no instrument saw lose weight.
- **Rate limits** against spam.

Every report ends up as one of three outcomes: **Logged only**, **Needs analyst review**, or **Counts toward the event**.

#### Challenge requirements: noise and false-positive filtering *(Added v1.1)*

**FLT-01 — Pranks and duplicates never trigger alerts without instruments.** Already in §6, §7.3 and the rules above. *(Covered; acceptance criteria added in v1.1)*

- **Acceptance criteria**
  1. Given 20 "severe" reports from 20 different verified numbers in Limbe within 5 minutes and no station or seismoscope detection within 10 minutes, then the cluster is `unverified` with classification `crowd_only`, its confidence is 40 or less, no SMS, push or app notice is queued, and it appears in the analyst review queue.
  2. Given one phone sends 3 reports in 10 minutes through the app, SMS and USSD, then only the first counts and the other two are flagged `duplicate` with weight 0.

**FLT-02 — Instruments without ground confirmation never trigger alerts automatically.** *(Updated v1.1: the §6 column changed)*

- Instrument-only events never alert the public or responders automatically. When the predicted MMI in any zone is V or more, the on-duty analyst is paged (INN-03). Smaller ones are shown on the dashboard. The analyst can confirm the event and send an alert by hand.
- **Acceptance criteria**
  1. Given a simulated event seen by 4 stations and 1 seismoscope, with a predicted MMI of VI in Buea and no eyewitness reports, then no public alert and no responder SMS is sent automatically, the Activity Level stays at 2, and the analyst gets a review notification within 30 seconds.
  2. Given the analyst approves that event as Level 4, then the alert goes out as described in §7.5 and the Event records `approvedBy`.

**FLT-03 — Validation rules.** Makes the list above concrete. *(Updated v1.1; all values are Proposed settings)*

| Rule | Default | Effect |
|---|---|---|
| Verified identity | App and web: phone verified by SMS code. SMS and USSD: the sender's number. | Not verified → logged only |
| One report per person per event | One per reporter in a 10-minute window, across all channels | Later ones flagged `duplicate`, weight 0 |
| Rate limit per phone | 5 reports per 24 hours; 3 SMS or USSD reports per hour | Extra ones flagged `rate_limited` and logged only; an SMS reply explains the limit |
| Geographic plausibility | GPS or zone within 60 km of the region centre (4.20°N, 9.17°E) | Otherwise `out_of_region`, logged only |
| GPS versus chosen zone | GPS more than 5 km outside the chosen zone | `gps_zone_mismatch`, zone taken from GPS, weight × 0.5 |
| Time plausibility | `feltAt` at most 5 minutes in the future and at most 72 hours before receipt | Otherwise logged only |
| Physical sense check | Reported MMI at least 2 above the predicted MMI for the zone (COR-03) | `implausible_intensity`, weight × 0.3, excluded from felt validation |
| Reputation | Starts at 0.5. +0.05 when a report matches an instrumental event; −0.1 when an analyst rejects a crowd-only report. Kept between 0.1 and 1.0. Trusted observers: 1.0. | Weight multiplier |
| Suspicious burst | See INN-02 | Weight 0 until an analyst reviews |
| Media | At most 4 files; photos up to 10 MB; videos up to 60 MB and 60 s (as built in the app) | File rejected, report kept |

Report outcomes (Proposed):

- **Counts toward the event:** linked to an event with instrumental support, and not flagged `duplicate`, `rate_limited`, `out_of_region`, `implausible_intensity` or `suspicious_burst`.
- **Needs analyst review:** linked to a crowd-only event, or flagged `gps_zone_mismatch`, `implausible_intensity` or `suspicious_burst`.
- **Logged only:** duplicate, rate-limited, out of region, too old, identity not verified, or not linked to any event.

- **Acceptance criteria**
  1. Given each rule in the table, a unit test sends a report that breaks it and checks the flag, weight and outcome listed above.
  2. Given a reporter with reputation 0.5 whose report later matches an instrumental event, then the reputation becomes 0.55.
  3. Given a phone sends a 4th SMS report within one hour, then it is logged only and the phone receives the limit message.

### 7.5 Reports and alerts

**Weekly report**

- Sent every Monday morning by SMS (the time is a setting).
- Contains the week’s Activity Level, Confidence, number of tremors, whether any were felt, and what to do.

**Alerts**

- **Level 3:** an app notice, and an optional SMS to people who subscribed for their zone.
- **Level 4 or 5 with Confidence of at least 70%** (placeholder): goes to the analyst. After approval it is sent as a flash SMS, plus a normal SMS copy so it stays in the inbox, plus an app notification.
- Alerts go only to the affected zones.
- An “All clear” message ends every alert.
- Every alert and its approval are logged.

**Message rules**

- Maximum 2 SMS segments.
- No technical words. Always say the level, the confidence, the time, and what to do.
- Safety instructions must be approved by civil protection before real use.
- Language is chosen at signup: English or Pidgin.

**Examples (Pidgin wording must be reviewed by a native speaker)**

- Weekly, English: “Fako Watch, week of 7 Dec: The mountain was mostly calm. 3 small tremors, none felt in town. Activity Level 1 of 5. 90% sure. No action needed.”
- Weekly, Pidgin: “Fako Watch, dis week: Di mountain dey calm. 3 small tremor, nobody feel for town. Level 1 for 5. 90% sure. No wahala.”
- Alert, English: “FAKO ALERT Level 4 of 5. Strong shaking now near Buea and Muea. 85% sure. Go outside to an open place, away from walls and trees. Wait for the next message.”
- Alert, Pidgin: “FAKO ALERT Level 4 for 5. Ground dey shake strong for Buea and Muea. 85% sure. Comot for house, go open place. Wait for next message.”

**INN-03 — Automated alert thresholds and what happens when they are crossed.** *(Updated v1.1)*

All thresholds are database settings (v1.0) and apply from the next correlation cycle without a redeploy.

| Event state | Automatic action | Human action |
|---|---|---|
| Any `unverified` event | Shown on the dashboard | Analyst may confirm or reject |
| Instrument-only, predicted MMI V or more in a zone | Page the on-duty analyst (FLT-02) | Analyst decides whether to alert |
| Crowd-only cluster | Analyst review queue | Analyst decides |
| Instrumental and ground support, Level 3 | App notice to affected zones, SMS to zone subscribers, responder SMS | None needed |
| Instrumental and ground support, Level 4–5, confidence below 70% | Level 3 actions, and page the analyst | Analyst may approve a Level 4–5 alert |
| Instrumental and ground support, Level 4–5, confidence 70% or more | Page the analyst. Responder SMS "possible Level X, pending verification". If nobody acts within 5 minutes, page again and page a second analyst (Proposed). | Approve: flash SMS, normal SMS and push to affected zones, and a full responder alert. Reject: responders get a stand-down SMS. |
| Anomaly flag (INN-02) | Dashboard banner and analyst notification | Analyst decides |
| Level stays at 1 for 60 minutes after an alert | Draft an "All clear" message | Analyst sends it (Proposed) |

- Responders are registered per zone. Responder SMS are short, in English, and always give the level, zones, confidence, time and whether the event is verified.
- **Acceptance criteria**
  1. Given a Level 3 event with instrumental and ground support in Buea, then within 60 seconds Buea users get the app notice, Buea subscribers get the SMS and Buea responders get a responder SMS. Users and responders in Limbe get nothing.
  2. Given a Level 4 event at 82% confidence, then no public message goes out before approval, the analyst is paged within 30 seconds, responders get the "pending verification" SMS, and the page repeats after 5 minutes without action.
  3. Given the analyst approves, then the flash SMS, normal SMS and push reach the affected zones within 60 seconds, and the Event shows `alert.sent = true` with `alert.sentAt`.
  4. Given an admin changes the Level 4–5 confidence threshold from 70 to 75, then the next event uses 75 without a redeploy.

### 7.6 Accounts

- Firebase Authentication with the phone number as the main identity, verified by an SMS code.
- Profile: optional name, zone, language, and alert subscriptions.
- Roles: resident, observer, analyst, admin.
- Privacy: phone numbers are never shown on the dashboard. Locations are kept at zone level unless the user adds GPS.

- *(Updated v1.1)* A fifth role, **responder**, gets Responder mode on the dashboard and responder SMS alerts for the zones it covers (DASH-06, INN-03).
- *(Added v1.1)* Reports and the dashboard identify reporters by a pseudonymous ID, never by phone number (§14.4).

### 7.7 Mobile app (Android first)

- **Screens:** sign in (phone and code), Inbox, message detail, Report, My reports, Settings (language and zone). A banner on the home screen shows the current level and confidence.
- **Inbox:** shows only messages from the Fako Watch sender, like the default messages app. It reads incoming SMS from the service’s sender ID, and also stores messages delivered through the app. It works with no internet. The messages also stay in the phone’s normal SMS inbox.
- **Reporting without internet:** the app pre-fills an SMS to the service number with a short code, for example “FAKO 4 BOOM GAS” (shaking level 4, a boom, gas seen). People without the app can send the same text.
- **Technical note:** reading SMS needs an Android development build, not Expo Go. Google Play restricts this permission, so the hackathon version is installed as an APK.

**RES-03 — SMS reporting.** Extends the coded SMS above. *(Updated v1.1)*

- The v1.0 example "FAKO 4 BOOM GAS" has no place in it. Format (Proposed): `FAKO <shaking 0–4> [zone] [sounds] [signs]`, words in any order after the number, not case-sensitive.
  - Shaking: 0 felt nothing, 1 light, 2 moderate, 3 strong, 4 severe, the same five answers as the app.
  - Zone: a zone name such as `BUEA` or `MOLYKO`. Without a zone, the sender's registered zone is used. An unknown sender with no zone is logged only.
  - Sounds: `RUMBLE`, `BOOM`. Signs: `GAS`, `ASH`, `ROCK`.
- The time the SMS is received is used as `feltAt`, unless the sender adds a time such as `T1814` (Proposed).
- Every accepted SMS gets a short confirmation reply. An unreadable SMS gets a reply that shows the format.
- **Acceptance criteria**
  1. Given "FAKO 3 BUEA BOOM GAS" from a registered number, then a report is stored with `channel: "sms"`, zone Buea, shaking strong, sound boom and sign gas, and the sender gets a confirmation reply.
  2. Given "fako 2" from a number registered in Molyko, then the report's zone is Molyko.
  3. Given "HELLO" sent to the service number, then nothing is stored and the sender gets the format reply.

*(Added v1.1)* **USSD** is for basic phones and is described in ING-EYE (§7.1). The app does not use it.

*(Added v1.1)* **Low bandwidth in the app (RES-01).** On a slow or metered connection, the app sends the report text at once and sends photos and videos later on Wi-Fi, unless the person taps "Send photos now" (Proposed).

### 7.8 Analyst dashboard (web)

- A live map centred on Mount Cameroon (about 4.2°N, 9.17°E).
- Station markers with online or offline status, estimated epicentres with uncertainty circles, and a heatmap of eyewitness reports.
- An event list showing confidence scores, which sources support each event, and the report outcomes.
- Pending alerts with Approve and Reject buttons.
- Filters by time, source and zone.
- Admin pages to manage observers, stations and thresholds.
- Light on data, so it loads on a weak connection.

#### Challenge requirements: monitoring dashboard *(Added v1.1)*

**DASH-01 — Live map centred on Mount Cameroon.** *(Covered; acceptance criteria added in v1.1)*

- **Acceptance criteria**
  1. Given the dashboard opens, then the map is centred on 4.20°N, 9.17°E at a zoom that shows Buea, Limbe, Tiko and Mutengene.
  2. Given a new or updated Event, then it appears on the map within 5 seconds without reloading the page (normal mode).

**DASH-02 — Stations and seismoscopes with their status.** *(Updated v1.1: seismoscopes and the "stale" state added)*

- Stations and seismoscopes have different marker shapes. Status is online, stale or offline (thresholds in RES-04), shown by colour and a text label, never by colour alone.
- Clicking a marker shows the device ID, type, last-seen time, battery level and power source.
- **Acceptance criteria**
  1. Given the registered devices, then each appears at its registered coordinates with the right marker shape.
  2. Given a station whose last heartbeat is 4 minutes old, then it shows "stale" with its last-seen time.

**DASH-03 — Estimated event zones.** *(Updated v1.1: zone shading added)*

- Each event shows its epicentre and uncertainty circle (v1.0), and the affected zones shaded by their median MMI.
- **Acceptance criteria**
  1. Given an event with `uncertaintyRadiusKm = 3.2`, then the circle drawn around the epicentre has a 3.2 km radius.
  2. Given an event with `locationMethod: "centroid_fallback"`, then the circle is dashed and labelled "approximate".
  3. Given felt-validated zones, then each is shaded by its median MMI, with a legend.

**DASH-04 — Heatmap of eyewitness reports.** *(Covered; acceptance criteria added in v1.1)*

- **Acceptance criteria**
  1. Given a selected time window, then the heatmap shows the reports in it, weighted by report weight (FLT-03), placed at zone level or at GPS when given (privacy rule in §7.6).
  2. Given flagged reports (duplicate, out of region, implausible), then they are hidden by default and shown with a toggle.

**DASH-05 — Confidence score for each event.** *(Covered; acceptance criteria added in v1.1)*

- **Acceptance criteria**
  1. Given any event, then its confidence (0–100) appears in the event list, the map popup and the event detail.
  2. Given the event detail, then the confidence breakdown (INN-01) is shown and adds up to the total.

**DASH-06 — Two modes: Analyst and Responder.** *(Added v1.1)*

| | Analyst mode | Responder mode |
|---|---|---|
| For | Geophysicists and civil protection analysts | Rapid responders in the field |
| Default for roles | analyst, admin | responder |
| Shows | Full map with sensors, event list with filters (time, source, zone), station picks and residuals, intensity by zone and elevation band (COR-03), report review queue, confidence breakdown, anomaly flags | One screen: highest current level, affected zones sorted by intensity, confidence, time since origin, volcanic signs, verification status, what to do, and contacts |
| Actions | Confirm or reject events, approve or reject alerts, send All clear, edit thresholds (admin) | Acknowledge the alert, call the coordination number |
| Design | Desktop first | Phone first (360 px wide), large text, works in low-bandwidth mode (RES-01) |

- **Acceptance criteria**
  1. Given a user with the responder role signs in, then Responder mode opens, and approve, reject and individual report text are not available.
  2. Given a screen 360 px wide, then Responder mode shows the level, zones and confidence without horizontal scrolling.
  3. Given an analyst, then they can switch to Responder mode to see what responders see.
  4. Given Responder mode, then the first load is under 300 KB (Proposed).

### 7.9 Offline and low-bandwidth

- The app inbox and the report form work with no internet.
- Reports queue on the phone and send later.
- SMS is the main delivery channel for alerts, not the internet.
- The dashboard and the app use small data sizes.

#### Challenge requirements: local context and resilience *(Added v1.1)*

**RES-01 — Low-bandwidth mode.** *(Updated v1.1)*

- Dashboard: turns on by itself when the browser reports a 2G connection or data saver, and can be turned on by hand (Proposed). In this mode there are no map tiles, only zone outlines and markers. It updates by polling `GET /v1/summary` every 60 seconds instead of keeping a live connection, and it loads photos and waveforms only when opened.
- App: report text goes first and media later (§7.7). The inbox and the activity status are cached on the phone (already built).
- **Acceptance criteria**
  1. Given a connection throttled to 400 kbit/s with 400 ms latency, then the dashboard in low-bandwidth mode shows the current events within 10 seconds, transfers less than 500 KB on first load, and less than 10 KB per minute afterwards (Proposed budgets).
  2. Given a call to `GET /v1/summary`, then the response is under 5 KB.

**RES-02 — Offline queuing for reports and sensor data.** Extends FR-6. *(Updated v1.1: sensor data added)*

- Reports: saved on the phone, sent when the connection returns, and they keep the time felt (FR-6). This is already built in the app, with a "Simulate offline mode" switch for testing.
- Sensor nodes: keep at least 24 hours of readings when they cannot reach the server, then upload them in time order, in batches marked `buffered: true` (Proposed). Each reading keeps its own `recordedAt`. Uploads are idempotent on `readingId`.
- The server accepts late readings and reports up to 72 hours old and re-runs correlation for that time window (Proposed).
- **Acceptance criteria**
  1. Given a phone is offline and a report felt at 09:58 is submitted at 10:00, when the connection returns at 10:30, then the report is sent automatically within 30 seconds, stored with `feltAt` 09:58 and `clientQueued: true`, and linked to the event at 09:58.
  2. Given a station is offline for 2 hours, when it reconnects, then its buffered readings are stored with their original times and any event in those 2 hours is re-correlated within 60 seconds.

**RES-04 — Power and network drops.** *(Added v1.1)*

- Every sensor node sends a heartbeat every 60 seconds with battery level, power source, buffered reading count, clock source and background noise level (§14.6) (Proposed).
- Status: online; **stale** after 3 minutes without a heartbeat or reading; **offline** after 10 minutes (Proposed).
- While a station within 30 km of an event's epicentre is stale or offline, the Event is marked `provisional` and the dashboard says so.
- When the dashboard itself loses its connection, it shows a banner with the time of the last update, and shows every sensor status as "unknown" until it reconnects.
- The app already shows an offline banner and keeps its cached inbox.
- **Acceptance criteria**
  1. Given station Tiko stops sending at 10:00, then the dashboard shows it stale at 10:03 and offline at 10:10, with last seen 10:00.
  2. Given it reconnects at 10:30 and uploads its buffered readings, then it shows online again, the readings keep their original times, and affected events are updated within 60 seconds, including their `provisional` flag.
  3. Given a heartbeat with battery under 20%, then the marker shows a low-battery warning.
  4. Given the dashboard's network drops, then within 10 seconds the banner appears and no sensor is shown as online.

### 7.10 Anomaly detection *(Added v1.1)*

**INN-02 — Anomaly detection.** All rules are settings (Proposed). Anomaly messages never use the words "eruption" or "prediction". They describe what was observed.

| Anomaly | Rule | What happens |
|---|---|---|
| Unusual activity rate | Located events in the last hour at least 3 standard deviations above the 7-day hourly average, and at least 5 events | `rate_anomaly` banner "Unusual number of small tremors"; analyst notified |
| Tremor-like signal | Dominant frequency of 1–5 Hz at 2 or more stations for more than 10 minutes | `tremor_like_signal` flag for the analyst |
| Sensor fault | Flat signal for 30 minutes, clipped amplitude in 3 readings in a row, P residual above 2 s in 5 events in a row, or reported position more than 100 m from the registry | `sensor_fault`; the sensor is excluded from confidence until an admin clears it |
| Suspicious report burst | 10 or more reports in one zone within 10 minutes, half or more from accounts less than 24 hours old, and no instrument support | `suspicious_burst`; those reports get weight 0 until reviewed |
| Volcanic sign cluster | 3 or more different people report gas or ash in one zone within 1 hour | Analyst notified, even without seismic activity |

- **Acceptance criteria**
  1. Given a simulated 7-day baseline of about 2 events per day, then 15 located events within 2 hours raise `rate_anomaly` within 5 minutes of the rule being met.
  2. Given a station that sends the same amplitude for 30 minutes, then it is flagged `sensor_fault` and its readings stop adding to confidence.
  3. Given 12 reports in Tiko within 10 minutes, 8 of them from accounts created that day, and no instrument detection, then they are flagged `suspicious_burst` with weight 0.
  4. Given 3 people report gas in Bokwango within an hour, then the analyst is notified.

### 7.11 Scalability *(Added v1.1)*

**INN-04 — More sensors, regions and volcanoes without redesign.** (Proposed)

- Every record carries a `regionId`. A region is one configuration document: name, centre, radius, zone polygons (GeoJSON) with elevation bands and site corrections, velocity model, MMI conversions, level and alert thresholds, message templates, languages and time zone.
- Stations and seismoscopes are added from the admin page, which creates the device record and its API key. No code change and no restart are needed.
- Correlation runs separately per region, so readings from two regions are never linked.
- Waveform snippets and media go to file storage, not to the database, so the database stays small.
- Delivery channels sit behind one interface, so Cell Broadcast can be added later as one more channel (§11).
- **Acceptance criteria**
  1. Given an admin adds a second region (for example a test region for another Cameroonian volcano) with only a configuration document and 3 stations, then the simulator can run a scenario there, the dashboard's region selector shows it, and no code was changed or redeployed.
  2. Given simulated events in both regions at the same time, then no Event contains readings or reports from the other region.
  3. Given a newly registered station, then its readings are used from the next correlation cycle.
  4. Given a load test of 50 station readings per second and 200 reports per minute for 10 minutes, then no data is lost and events are updated within 10 seconds (Proposed targets).

### 7.12 Simulator and replay mode *(Added v1.1)*

**DEMO-01 — A realistic end-to-end scenario.** Extends FR-2 and the demo script (§9). *(Updated v1.1)*

- The simulator plays a scenario file (JSON, Proposed) with a random seed, so the same run can be repeated. It sends data through the real ingestion endpoints (§7.1), never straight into the database.
- A scenario can include:
  - background noise triggers at a chosen rate;
  - events with epicentre, depth and strength, where station picks come from the velocity model (COR-02) with pick noise and seismoscope displacements come from distance;
  - eyewitness reports through the app, web, SMS and USSD, with intensity that drops with distance, including "I felt nothing";
  - fake reports: duplicates from the same phone, prank bursts with no instrument support, out-of-region reports and implausible intensities;
  - an offline phone whose report arrives late, and a station that loses power, buffers its data and uploads it later;
  - a replay of a real EMSC or USGS event.
- Commands (Proposed): `sim run <scenario> --speed 10 --seed 42`, `sim reset`, `sim replay <provider> <eventId>`.
- **Acceptance criteria**
  1. Given the main demo scenario at 10× speed, then at the end the dashboard shows one confirmed, felt event with the expected stations, seismoscope, linked report count and flagged reports, and the prank burst stays unverified with no alert.
  2. Given the same scenario and seed run twice, then the two Event objects are identical except for IDs and server receive times.
  3. Given `sim reset`, then all simulated data is removed and real data is untouched, because simulated records are marked (`source: "simulator"` or `simulated: true`).

## 8. Technical approach (proposed)

- **Mobile:** React Native with Expo (development build), TypeScript.
- **Auth and database:** Firebase Authentication (phone), Firestore, and Cloud Functions for the backend logic. If Functions limits become a problem, move the logic to a small Node service.
- **SMS provider:** to be chosen. It must support both normal SMS and flash SMS on MTN and Orange Cameroon. Firebase’s own verification codes are separate from the alert SMS.
- **Message writing:** Claude API, given structured numbers and a strict template. If the API is unreachable, the backend falls back to fixed templates.
- **Dashboard:** web app with a map library such as MapLibre or Leaflet and OpenStreetMap tiles.
- **Main collections:** stations, readings, seismoscopeRecords, reports, events, alerts, messages, users.

- *(Added v1.1)* **Correlation engine (Proposed):** run it from the start in the small Node service that v1.0 already allows, because sliding time windows, late-data re-correlation (RES-02) and the simulator clock fit a long-running process better than per-document triggers. Firestore stays the database and the live channel.
- *(Added v1.1)* **Ingestion API (Proposed):** the HTTPS endpoints listed in §7.1, with per-device API keys and Firebase ID tokens.
- *(Added v1.1)* **Data contract (Proposed):** the JSON Schema files of §14 live in a shared `schemas/` folder and are checked at every endpoint, in the simulator and in the app.
- *(Added v1.1)* **Live updates (Proposed):** Firestore listeners in normal mode; polling `GET /v1/summary` in low-bandwidth mode (RES-01).
- *(Added v1.1)* **Time:** stored in UTC and shown in Africa/Douala time (COR-04).
- *(Added v1.1)* **Extra collections:** regions, seismoscopes, heartbeats, settings.

## 9. Demo script

1. The mountain is calm. The app shows Level 1.
2. The simulator triggers a small tremor. Three stations react and the dashboard shows an event with an estimated epicentre.
3. A single prank report arrives. It is logged only, with no alert.
4. Several people in Buea report shaking. Confidence rises on the dashboard.
5. A stronger tremor is triggered. The event reaches Level 4 and waits for approval. The analyst approves, and a flash SMS appears on a phone and in the app.
6. A phone goes offline and a report is made. It is sent when the phone reconnects.
7. The weekly report is sent in English and in Pidgin.

*(Added v1.1)* Extra beats so the demo covers every requirement of the brief. They run as one simulator scenario (DEMO-01):

8. Background noise: single-station triggers show up in the station statistics but create no event (COR-05).
9. A seismoscope on the flank records the tremor. Its marker lights up and the event lists it (ING-SCOPE, DASH-02).
10. The same phone reports three times, through the app, SMS and USSD. Only the first report counts (FLT-03).
11. A burst of "severe" reports in Tiko with no instrument support stays unverified, capped at 40%, with no alert (FLT-01).
12. An instrument-only tremor pages the analyst but sends no alert (FLT-02).
13. A station loses power. The dashboard shows it stale, then offline. It reconnects, uploads its buffered data, and the event updates (RES-04).
14. Responder mode shows the affected zones and the "pending verification" SMS (DASH-06, INN-03).
15. The dashboard loads in low-bandwidth mode on a throttled connection (RES-01).

## 10. How this meets the judging criteria

- **Data integration and accuracy (30%):** three sources with timestamps, zones and intensity scale aligned, plus epicentre estimation. *(v1.1: ING-SEIS, ING-SCOPE, ING-EYE, COR-01 to COR-05, FLT-01 to FLT-03, EVT-01)*
- **Usability and visualization (25%):** a plain-language app for residents and a clear map dashboard for analysts. *(v1.1: plus a Responder mode for field teams; DASH-01 to DASH-06)*
- **Local context and resilience (25%):** SMS, flash SMS, offline inbox, offline report queue, Pidgin. *(v1.1: plus USSD, sensor buffering and stale states; RES-01 to RES-04)*
- **Innovation and scalability (20%):** confidence scoring that combines instruments with weighted crowd reports, and a path to Cell Broadcast. *(v1.1: INN-01 to INN-04)*
- *(Added v1.1)* DEMO-01 shows all four criteria in one simulator run. §15 maps every requirement to its criterion.

## 11. Risks and open questions

- **Flash SMS support and cost** on Cameroonian networks must be confirmed with the provider.
- **Cell Broadcast** needs the telecom operators and authorities, so it is presented as the scaling plan only.
- **iPhone** apps cannot read SMS. The solution (push notifications and a web view, for example) is still to be decided.
- **No prediction claims.** The system rates current activity. It should carry a line that it is not an official alert, and the wording needs agreement with civil protection or the observatory.
- **Thresholds** for levels and confidence need review by a geophysicist.
- **Pidgin wording** needs a native-speaker review.
- **Privacy:** phone numbers and locations must be stored and shown carefully.
- **False alarms** cause panic, which is why Level 4 and 5 need human approval.
- **Google Play** limits SMS permissions for public release.
- **Firebase phone verification** costs money and has quotas. Test phone numbers can be used for the demo.

- *(Added v1.1)* **Velocity model and MMI conversions** are borrowed defaults: Vp 6.0 km/s, and the Worden et al. (2012) equations derived from California data. Fako's volcanic rock and soft coastal ground may make locations and intensities wrong. The coefficients must be checked against the paper and calibrated by a geophysicist.
- *(Added v1.1)* **Mechanical seismoscopes** give a time window, not an exact time. When several tremors happen close together, a record may be linked to the wrong event.
- *(Added v1.1)* **No automatic alert without ground confirmation (FLT-02).** A strong tremor at night, when few people report, waits for the analyst. Paging and the 5-minute re-page (INN-03) shorten this delay but do not remove it.
- *(Added v1.1)* **USSD** is simulated. A real USSD code needs an operator or an aggregator.
- *(Added v1.1)* **Zone boundaries and elevations** are not sourced yet. The elevation bands in COR-03 are estimates.
- *(Added v1.1)* **Responders** are a new user group. The demo needs named organisations and contacts.
- *(Added v1.1)* **Device clocks.** Low-cost sensors without GNSS or NTP time make P and S picks useless for triangulation.

## 12. Build order

**Must have for the demo**

- Station simulator and ingestion endpoint
- Event matching, epicentre estimate, level and confidence scoring
- Eyewitness report form with validation rules
- Phone sign-in with Firebase
- App inbox and report screen
- Analyst map dashboard with the Approve button
- Flash SMS and normal SMS delivery
- Weekly report in English and Pidgin
- *(Added v1.1)* Simulator and replay for all three sources, with fake and duplicate reports (DEMO-01)
- *(Added v1.1)* Seismoscope ingestion through the observer form and the device API, and the observer role it needs (ING-SCOPE)
- *(Added v1.1)* Coded SMS reports and simulated USSD (ING-EYE, RES-03)
- *(Added v1.1)* Offline report queue (RES-02, already built in the app) and sensor buffering
- *(Added v1.1)* Alignment to UTC, WGS84 and MMI (COR-04), noise filtering (COR-05) and felt validation by zone (COR-03)
- *(Added v1.1)* The Event object and event status (EVT-01, §7.3)
- *(Added v1.1)* Validation rules (FLT-03) and anomaly detection (INN-02), which the filtering relies on
- *(Added v1.1)* Sensor heartbeats and stale or offline states (RES-04)
- *(Added v1.1)* Seismoscopes on the map, zone shading, Responder mode and low-bandwidth mode (DASH-02, DASH-03, DASH-06, RES-01)
- *(Added v1.1)* `regionId` on every record and the region configuration document (INN-04)

**Should have**

- EMSC or USGS import
- Seismoscope entry form *(moved to Must have in v1.1, see ING-SCOPE)*
- Offline report queue *(moved to Must have in v1.1, see RES-02)*
- Coded SMS reports *(moved to Must have in v1.1, see RES-03)*
- Trusted observer role and reputation scoring *(v1.1: the observer role itself moved to Must have for ING-SCOPE; reputation scoring stays here)*
- *(Added v1.1)* A second region in the demo (INN-04)
- *(Added v1.1)* Waveform snippets (ING-SEIS)

**Later**

- iPhone solution
- Cell Broadcast
- Real sensors
- Google Play release

## 13. Work split

**What you do yourself**

- Choose an SMS provider, get an account, and confirm flash SMS works on MTN and Orange.
- Create the Firebase project, switch on phone sign-in, and add test phone numbers.
- Find a geophysicist or observatory contact to review the levels and thresholds.
- Get the Pidgin messages reviewed by a native speaker.
- Prepare 3 to 5 Android test phones.
- Prepare the Cell Broadcast part of the presentation.
- *(Added v1.1)* Ask the geophysicist to check the velocity model, the MMI conversions, and the level and status rules (COR-02, COR-04, §7.3).
- *(Added v1.1)* Provide zone boundaries and elevations, or approve taking them from OpenStreetMap and a terrain model.
- *(Added v1.1)* Name the responder organisations and contacts for the demo (DASH-06, INN-03).
- *(Added v1.1)* Decide whether SMS and USSD are simulated in a web page or run through a provider sandbox.

**What your coding agent does**

- The backend, the simulator, the scoring rules and the message writing.
- The Android app and the analyst dashboard.
- The SMS integration, once you give it the provider details.

A detailed prompt for the coding agent can be written next, in plain text, from this document.

## 14. Data contract *(Added v1.1)*

These JSON Schemas (draft 2020-12) are the single data format for the backend, the simulator, the app and the dashboard (Proposed). They live in a shared `schemas/` folder and every endpoint validates against them. Rules for all of them:

- Field names are camelCase. Units are part of the name (`Km`, `M`, `S`, `Hz`, `Mm`, `CmS`, `Pct`).
- Timestamps are UTC and end in `Z` (COR-04). Coordinates are WGS84 decimal degrees.
- Fields described as "Server" are set by the backend. Clients may leave them out, and the server overwrites any value a client sends.
- Schemas are strict: unknown fields are rejected. A new field means a new minor `schemaVersion` (1.0 → 1.1), released on the server first.
- Some checks cannot be written in JSON Schema and are done by the server: `sArrival` after `pArrival`, IDs that exist in the registry, device position within 100 m of the registry, and zone IDs that belong to the region.

### 14.1 Common definitions

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "common.schema.json",
  "title": "Fako Watch common definitions",
  "$defs": {
    "SchemaVersion": { "type": "string", "pattern": "^1\\.[0-9]+$" },
    "Id": { "type": "string", "minLength": 1, "maxLength": 64, "pattern": "^[A-Za-z0-9_-]+$" },
    "UtcTimestamp": {
      "type": "string",
      "format": "date-time",
      "pattern": "Z$",
      "description": "ISO 8601 in UTC, for example 2026-12-07T17:14:03.40Z."
    },
    "GeoPoint": {
      "type": "object",
      "required": ["latitude", "longitude"],
      "properties": {
        "latitude": { "type": "number", "minimum": -90, "maximum": 90 },
        "longitude": { "type": "number", "minimum": -180, "maximum": 180 },
        "elevationM": { "type": "number", "description": "Metres above sea level." },
        "accuracyM": { "type": "number", "minimum": 0 }
      },
      "additionalProperties": false
    },
    "Mmi": { "type": "integer", "minimum": 1, "maximum": 12 },
    "ShakingAnswer": { "enum": ["none", "light", "moderate", "strong", "severe"] },
    "Sound": { "enum": ["rumble", "boom"] },
    "VolcanicSign": { "enum": ["gas_smoke", "ash_dust", "rockfall"] },
    "ElevationBand": { "enum": ["high", "middle", "low", "unknown"] },
    "Amplitude": {
      "type": "object",
      "required": ["value", "unit"],
      "properties": {
        "value": { "type": "number", "minimum": 0 },
        "unit": { "enum": ["counts", "nm", "um_s", "cm_s", "cm_s2"] }
      },
      "additionalProperties": false
    }
  }
}
```

### 14.2 Seismic reading (ING-SEIS)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "seismic-reading.schema.json",
  "title": "SeismicReading",
  "description": "One station detection.",
  "type": "object",
  "required": ["schemaVersion", "readingId", "regionId", "stationId", "location", "recordedAt", "pArrival", "amplitude", "dominantFrequencyHz", "mode", "source"],
  "properties": {
    "schemaVersion": { "$ref": "common.schema.json#/$defs/SchemaVersion" },
    "readingId": { "$ref": "common.schema.json#/$defs/Id", "description": "Generated by the sender. A repeated ID is ignored." },
    "regionId": { "$ref": "common.schema.json#/$defs/Id" },
    "stationId": { "$ref": "common.schema.json#/$defs/Id" },
    "location": { "$ref": "common.schema.json#/$defs/GeoPoint" },
    "recordedAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "Trigger time at the station." },
    "originalOffsetMinutes": { "type": "integer", "minimum": -720, "maximum": 840, "description": "Server. Offset of the timestamp as sent." },
    "clockSource": { "enum": ["gnss", "ntp", "unsynced"] },
    "pArrival": { "$ref": "common.schema.json#/$defs/UtcTimestamp" },
    "sArrival": { "anyOf": [{ "$ref": "common.schema.json#/$defs/UtcTimestamp" }, { "type": "null" }] },
    "amplitude": { "$ref": "common.schema.json#/$defs/Amplitude" },
    "pgvCmS": { "type": "number", "minimum": 0, "description": "Peak ground velocity. The server computes it from amplitude and station gain when missing." },
    "pgaCmS2": { "type": "number", "minimum": 0 },
    "dominantFrequencyHz": { "type": "number", "exclusiveMinimum": 0 },
    "mode": { "enum": ["parametric", "waveform"] },
    "waveform": {
      "type": "object",
      "required": ["channel", "sampleRateHz", "startTime"],
      "properties": {
        "channel": { "type": "string", "maxLength": 8, "description": "For example HHZ." },
        "sampleRateHz": { "type": "number", "exclusiveMinimum": 0, "maximum": 200 },
        "startTime": { "$ref": "common.schema.json#/$defs/UtcTimestamp" },
        "samples": { "type": "array", "items": { "type": "number" }, "maxItems": 12000 },
        "uri": { "type": "string", "format": "uri" }
      },
      "oneOf": [{ "required": ["samples"] }, { "required": ["uri"] }],
      "additionalProperties": false
    },
    "source": { "enum": ["station", "simulator", "replay", "csv_upload"] },
    "buffered": { "type": "boolean", "default": false },
    "receivedAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "Server." },
    "associated": { "type": "boolean", "description": "Server. False for noise triggers (COR-05)." },
    "mmiInstrumental": { "type": "number", "minimum": 1, "maximum": 12, "description": "Server. From PGV or PGA (COR-04)." }
  },
  "if": { "properties": { "mode": { "const": "waveform" } } },
  "then": { "required": ["waveform"] },
  "additionalProperties": false
}
```

### 14.3 Seismoscope reading (ING-SCOPE)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "seismoscope-reading.schema.json",
  "title": "SeismoscopeReading",
  "description": "One seismoscope record, from a device or an observer form.",
  "type": "object",
  "required": ["schemaVersion", "readingId", "regionId", "deviceId", "deviceType", "location", "recordedAt", "timeUncertaintyS", "peakDisplacementMm", "direction", "source"],
  "properties": {
    "schemaVersion": { "$ref": "common.schema.json#/$defs/SchemaVersion" },
    "readingId": { "$ref": "common.schema.json#/$defs/Id" },
    "regionId": { "$ref": "common.schema.json#/$defs/Id" },
    "deviceId": { "$ref": "common.schema.json#/$defs/Id" },
    "deviceType": { "enum": ["mechanical", "low_cost_digital"] },
    "location": { "$ref": "common.schema.json#/$defs/GeoPoint" },
    "recordedAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "Best estimate of the shaking time. For mechanical devices, the middle of the observation window." },
    "timeUncertaintyS": { "type": "number", "minimum": 0, "description": "Half-width of the time window." },
    "peakDisplacementMm": { "type": "number", "minimum": 0 },
    "direction": {
      "type": "object",
      "required": ["majorAxisAzimuthDeg"],
      "properties": {
        "majorAxisAzimuthDeg": { "type": "number", "minimum": 0, "exclusiveMaximum": 180, "description": "Main axis of motion, degrees clockwise from north." },
        "northSouthMm": { "type": "number", "minimum": 0 },
        "eastWestMm": { "type": "number", "minimum": 0 },
        "verticalMm": { "type": "number", "minimum": 0 },
        "label": { "type": "string", "maxLength": 8, "description": "For example NE-SW." }
      },
      "additionalProperties": false
    },
    "trace": {
      "type": "object",
      "required": ["format"],
      "properties": {
        "format": { "enum": ["photo", "csv", "json"] },
        "uri": { "type": "string", "format": "uri" },
        "sampleRateHz": { "type": "number", "exclusiveMinimum": 0 },
        "samples": {
          "type": "object",
          "description": "Digitized trace, one array per axis, all the same length, at sampleRateHz.",
          "required": ["northSouthMm", "eastWestMm"],
          "properties": {
            "northSouthMm": { "type": "array", "items": { "type": "number" }, "maxItems": 12000 },
            "eastWestMm": { "type": "array", "items": { "type": "number" }, "maxItems": 12000 },
            "verticalMm": { "type": "array", "items": { "type": "number" }, "maxItems": 12000 }
          },
          "additionalProperties": false
        }
      },
      "additionalProperties": false
    },
    "enteredBy": { "$ref": "common.schema.json#/$defs/Id", "description": "Observer user ID, for form entries." },
    "source": { "enum": ["device", "observer_form", "simulator", "replay", "csv_upload"] },
    "buffered": { "type": "boolean", "default": false },
    "receivedAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "Server." },
    "mmiEstimate": { "$ref": "common.schema.json#/$defs/Mmi", "description": "Server. From the placeholder table in COR-04." }
  },
  "allOf": [
    { "if": { "properties": { "source": { "const": "observer_form" } } }, "then": { "required": ["enteredBy"] } },
    { "if": { "properties": { "deviceType": { "const": "low_cost_digital" } } }, "then": { "required": ["trace"] } }
  ],
  "additionalProperties": false
}
```

### 14.4 Eyewitness report (ING-EYE)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "eyewitness-report.schema.json",
  "title": "EyewitnessReport",
  "description": "One eyewitness report from any channel.",
  "type": "object",
  "required": ["schemaVersion", "reportId", "regionId", "reporterId", "channel", "zoneId", "feltAt", "shaking", "sounds", "visibleSigns"],
  "properties": {
    "schemaVersion": { "$ref": "common.schema.json#/$defs/SchemaVersion" },
    "reportId": { "$ref": "common.schema.json#/$defs/Id" },
    "regionId": { "$ref": "common.schema.json#/$defs/Id" },
    "reporterId": { "$ref": "common.schema.json#/$defs/Id", "description": "Pseudonymous user ID. Never a phone number." },
    "channel": { "enum": ["app", "web", "sms", "ussd"] },
    "zoneId": { "$ref": "common.schema.json#/$defs/Id" },
    "gps": { "$ref": "common.schema.json#/$defs/GeoPoint" },
    "feltAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "When the person felt it, after clock correction." },
    "originalOffsetMinutes": { "type": "integer", "minimum": -720, "maximum": 840 },
    "createdAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "Phone clock when the report was written." },
    "sentAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "Phone clock when it was transmitted. Used to estimate clock error." },
    "receivedAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "Server." },
    "clientQueued": { "type": "boolean", "description": "True when the report waited in the offline queue." },
    "shaking": { "$ref": "common.schema.json#/$defs/ShakingAnswer" },
    "mmi": { "$ref": "common.schema.json#/$defs/Mmi", "description": "Server. From the shaking answer (COR-04)." },
    "sounds": { "type": "array", "items": { "$ref": "common.schema.json#/$defs/Sound" }, "uniqueItems": true },
    "visibleSigns": { "type": "array", "items": { "$ref": "common.schema.json#/$defs/VolcanicSign" }, "uniqueItems": true },
    "description": { "type": "string", "maxLength": 500 },
    "media": {
      "type": "array",
      "maxItems": 4,
      "items": {
        "type": "object",
        "required": ["mediaId", "type", "uri"],
        "properties": {
          "mediaId": { "$ref": "common.schema.json#/$defs/Id" },
          "type": { "enum": ["image", "video"] },
          "uri": { "type": "string", "format": "uri" },
          "sizeBytes": { "type": "integer", "minimum": 0 },
          "durationMs": { "type": "integer", "minimum": 0 },
          "uploadState": { "enum": ["pending", "uploaded"] }
        },
        "additionalProperties": false
      }
    },
    "rawText": { "type": "string", "maxLength": 480, "description": "Original SMS text or USSD answers, kept for audit." },
    "simulated": { "type": "boolean", "default": false },
    "eventId": { "anyOf": [{ "$ref": "common.schema.json#/$defs/Id" }, { "type": "null" }], "description": "Server." },
    "outcome": { "enum": ["logged_only", "needs_review", "counts_toward_event"], "description": "Server." },
    "flags": {
      "type": "array",
      "uniqueItems": true,
      "items": { "enum": ["duplicate", "rate_limited", "out_of_region", "gps_zone_mismatch", "implausible_intensity", "clock_corrected", "suspicious_burst", "crowd_only", "late"] },
      "description": "Server."
    },
    "weight": { "type": "number", "minimum": 0, "maximum": 1, "description": "Server. Reputation times plausibility multipliers (FLT-03)." }
  },
  "allOf": [
    { "if": { "properties": { "channel": { "enum": ["sms", "ussd"] } } }, "then": { "required": ["rawText"] } }
  ],
  "additionalProperties": false
}
```

### 14.5 Event (EVT-01)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "event.schema.json",
  "title": "Event",
  "description": "One correlated event. Produced by the backend only.",
  "type": "object",
  "required": ["schemaVersion", "eventId", "regionId", "originTime", "epicenter", "uncertaintyRadiusKm", "locationMethod", "contributingStations", "contributingSeismoscopes", "linkedReportCount", "intensityByZone", "volcanicSigns", "classification", "sourceSupport", "activityLevel", "confidence", "confidenceBreakdown", "status", "alert", "provisional", "createdAt", "updatedAt"],
  "properties": {
    "schemaVersion": { "$ref": "common.schema.json#/$defs/SchemaVersion" },
    "eventId": { "$ref": "common.schema.json#/$defs/Id" },
    "regionId": { "$ref": "common.schema.json#/$defs/Id" },
    "originTime": { "$ref": "common.schema.json#/$defs/UtcTimestamp" },
    "epicenter": { "anyOf": [{ "$ref": "common.schema.json#/$defs/GeoPoint" }, { "type": "null" }], "description": "Null only when locationMethod is none." },
    "depthKm": { "type": ["number", "null"], "minimum": 0 },
    "depthFixed": { "type": "boolean", "description": "True when depth was fixed at the default because only 3 stations were available (COR-02)." },
    "uncertaintyRadiusKm": { "type": ["number", "null"], "minimum": 0 },
    "locationMethod": { "enum": ["sp_triangulation", "centroid_fallback", "external_catalog", "analyst", "none"] },
    "contributingStations": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["stationId", "readingId", "pArrival"],
        "properties": {
          "stationId": { "$ref": "common.schema.json#/$defs/Id" },
          "readingId": { "$ref": "common.schema.json#/$defs/Id" },
          "pArrival": { "$ref": "common.schema.json#/$defs/UtcTimestamp" },
          "sArrival": { "anyOf": [{ "$ref": "common.schema.json#/$defs/UtcTimestamp" }, { "type": "null" }] },
          "spIntervalS": { "type": ["number", "null"], "minimum": 0 },
          "distanceKm": { "type": ["number", "null"], "minimum": 0 },
          "residualS": { "type": ["number", "null"] },
          "pgvCmS": { "type": ["number", "null"], "minimum": 0 },
          "mmiInstrumental": { "type": ["number", "null"], "minimum": 1, "maximum": 12 }
        },
        "additionalProperties": false
      }
    },
    "contributingSeismoscopes": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["deviceId", "readingId", "peakDisplacementMm"],
        "properties": {
          "deviceId": { "$ref": "common.schema.json#/$defs/Id" },
          "readingId": { "$ref": "common.schema.json#/$defs/Id" },
          "peakDisplacementMm": { "type": "number", "minimum": 0 },
          "majorAxisAzimuthDeg": { "type": "number", "minimum": 0, "exclusiveMaximum": 180 },
          "distanceKm": { "type": ["number", "null"], "minimum": 0 },
          "mmiEstimate": { "$ref": "common.schema.json#/$defs/Mmi" }
        },
        "additionalProperties": false
      }
    },
    "linkedReportCount": { "type": "integer", "minimum": 0, "description": "Reports with outcome counts_toward_event." },
    "reportStats": {
      "type": "object",
      "description": "duplicates is a subset of loggedOnly; feltNothing is a subset of counted.",
      "properties": {
        "counted": { "type": "integer", "minimum": 0 },
        "needsReview": { "type": "integer", "minimum": 0 },
        "loggedOnly": { "type": "integer", "minimum": 0 },
        "duplicates": { "type": "integer", "minimum": 0 },
        "feltNothing": { "type": "integer", "minimum": 0 }
      },
      "additionalProperties": false
    },
    "intensityByZone": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["zoneId", "elevationBand", "reporterCount", "feltValidated"],
        "properties": {
          "zoneId": { "$ref": "common.schema.json#/$defs/Id" },
          "elevationBand": { "$ref": "common.schema.json#/$defs/ElevationBand" },
          "reporterCount": { "type": "integer", "minimum": 0 },
          "feltRatio": { "type": "number", "minimum": 0, "maximum": 1 },
          "medianMmi": { "anyOf": [{ "$ref": "common.schema.json#/$defs/Mmi" }, { "type": "null" }] },
          "predictedMmi": { "type": ["number", "null"], "minimum": 1, "maximum": 12 },
          "feltValidated": { "type": "boolean" }
        },
        "additionalProperties": false
      }
    },
    "volcanicSigns": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["sign", "zoneId", "reportCount", "confirmedBy"],
        "properties": {
          "sign": { "$ref": "common.schema.json#/$defs/VolcanicSign" },
          "zoneId": { "$ref": "common.schema.json#/$defs/Id" },
          "reportCount": { "type": "integer", "minimum": 1 },
          "confirmedBy": { "enum": ["none", "trusted_observer", "analyst"] }
        },
        "additionalProperties": false
      }
    },
    "classification": { "enum": ["instrumental_only", "felt", "crowd_only"] },
    "sourceSupport": {
      "type": "object",
      "required": ["instrumental", "ground"],
      "properties": {
        "instrumental": { "type": "boolean" },
        "ground": { "type": "boolean" }
      },
      "additionalProperties": false
    },
    "activityLevel": { "type": "integer", "minimum": 1, "maximum": 5 },
    "confidence": { "type": "integer", "minimum": 0, "maximum": 100 },
    "confidenceBreakdown": {
      "type": "object",
      "required": ["stations", "seismoscopes", "eyewitness", "penalty"],
      "properties": {
        "stations": { "type": "integer", "minimum": 0, "maximum": 50 },
        "seismoscopes": { "type": "integer", "minimum": 0, "maximum": 20 },
        "eyewitness": { "type": "integer", "minimum": 0, "maximum": 30 },
        "penalty": { "type": "integer", "minimum": 0, "maximum": 100 }
      },
      "additionalProperties": false
    },
    "status": { "enum": ["confirmed", "unverified", "rejected"] },
    "statusReason": { "type": "string", "maxLength": 200 },
    "reviewedBy": { "anyOf": [{ "$ref": "common.schema.json#/$defs/Id" }, { "type": "null" }] },
    "provisional": { "type": "boolean", "description": "True while a station within 30 km is stale or offline (RES-04)." },
    "anomalyFlags": {
      "type": "array",
      "uniqueItems": true,
      "items": { "enum": ["rate_anomaly", "tremor_like_signal", "sensor_fault", "suspicious_burst", "volcanic_sign_cluster"] }
    },
    "externalRef": {
      "type": "object",
      "required": ["provider", "id"],
      "properties": {
        "provider": { "enum": ["emsc", "usgs"] },
        "id": { "type": "string", "maxLength": 64 },
        "magnitude": { "type": ["number", "null"] }
      },
      "additionalProperties": false
    },
    "alert": {
      "type": "object",
      "description": "sent and sentAt describe the public alert. Responder messages are in respondersNotifiedAt and history.",
      "required": ["sent", "sentAt"],
      "properties": {
        "sent": { "type": "boolean" },
        "sentAt": { "anyOf": [{ "$ref": "common.schema.json#/$defs/UtcTimestamp" }, { "type": "null" }] },
        "alertId": { "anyOf": [{ "$ref": "common.schema.json#/$defs/Id" }, { "type": "null" }] },
        "level": { "type": ["integer", "null"], "minimum": 1, "maximum": 5 },
        "approvedBy": { "anyOf": [{ "$ref": "common.schema.json#/$defs/Id" }, { "type": "null" }] },
        "respondersNotifiedAt": { "anyOf": [{ "$ref": "common.schema.json#/$defs/UtcTimestamp" }, { "type": "null" }] },
        "history": {
          "type": "array",
          "items": {
            "type": "object",
            "required": ["alertId", "kind", "audience", "channels", "zoneIds", "sentAt"],
            "properties": {
              "alertId": { "$ref": "common.schema.json#/$defs/Id" },
              "kind": { "enum": ["alert", "pending_verification", "stand_down", "all_clear"] },
              "audience": { "enum": ["public", "responders"] },
              "channels": { "type": "array", "uniqueItems": true, "items": { "enum": ["flash_sms", "sms", "push", "app_notice"] } },
              "zoneIds": { "type": "array", "items": { "$ref": "common.schema.json#/$defs/Id" } },
              "sentAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp" }
            },
            "additionalProperties": false
          }
        }
      },
      "if": { "properties": { "sent": { "const": true } } },
      "then": { "properties": { "sentAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp" } } },
      "else": { "properties": { "sentAt": { "type": "null" } } },
      "additionalProperties": false
    },
    "simulated": { "type": "boolean", "default": false },
    "createdAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp" },
    "updatedAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp" }
  },
  "additionalProperties": false
}
```

### 14.6 Sensor heartbeat (supports RES-04)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "sensor-heartbeat.schema.json",
  "title": "SensorHeartbeat",
  "description": "Sent every 60 s by every sensor node.",
  "type": "object",
  "required": ["schemaVersion", "deviceId", "deviceKind", "regionId", "sentAt"],
  "properties": {
    "schemaVersion": { "$ref": "common.schema.json#/$defs/SchemaVersion" },
    "deviceId": { "$ref": "common.schema.json#/$defs/Id" },
    "deviceKind": { "enum": ["station", "seismoscope"] },
    "regionId": { "$ref": "common.schema.json#/$defs/Id" },
    "sentAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp" },
    "batteryPct": { "type": "number", "minimum": 0, "maximum": 100 },
    "powerSource": { "enum": ["mains", "solar", "battery"] },
    "bufferedCount": { "type": "integer", "minimum": 0 },
    "clockSource": { "enum": ["gnss", "ntp", "unsynced"] },
    "noiseAmplitude": { "$ref": "common.schema.json#/$defs/Amplitude", "description": "Background noise level, used for the COR-05 noise floor." },
    "location": { "$ref": "common.schema.json#/$defs/GeoPoint" },
    "firmware": { "type": "string", "maxLength": 32 },
    "receivedAt": { "$ref": "common.schema.json#/$defs/UtcTimestamp", "description": "Server." }
  },
  "additionalProperties": false
}
```

### 14.7 Example Event

A simulated Level 4 event near Molyko, located by 3 stations while the Tiko station was offline. It matches the Level 4 alert used as mock data in the mobile app.

```json
{
  "schemaVersion": "1.0",
  "eventId": "evt_20261207_171403",
  "regionId": "fako",
  "originTime": "2026-12-07T17:14:03.40Z",
  "epicenter": { "latitude": 4.142, "longitude": 9.262 },
  "depthKm": 5,
  "depthFixed": true,
  "uncertaintyRadiusKm": 2.4,
  "locationMethod": "sp_triangulation",
  "contributingStations": [
    { "stationId": "st_buea", "readingId": "rd_buea_0412", "pArrival": "2026-12-07T17:14:04.37Z", "sArrival": "2026-12-07T17:14:05.08Z", "spIntervalS": 0.71, "distanceKm": 5.8, "residualS": 0.08, "pgvCmS": 6.2, "mmiInstrumental": 5.4 },
    { "stationId": "st_bokwango", "readingId": "rd_bokw_0498", "pArrival": "2026-12-07T17:14:04.98Z", "sArrival": "2026-12-07T17:14:06.13Z", "spIntervalS": 1.15, "distanceKm": 9.5, "residualS": -0.11, "pgvCmS": 3.0, "mmiInstrumental": 4.5 },
    { "stationId": "st_limbe", "readingId": "rd_limb_0607", "pArrival": "2026-12-07T17:14:06.07Z", "sArrival": "2026-12-07T17:14:08.02Z", "spIntervalS": 1.95, "distanceKm": 16.0, "residualS": 0.05, "pgvCmS": 1.1, "mmiInstrumental": 3.8 }
  ],
  "contributingSeismoscopes": [
    { "deviceId": "ss_molyko_01", "readingId": "rd_ss_7731", "peakDisplacementMm": 4.2, "majorAxisAzimuthDeg": 45, "distanceKm": 2.2, "mmiEstimate": 5 }
  ],
  "linkedReportCount": 16,
  "reportStats": { "counted": 16, "needsReview": 1, "loggedOnly": 2, "duplicates": 2, "feltNothing": 1 },
  "intensityByZone": [
    { "zoneId": "buea", "elevationBand": "high", "reporterCount": 9, "feltRatio": 0.89, "medianMmi": 6, "predictedMmi": 5.2, "feltValidated": true },
    { "zoneId": "muea", "elevationBand": "middle", "reporterCount": 4, "feltRatio": 1.0, "medianMmi": 5, "predictedMmi": 5.0, "feltValidated": false },
    { "zoneId": "molyko", "elevationBand": "middle", "reporterCount": 3, "feltRatio": 1.0, "medianMmi": 5, "predictedMmi": 5.3, "feltValidated": false }
  ],
  "volcanicSigns": [
    { "sign": "rockfall", "zoneId": "buea", "reportCount": 2, "confirmedBy": "none" }
  ],
  "classification": "felt",
  "sourceSupport": { "instrumental": true, "ground": true },
  "activityLevel": 4,
  "confidence": 85,
  "confidenceBreakdown": { "stations": 50, "seismoscopes": 20, "eyewitness": 15, "penalty": 0 },
  "status": "confirmed",
  "statusReason": "Located by 3 stations (depth fixed at 5 km); Buea felt-validated",
  "reviewedBy": "analyst_07",
  "provisional": true,
  "anomalyFlags": [],
  "alert": {
    "sent": true,
    "sentAt": "2026-12-07T17:19:40Z",
    "alertId": "alert_l4_buea_muea",
    "level": 4,
    "approvedBy": "analyst_07",
    "respondersNotifiedAt": "2026-12-07T17:15:10Z",
    "history": [
      { "alertId": "alert_resp_0001", "kind": "pending_verification", "audience": "responders", "channels": ["sms"], "zoneIds": ["buea", "muea"], "sentAt": "2026-12-07T17:15:10Z" },
      { "alertId": "alert_l4_buea_muea", "kind": "alert", "audience": "public", "channels": ["flash_sms", "sms", "push"], "zoneIds": ["buea", "muea"], "sentAt": "2026-12-07T17:19:40Z" }
    ]
  },
  "simulated": true,
  "createdAt": "2026-12-07T17:14:09.20Z",
  "updatedAt": "2026-12-07T17:31:02.00Z"
}
```

## 15. Requirements traceability matrix *(Added v1.1)*

Status: **Covered** means v1.0 already met the requirement and v1.1 only added the ID and acceptance criteria. **Updated** means v1.0 covered part of it and v1.1 completed or changed it. **Added** means v1.0 did not cover it.

| ID | Requirement | PRD section | Status | Evaluation criterion it serves |
|---|---|---|---|---|
| ING-SEIS | Seismic station data (timestamp, P and S arrivals, amplitude, frequency, station ID and coordinates) through an API, upload or simulated stream | §6, §7.1 (FR-1 to FR-3), §14.2 | Updated | Data integration and accuracy (30%) |
| ING-SCOPE | Seismoscope records (peak displacement, direction, digitized trace, device ID and coordinates) | §6, §7.1 (FR-4), §14.3 | Updated | Data integration and accuracy (30%) |
| ING-EYE | Eyewitness reports by web, mobile, SMS and USSD (location, time, MMI, sounds, volcanic signs) | §6, §7.1 (FR-5, FR-6), §7.7, §14.4 | Updated | Data integration and accuracy (30%); Local context and resilience (25%) |
| COR-01 | Group signals from all three sources by time window and zone into one event | §7.2 (FR-7, FR-9) | Updated | Data integration and accuracy (30%) |
| COR-02 | Epicentre by triangulation of P and S arrivals, with uncertainty | §7.2 (FR-8) | Updated | Data integration and accuracy (30%) |
| COR-03 | Validate felt intensity with report density across elevations and neighbourhoods | §7.2, §7.4 | Updated | Data integration and accuracy (30%) |
| COR-04 | Align timestamps (UTC), coordinates (WGS84) and intensities (MMI) across sources | §5, §7.2, §14 | Updated | Data integration and accuracy (30%) |
| COR-05 | Distinguish background noise from felt activity | §7.2, §7.3 | Updated | Data integration and accuracy (30%) |
| EVT-01 | Correlated Event object with every field listed in the brief | §7.2, §7.3, §14.5, §14.7 | Added | Data integration and accuracy (30%) |
| FLT-01 | Prank or duplicate reports never alert without instrument backing | §5, §6, §7.3, §7.4 | Covered | Data integration and accuracy (30%) |
| FLT-02 | Instrument triggers without ground confirmation never alert automatically | §5, §6, §7.3, §7.4 | Updated | Data integration and accuracy (30%) |
| FLT-03 | Validation rules: duplicates, rate limits, geographic plausibility, reputation | §7.4 | Updated | Data integration and accuracy (30%) |
| DASH-01 | Live map centred on Mount Cameroon | §7.8 | Covered | Usability and visualization (25%) |
| DASH-02 | Stations and seismoscopes on the map with online or offline status | §7.8, §7.9 | Updated | Usability and visualization (25%) |
| DASH-03 | Estimated event zones | §7.8 | Updated | Usability and visualization (25%) |
| DASH-04 | Heatmap of eyewitness reports | §7.8 | Covered | Usability and visualization (25%) |
| DASH-05 | Confidence score for each event | §7.3, §7.8 | Covered | Usability and visualization (25%) |
| DASH-06 | Separate views for technical analysts and rapid responders | §4, §7.6, §7.8 | Added | Usability and visualization (25%) |
| RES-01 | Low-bandwidth mode | §7.7, §7.8, §7.9 | Updated | Local context and resilience (25%) |
| RES-02 | Offline queuing of reports and sensor data, synced on reconnect | §7.1 (FR-6), §7.9 | Updated | Local context and resilience (25%) |
| RES-03 | SMS reporting | §7.1 (FR-5), §7.7 | Updated | Local context and resilience (25%) |
| RES-04 | Graceful power and network drops: sensor buffering, stale and offline states on the dashboard | §7.9, §14.6 | Added | Local context and resilience (25%) |
| INN-01 | Sensor fusion into the confidence score | §7.3 | Updated | Innovation and scalability (20%) |
| INN-02 | Anomaly detection | §7.10 | Added | Innovation and scalability (20%) |
| INN-03 | Automated alert thresholds and actions, including SMS to responders | §7.5 | Updated | Innovation and scalability (20%); Local context and resilience (25%) |
| INN-04 | Scalability to more sensors, regions and volcanoes without redesign | §7.11 | Added | Innovation and scalability (20%) |
| DEMO-01 | Simulator and replay mode for an end-to-end scenario with fake and duplicate reports | §7.1 (FR-2), §7.12, §9 | Updated | All four criteria (demonstration) |
