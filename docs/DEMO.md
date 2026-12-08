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
| ~42 | **Exercise alert queued**, then *sent to 2 test recipients; no app or push* | "Level 3 sends an alert automatically, but this is a drill: [EXERCISE], test numbers only, never the public." |
| 25–46 | **AI summary** in the AI card above the map (**AI analysis** tab, the default); questions go to its **Ask the AI** tab | "The AI explains the event and cites its sources. It never decides the level: the fusion engine does." |
| ~46 | **Reports after fusion: 17 linked · 2 under review · 1 duplicate**, **Run finished** | "The two exaggerated reports were held for review automatically." |

## If something goes wrong

- **Wokwi offline or not answering**: just continue. After 5 s the panel shows an amber
  **"Waiting for Wokwi… start the simulator in Antigravity"**. When the wave is 5 s overdue, the backend stores a reading
  labelled **Virtual** (timeline: **Virtual fallback used**) and the run completes. Say: "The backend never waits for one
  device. The stand-in is labelled, never passed off as real."
- **Slow network**: the timeline shows server times, so the order stays right even when the screen lags 2–4 s.
  **Low-bandwidth ON** (header) switches to the same data as text, refreshed every 5 s during a run.
- **Admin won't load**: start the same run from a terminal: `bun scripts/run_simulation.ts` (prints every step).
- **Wrong scenario, or you need to stop now**: **Stop simulation** (orange SIMULATION banner on Monitor, Inbox and Sensors,
  or in the run timeline) → confirm. No more readings or reports are sent; the Wokwi command and any [EXERCISE] alert
  not sent yet are cancelled; the timeline shows **Run stopped** and the Trigger button is available again at once. What
  the run already created stays, tagged SIM, until **Reset simulation data**. CLI: `bun scripts/run_simulation.ts --stop`.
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
  to put an exercise in the public app inbox. SMS go only to the configured test numbers.
