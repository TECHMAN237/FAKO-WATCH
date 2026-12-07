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
- All data is **sample data** written in each page's `renderVals()`. To connect the backend, replace those arrays with `fetch()` calls to your API (e.g. `/api/events`, `/api/reports`) and call `this.setState(...)` with the result.
- The map is a drawn placeholder. Replace it with Google Maps JavaScript API + deck.gl `HeatmapLayer` (Google's own heatmap layer is no longer available).
- The "Ask the AI" answers are canned for the demo; connect them to your AI agent endpoint.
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

Sign-in hides the dashboard from people without an account. The HTML files themselves are still public static files, and today they contain sample data only. When real data comes from Supabase, protect the tables with Row Level Security (for example: only `authenticated` users can read). That is what actually protects the data.

## To fill in

- `[USSD CODE]`, `[AI PROVIDER]`, `[UNIVERSITY / INSTITUTE]` in `settings.html`
- Have the Pidgin alert text checked by a native speaker
