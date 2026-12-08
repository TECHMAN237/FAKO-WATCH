# Live demo: "Trigger simulation" (presenter script)

One click drives the real backend (Supabase) and the Wokwi ESP32 seismoscope for about 50 seconds.
Nothing on screen is animated in the browser: every row, tick and number comes from the database.

## Window layout

| Left half | Right half |
|---|---|
| Google Antigravity running Wokwi on `firmware/seismoscope`, **serial monitor open** and readable | Fako Watch admin, **Monitor** page (local `http://localhost:8000` or the Vercel URL), signed in as admin or analyst |

## Start order (10 minutes before)

1. **Supabase**: nothing to start (hosted). Open the admin and sign in. The sidebar dot says **Live**.
2. **Wokwi**: in Antigravity open the firmware folder. The repo path has two spaces, so use the junction
   described in `firmware/seismoscope/README.md`. Then Wokwi → **Select Config File** → `wokwi.toml` → **Start Simulation**.
   Wait for these lines:
   `[NET] WiFi... OK (..., Wokwi public gateway ...)`, `[NET] DNS ...`, `[NET] TCP ...:443 OK`,
   `[SYNC] NTP time acquired`, `[HTTP] 200 GET device-commands`, `[HTTP] 200 POST sensor-heartbeat`.
3. **Admin**: the header chip turns **Wokwi FKO-SC01 · Online** within 15 s of the first heartbeat.
   If old drill data is on screen, reset first (see the end of this page).

## What to click

**Trigger simulation** (orange, Monitor header) → keep the defaults: *Synthetic event*, *East flank*, *Level 3*,
Wokwi on, 20 reports with 15 % fakes, virtual fallback on → **Start simulation**. Keep the panel open: it is the run timeline.

## What happens, and what to say (times from the rehearsal, seconds after the click)

| t | On screen | Say |
|---|---|---|
| 0 | Orange banner **SIMULATION · RUN #… · exercise mode, no public alerts**; timeline **Run started** | "This is a drill through the real backend. Everything it creates is tagged with a run id, and alerts are exercises." |
| 0.3 | **Command sent to FKO-SC01** | "The backend computes when the S wave reaches our seismoscope and how hard it shakes, and queues a command." |
| ~2 | Wokwi: `[CMD] shake received (fire in 9.6s)`, `[SYNC] fire_at …` → timeline **Wokwi acknowledged** | "The device polls every 2 seconds and syncs its clock with the server." |
| 12–16 | **Station picks (5/5)**; the inbox rows slide in with **SIM / Synthetic**; station markers pulse on the map | "Five stations pick the P and S waves." |
| ~12 | Wokwi: `[CMD] shake executed`, **orange LED**, `[EVENT] … mm … g … SE`, `[HTTP] 201` / `[HTTP] 200` | "The ESP32 feels the wave, estimates displacement and direction, and reports it." |
| ~15 | **Seismoscope reading received** tagged **Wokwi** | |
| 14–24 | Event appears (**40 %**, unverified), the zone tightens, then **Event confirmed · 70 %** | "Two stations make a candidate; five locate it; the seismoscope confirms it." |
| 26–41 | **Reports (x/20)**, heatmap grows; a duplicate shows **Duplicate** | "Citizens report by app and SMS. Some are planted fakes." |
| ~41 | **Event confirmed · 100 %**, Level 3; in the AI analysis block above the map, the gauge and the three source bars fill (**See all** unfolds flags, JSON and Confirm / Mark as noise) | "Instruments plus validated felt reports: full confidence." |
| 14–50 | AI card header: **Analyses N** grows (one analysis per fusion change, at most one every 5 s), the sparkline follows the engine confidence, the checklist under the gauge ticks **✓ 4/4 analyses · ✓ ≥ 90 % · ✓ agreement ≥ 80 %** | "The AI re-reads the event every time the numbers change. We only recommend an alert when several analyses in a row agree." |
| ~42 | Timeline **No automatic alert: AI-recommended mode** | "The rules no longer send by themselves. A person decides." |
| ~45 | Badge **Recommendation ready** (green, links to the Alerts page); timeline **Recommendation ready** | "Four analyses agree, the engine is at 90 % or more: the system recommends an alert. It is not a forecast." |
| 25–46 | **AI summary** in the AI card above the map (**AI analysis** tab, the default); questions go to its **Ask the AI** tab | "The AI explains the event and cites its sources. It never decides the level: the fusion engine does." |
| ~46 | **Reports after fusion: 17 linked · 2 under review · 1 duplicate**, **Run finished** | "The two exaggerated reports were held for review automatically." |

## Recommended danger alert (after the run, or after **Stop**)

