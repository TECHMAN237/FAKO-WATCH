# Fako Watch – Admin Dashboard (frontend)

Static web prototype of the admin dashboard. No install, no build step. Every page requires sign-in (Supabase Auth, email).

## Run it

Serve the folder: `python -m http.server 8000`, then open http://localhost:8000. You are sent to the sign-in page first. Opening the files directly (`file://`) is not supported, because sign-in needs a real web address.

## Pages

| File | Page |
|---|---|
| `login.html` | Sign in with email and password, reset a forgotten password, set a password from an invitation |
| `index.html` | Live monitor: data inbox, map, AI analysis + "Ask the AI" chat, timeline |
| `inbox.html` | Full data inbox (stations, seismoscopes, reports) with report detail |
| `events.html` | Correlated events: station arrivals, seismoscopes, answers by neighbourhood |
| `sensors.html` | Sensor network health and coverage gap |
| `alerts.html` | Alert thresholds, EN / FR / Pidgin composer, history |
| `settings.html` | Integrations, low-bandwidth options, team |

## How it is built

- Each page holds its HTML template and its logic (`class Component`, `renderVals()` returns the data shown).
- `assets/fako-runtime.js` is a tiny dependency-free runtime: `{{holes}}`, `<sc-for>`, `<sc-if>`, events and shared components (`Sidebar`, `ReportDetail`).
- Data comes from Supabase only: database RPCs and Edge Functions through `assets/fako-api.js`, live updates through Realtime (or a 60 s poll in low-bandwidth mode). No page holds sample arrays any more.
- `assets/fako-live.js`: provenance badges and SIM tags, fresh-row highlights, and `<fako-map>` (Google Maps + deck.gl `HeatmapLayer` when a key is configured in Supabase secrets and Google accepts it; OpenStreetMap tiles + the same deck.gl layers when there is no key or Google refuses it, e.g. `ApiNotActivatedMapError`; a schematic SVG only in low-bandwidth mode).
- "Ask the AI" calls the `ask-ai` Edge Function; answers cite event codes and can be rated.
- The Inter font loads from Google Fonts when online; offline, the system font is used.

## Sign-in (Supabase Auth)

- `assets/auth-config.js` holds the Supabase project URL and the **publishable** key. Both are public by design: everything in this folder is sent to the browser.
- **Never put the secret key (`sb_secret_…`) in this folder or anywhere in the repo.** It bypasses all access rules. Server code only.
- `assets/auth.js` loads before each page. Each page mounts only after `FakoAuth.requireSession()` finds a session; otherwise it redirects to `login.html?next=<page>`. The sidebar shows the signed-in user's initials and a **Sign out** button.
- supabase-js is loaded from jsDelivr, pinned to one version with a Subresource Integrity hash. If you change the version, update the `integrity` value in all 7 pages.

### One-time setup in the Supabase dashboard

1. **Close public sign-up.** Authentication → Sign In / Providers → turn off **Allow new users to sign up**. Leave the Email provider on. Without this, anyone could create an account with the publishable key and get in.
2. **Allowed addresses.** Authentication → URL Configuration:
   - **Site URL:** the production address, e.g. `https://fako-watch-admin.vercel.app`
   - **Redirect URLs:** `https://fako-watch-admin.vercel.app/**`, `http://localhost:8000/**`, and for Vercel previews `https://*-<your-vercel-team>.vercel.app/**`
3. **Add team members.** Authentication → Users:
   - **Add user → Create new user:** set an email and password and tick **Auto Confirm User**. They can sign in right away, with no email needed.
   - **Invite user:** they get an email, land on the sign-in page and choose their password.
4. **Email delivery.** Supabase's built-in email sender is for testing: it sends only a few emails per hour and only to members of your Supabase organization. Before real use, set up your own SMTP under Authentication → Emails → SMTP Settings. Password resets and invitations depend on it. Sign-in itself is by password only and needs no email.

### What sign-in does and does not protect

Sign-in hides the dashboard from people without an account. The HTML files themselves are still public static files; they contain no data. The data is protected by Row Level Security and role checks in the RPCs and Edge Functions (staff roles `admin` / `analyst`), which is what actually protects it.

## Live simulation (Monitor page)

**Trigger simulation** (admin and analyst, Monitor header) opens `assets/sim-panel.js`. Next to it, the chip **Wokwi FKO-SC01 · Online / Offline** follows the device's heartbeats. **Start simulation** calls the `simulation-start` Edge Function, which drives the real backend for about a minute:
- station readings (default: a synthetic Level 3 event on the east flank, 5 FKO stations; or a real archived XB event re-timed to now, which honestly ends without an alert because those micro-earthquakes were not felt);
- a `shake` command to the Wokwi seismoscope FKO-SC01 (`firmware/seismoscope`), with a clearly labelled **virtual** fallback;
- eyewitness reports with planted fakes;
- fusion, the AI summary and an **[EXERCISE]** alert to test numbers only.

The panel shows a live run timeline (Run started → Station picks → Command sent → Wokwi acknowledged → Seismoscope reading → Reports → Fusion → Event confirmed · NN% → AI summary → Exercise alert queued) from `simulation_runs.steps`, followed with Realtime. Each step carries the server time; the event's confidence and the exercise alert are logged by database triggers as they happen. If Wokwi has not picked up its command after 5 s, an amber "Waiting for Wokwi…" message appears, then "Virtual fallback used". An orange SIMULATION banner shows on Monitor, Inbox and Sensors while a run is active, the Trigger button is disabled, and every simulated row carries a provenance badge and a SIM tag. **Reset simulation data** (admin) calls `simulation-reset`, which deletes only rows tagged with a run id or with a simulated-only provenance. In low-bandwidth mode the Monitor re-reads the data every 5 s during a run (text only). The same runs can be started from the CLI with `bun scripts/run_simulation.ts`. Presenter script: [docs/DEMO.md](../docs/DEMO.md).

## To fill in

- `[USSD CODE]`, `[AI PROVIDER]`, `[UNIVERSITY / INSTITUTE]` in `settings.html`
- Have the Pidgin alert text checked by a native speaker
