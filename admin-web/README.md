# Fako Watch – Admin Dashboard (frontend)

Static web prototype of the admin dashboard. No install, no build step.

## Run it

- Double-click `index.html`, or
- serve the folder: `python -m http.server 8000` then open http://localhost:8000

## Pages

| File | Page |
|---|---|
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

## To fill in

- `[USSD CODE]`, `[AI PROVIDER]`, `[UNIVERSITY / INSTITUTE]` in `settings.html`
- Have the Pidgin alert text checked by a native speaker
