# Fako Watch

Multi-source seismic and volcanic monitoring for Mount Cameroon (Fako), built for the Reactor Hackathon.

Fako Watch combines three data sources (seismic stations, seismoscopes and eyewitness reports), correlates them into events with an Activity Level (1–5) and a Confidence score, and tells residents what is happening in simple English and French, by app and SMS. It rates current activity only and never predicts eruptions.

## Repository

| Path | Contents |
|---|---|
| [`Fako_Watch_PRD.md`](Fako_Watch_PRD.md) | Product requirements (v1.1): requirement IDs, acceptance criteria, data contract and traceability matrix |
| [`mobile/`](mobile/) | Resident mobile app: React Native, Expo SDK 58, TypeScript, Expo Router |
| [`admin-web/`](admin-web/) | Admin dashboard (web): static HTML/CSS/JS, deployed on Vercel |
| [`supabase/`](supabase/) | Backend: Postgres schema with RLS, database API, 13 Edge Functions, fusion engine, unit tests |
| [`scripts/`](scripts/) | Seismic data pipeline (Python), device provisioning, simulators, end-to-end demo, RLS checks (Bun) |

## Backend (Supabase)

Everything about the backend is in [`supabase/README.md`](supabase/README.md): functions, fusion rules and formulas, commands, and how to switch each mock to a real service. Quick start, with Bun installed and `.env.local` filled from [`.env.example`](.env.example):

```bash
bun test supabase/functions/tests      # unit tests
bun scripts/provision_devices.ts       # device keys (once)
bun scripts/demo.ts --check            # full simulated scenario + end-to-end checks
bun scripts/check_rls.ts               # RLS and privacy checks
```

## Run the mobile app

```bash
cd mobile
npm install
npm start
```

Scan the QR code with Expo Go on a phone connected to the same Wi-Fi. Sign in with any valid Cameroon number and the development code `123456`. More details are in [`mobile/README.md`](mobile/README.md).

## Admin dashboard (web)

The analyst and admin dashboard lives in [`admin-web/`](admin-web/). It is a static site (plain HTML, CSS and JavaScript) with no dependencies and no build step. It has six pages: live monitor, data inbox, events, sensors, alerts and settings, fed by the Supabase database API with live updates (Realtime, or a 60-second summary poll in low-bandwidth mode).

Every page requires sign-in by email through Supabase Auth (`admin-web/login.html`). Accounts are created by an admin in Supabase, and public sign-up must be turned off there. The one-time Supabase setup is in [`admin-web/README.md`](admin-web/README.md#sign-in-supabase-auth).

Run it locally:

```bash
cd admin-web
python -m http.server 8000
# or: npx serve .
```

Then open http://localhost:8000.

It deploys on Vercel as its own project, separate from the mobile app: import this repository, set **Root Directory** to `admin-web`, choose the **Other** framework preset and leave the build command empty. [`admin-web/vercel.json`](admin-web/vercel.json) turns on clean URLs (`/inbox` instead of `/inbox.html`). Page structure and how to connect the backend are described in [`admin-web/README.md`](admin-web/README.md).

## Photo credits

Photographs come from Wikimedia Commons. Licences and sources are listed in [`mobile/assets/images/CREDITS.md`](mobile/assets/images/CREDITS.md).