1. **Stop** (red, Monitor header, replaces Trigger while a run is active) → confirm. The timeline shows **Stop requested**,
   then **Final analysis** (one last fusion and one last AI analysis), then **Run stopped · Stopped by you at HH:MM:SS**.
   Say: "Nothing reaches the database after the stop, except the final analysis."
2. Click the green **Recommendation ready** badge (or Alerts in the sidebar). The **Recommended alerts** card shows the level,
   the zones, **EXERCISE**, the Analyst column, the AI column (verdict, trend, agreement, summary), the sources with a small
   map, the live criteria and the EN/FR draft.
3. **Send exercise alert** is off until an analyst confirms the event: click **Confirm event** in the Analyst column.
4. Edit the draft if needed (EN/FR tabs, zones, channels **Danger alert** / **Push** / **SMS**) → **Send exercise alert** →
   the dialog lists recipients (test phones and test numbers only), channels and zones → OK.
5. The test phone rings (siren, red full-screen **[EXERCISE]** alert, even on silent). Tap **Stop alarm**, then **I'm safe**.
   The card moves to **Decided recommendations** and the History row shows *Phones: sent · delivered · opened · alarm stopped · safe* live.
6. **Send all clear** → the phone shows **All clear / Fin d'alerte** and any alarm still ringing stops.

A real (non-simulation) alert follows the same card, plus two locks: `ALERTS_LIVE=true` on the server, and typing **SEND**.
The rules panel has the **Mode** switch: *AI-recommended (human approval)* is the default; *Automatic by rules* sends without
a person when the criteria and the alert rules match (simulations: [EXERCISE] to test devices only). Every send, dismissal,
all clear and mode change is written to `audit_log` with the person and the time.

## If something goes wrong

- **Wokwi offline or not answering**: just continue. After 5 s the panel shows an amber
  **"Waiting for Wokwi… start the simulator in Antigravity"**. When the wave is 5 s overdue, the backend stores a reading
  labelled **Virtual** (timeline: **Virtual fallback used**) and the run completes. Say: "The backend never waits for one
  device. The stand-in is labelled, never passed off as real."
- **Slow network**: the timeline shows server times, so the order stays right even when the screen lags 2–4 s.
  **Low-bandwidth ON** (header) switches to the same data as text, refreshed every 5 s during a run.
- **Admin won't load**: start the same run from a terminal: `bun scripts/run_simulation.ts` (prints every step).
- **Wrong scenario, or you need to stop now**: **Stop** (red, Monitor header), **Stop simulation** (orange SIMULATION
  banner on Monitor, Inbox and Sensors) or the run timeline → confirm. No more readings or reports are sent; the Wokwi
  command and any automatic [EXERCISE] alert not sent yet are cancelled; one final fusion and one final AI analysis run;
  the timeline shows **Run stopped · Stopped by … at …** and the Trigger button comes back. What the run already created
  stays, tagged SIM, until **Reset simulation data**. CLI: `bun scripts/run_simulation.ts --stop`.
- **A run seems stuck**: stop it as above. Otherwise the Trigger button stays disabled while a run is active, and a run
  with no progress for 3 minutes is marked failed when the next one starts.
- **Map badge says "OpenStreetMap · Google Maps refused the key"**: that's fine, the OpenStreetMap map shows the
  same layers. To get Google Maps back, enable the Maps JavaScript API for that key in Google Cloud.

## Reset between rehearsals

Admin only, and not while a run is in progress (stop it first): **Trigger simulation** → **Reset simulation data** → confirm.
CLI: `bun scripts/run_simulation.ts --reset`. Only rows with a run id (or a simulated-only provenance) are deleted.
Real data is never touched.

## Questions the jury may ask

- *"Is the station data real?"* The default drill uses a synthetic, physics-based event (Vp 6.0 / Vs 3.5 km/s) on the
  5-station FKO network. **Replay real XB event** replays archived picks from the 2005–07 XB network, stored in Supabase
  (`seismic_replay_events`, loaded with `bun scripts/seed_replay_events.ts`) and re-timed only: 3 stations, real amplitudes.
  Those were micro-earthquakes nobody felt, so that run honestly ends with *no alert*.
- *"Could a drill reach residents?"* No. The database itself marks every alert on a run's event as an exercise and refuses
  to put an exercise in the public app inbox. SMS go only to the configured test numbers, and the danger push only to
  phones registered with a test number (`devices.is_test`).
- *"Does the AI decide to alert?"* No. The fusion engine computes the level and the confidence; the recommendation criteria
  (number of analyses, engine confidence, agreement, level, engine status) are plain SQL (`recommendation_criteria`). The AI
  explains the numbers and drafts the EN/FR text; a person confirms the event and sends.
