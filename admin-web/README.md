# Fako Watch – Admin Dashboard (frontend)

Static web prototype of the admin dashboard. No install, no build step. Every page requires sign-in (Supabase Auth, email).

## Run it

Serve the folder: `python -m http.server 8000`, then open http://localhost:8000. You are sent to the sign-in page first. Opening the files directly (`file://`) is not supported, because sign-in needs a real web address.

## Pages

| File | Page |
|---|---|
| `login.html` | Sign in or Sign up (email and password), reset a forgotten password, set a password from an invitation |
| `index.html` | Live monitor: data inbox, map, AI analysis + "Ask the AI" chat, timeline |
| `inbox.html` | Full data inbox (stations, seismoscopes, reports) with report detail |
| `events.html` | Correlated events: station arrivals, seismoscopes, answers by neighbourhood |
| `sensors.html` | Sensor network health and coverage gap |
| `alerts.html` | Alert thresholds, EN / FR composer, history |
| `settings.html` | Integrations, low-bandwidth options, team |

## How it is built

- Each page holds its HTML template and its logic (`class Component`, `renderVals()` returns the data shown).
- `assets/fako-runtime.js` is a tiny dependency-free runtime: `{{holes}}`, `<sc-for>`, `<sc-if>`, events and shared components (`Sidebar`, `ReportDetail`).
- Data comes from Supabase only: database RPCs and Edge Functions through `assets/fako-api.js`, live updates through Realtime (or a 60 s poll in low-bandwidth mode). No page holds sample arrays any more.
- `assets/fako-live.js`: provenance badges and SIM tags, fresh-row highlights, and `<fako-map>` (see "The map" below).
- "Ask the AI" calls the `ask-ai` Edge Function; answers cite event codes and can be rated.
- The Inter font loads from Google Fonts when online; offline, the system font is used.

## The map (`<fako-map>`, Monitor and Sensors)

1. **OpenStreetMap** appears first, drawn by Leaflet: plain images and SVG, no WebGL, no key. If `tile.openstreetmap.org` keeps failing, CARTO's copy of OpenStreetMap takes over.
2. **Google Maps** replaces it once Google accepts the browser key. Google is checked on a hidden map, so a refused key never shows Google's grey "Oops! Something went wrong" box, and the 2 MB deck.gl bundle (heatmap over Google) is only downloaded when Google works. A refusal is remembered for 10 minutes in the tab; a new tab checks again.
3. **Schematic SVG** while loading, in low-bandwidth mode, or when no map library or tile server can be reached.

The badge in the top-left corner says which map is shown and why (e.g. `OpenStreetMap · Google Maps refused the key`). Settings → Integrations shows "Refused by Google" when this browser saw a refusal.

Size: 600:440 by default. A page can set the CSS variable `--fako-map-h`; the Monitor sets `clamp(300px, 100vh − 380px, 620px)` so more than half of the map shows without scrolling (54 % on a 1366×768 laptop, 86 % on 1600×1000), under the AI card (AI analysis / Ask the AI) at the top of the right column.

The page builds one map and keeps it across re-renders. (The runtime used to replace the `<fako-map>` element whenever a banner appeared above it. Each replacement built a new map, until Chrome dropped the oldest WebGL contexts and the map went blank.)

Map libraries load from cdnjs, then jsDelivr, then unpkg, with the same SRI hash.

### Turning on Google Maps

Google currently refuses the key with `ApiNotActivatedMapError`: the Maps JavaScript API is not enabled in the key's Google Cloud project. In [Google Cloud Console](https://console.cloud.google.com/), in the project that owns the key:

1. **Billing → Link a billing account.** Google requires one for Maps, even within the monthly free usage.
2. **APIs & Services → Library → Maps JavaScript API → Enable.**
3. **APIs & Services → Credentials → the key:**
   - **Application restrictions → Websites**: `https://fako-watch-admin-web.vercel.app/*`, `http://localhost:8000/*`, and for Vercel previews `https://*-<your-vercel-team>.vercel.app/*`
   - **API restrictions → Restrict key → Maps JavaScript API**
4. The key stays in the Supabase secret `GOOGLE_MAPS_BROWSER_KEY`. Nothing to change in this folder.
5. Open the dashboard in a **new tab**. The badge should read `Google Maps · deck.gl`.

Other errors in the browser console: `RefererNotAllowedMapError` means step 3 is missing the address you are on. `BillingNotEnabledMapError` means step 1 is missing. `InvalidKeyMapError` means the secret holds a wrong key.

## Sign-in (Supabase Auth)

- `assets/auth-config.js` holds the Supabase project URL and the **publishable** key. Both are public by design: everything in this folder is sent to the browser.
- **Never put the secret key (`sb_secret_…`) in this folder or anywhere in the repo.** It bypasses all access rules. Server code only.
- `assets/auth.js` loads before each page. Each page mounts only after `FakoAuth.requireSession()` finds a session with a dashboard role (`admin`, `analyst` or `responder` in `app_metadata.role`); without a session it redirects to `login.html?next=<page>`. A signed-in account without such a role (a new **Sign up**, an app account) sees "Your account is waiting for access" with **Check again** and **Sign out**, and the page does not mount. The sidebar shows the signed-in user's initials and a **Sign out** button.
- **Sign up** creates the account with Supabase `signUp` and sends no role: the role lives in `app_metadata`, which a browser cannot set. An admin gives access in Settings → Team and roles (`set_user_role`).
- supabase-js is loaded from jsDelivr, pinned to one version with a Subresource Integrity hash. If you change the version, update the `integrity` value in all 7 pages.

### One-time setup in the Supabase dashboard

1. **Sign-up stays on** (Authentication → Sign In / Providers → **Allow new users to sign up**): the Sign up tab and the mobile app's phone sign-in need it. A new account gets no data until an admin sets its role; with sign-up off, the Sign up tab shows "Sign-up is closed on this server".
2. **Allowed addresses.** Authentication → URL Configuration (confirmation and password-reset links come back to `login.html`):
   - **Site URL:** the production address, `https://fako-watch-admin-web.vercel.app`
   - **Redirect URLs:** `https://fako-watch-admin-web.vercel.app/**`, `http://localhost:8000/**`, and for Vercel previews `https://*-<your-vercel-team>.vercel.app/**`
3. **Add team members.** Authentication → Users:
   - **Add user → Create new user:** set an email and password and tick **Auto Confirm User**. They can sign in right away, with no email needed.
   - **Invite user:** they get an email, land on the sign-in page and choose their password.
4. **Email delivery.** Supabase's built-in email sender is for testing: it sends only a few emails per hour and only to members of your Supabase organization. Before real use, set up your own SMTP under Authentication → Emails → SMTP Settings. Password resets, invitations and Sign up confirmation emails depend on it. Sign-in itself is by password only and needs no email.

### What sign-in does and does not protect

Sign-in hides the dashboard from people without an account or without a dashboard role. The HTML files themselves are still public static files; they contain no data. The data is protected by Row Level Security and role checks in the RPCs and Edge Functions (staff roles `admin` / `analyst`), which is what actually protects it.

## Live simulation (Monitor page)

**Trigger simulation** (admin and analyst, Monitor header) opens `assets/sim-panel.js`. Next to it, the chip **Wokwi FKO-SC01 · Online / Offline** follows the device's heartbeats. **Start simulation** calls the `simulation-start` Edge Function, which drives the real backend for about a minute:
- station readings (default: a synthetic Level 3 event on the east flank, 5 FKO stations; or a real archived XB event re-timed to now, which honestly ends without an alert because those micro-earthquakes were not felt);
- a `shake` command to the Wokwi seismoscope FKO-SC01 (`firmware/seismoscope`), with a clearly labelled **virtual** fallback;
- eyewitness reports with planted fakes;
- fusion and the AI analyses; in the default AI-recommended mode a recommended **[EXERCISE]** danger alert that a person sends from the Alerts page (test phones and test numbers only).

The panel shows a live run timeline (Run started → Station picks → Command sent → Wokwi acknowledged → Seismoscope reading → Reports → Fusion → Event confirmed · NN% → AI summary → Exercise alert queued) from `simulation_runs.steps`, followed with Realtime. Each step carries the server time; the event's confidence and the exercise alert are logged by database triggers as they happen. If Wokwi has not picked up its command after 5 s, an amber "Waiting for Wokwi…" message appears, then "Virtual fallback used". An orange SIMULATION banner shows on Monitor, Inbox and Sensors while a run is active, the Trigger button becomes a red **Stop** button, and every simulated row carries a provenance badge and a SIM tag. **Stop** / **Stop simulation** (admin and analyst; Monitor header, SIMULATION banner and run timeline) calls `simulation-stop`: the run goes to `stopping` and ends before its next step, pending Wokwi commands expire, any automatic [EXERCISE] alert not sent yet is cancelled, one final fusion and one final AI analysis run, and the timeline shows **Stop requested → Final analysis → Run stopped · Stopped by … at …**; what the run already created stays until a reset.

**AI analyses and recommended alerts.** The AI card header on the Monitor shows **Analyses N** (rows of `ai_analyses`, one per fusion change, at most one every 5 s per event), a sparkline of the engine confidence across them, and a **Recommendation: not yet / ready** badge; the checklist under the gauge reads `recommendation_criteria`. When the criteria hold, the **Alerts** page shows a **Recommended alerts** card (`get_recommendations`, Realtime on `alert_recommendations`, `ai_analyses`, `alert_deliveries`): Analyst column (with **Confirm event**), AI column (verdict, trend, agreement, summary, flags), sources with a map thumbnail, live criteria, an editable EN/FR draft, zones and channels (Danger alert, Push, SMS). **Send** stays off until an analyst confirms the event; an exercise asks for a confirmation, a real alert also needs `ALERTS_LIVE=true` and typing SEND. **Dismiss** needs a reason. After sending, the decided list and History show the phone funnel (sent · delivered · opened · alarm stopped · safe) and **Send all clear** (`alert-cancel`). The rules panel has the **Mode** switch (AI-recommended by default, or Automatic by rules) and the thresholds (analyses, engine confidence, agreement). The mobile side is described in [docs/mobile-alerts.md](../docs/mobile-alerts.md). **Reset simulation data** (admin) calls `simulation-reset`, which deletes only rows tagged with a run id or with a simulated-only provenance. In low-bandwidth mode the Monitor re-reads the data every 5 s during a run (text only). The same runs can be started from the CLI with `bun scripts/run_simulation.ts`. Presenter script: [docs/DEMO.md](../docs/DEMO.md).

## To fill in

- `[USSD CODE]`, `[AI PROVIDER]`, `[UNIVERSITY / INSTITUTE]` in `settings.html`
