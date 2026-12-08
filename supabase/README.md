# Fako Watch backend (Supabase)

Postgres (schema, RLS, RPCs, triggers, pg_cron, pg_net), Edge Functions (Deno/TypeScript), a
deterministic fusion engine in pure TypeScript and an AI analyst that explains its results. Project: `zxcqrrzeygbhdfaqflrj`.

## Layout

| Path | Contents |
|---|---|
| `migrations/` | Schema, reference data, RLS + database API, triggers + cron, phone identity, grants |
| `functions/_shared/` | Fusion engine (`fusion.ts`, `locate.ts`, `intensity.ts`), report validation (`reports.ts`), SMS parser, USSD menu, alert rules and templates, SMS adapter, ingestion pipeline |
| `functions/_shared/ai/` | AI analyst: system prompt, task instructions, zod + Gemini schemas, context builder, Gemini client, post-checks, template fallbacks |
| `functions/<name>/index.ts` | One Edge Function each (list below) |
| `functions/tests/core.test.ts`, `ai.test.ts` | Unit tests (Bun) |
| `../scripts/*.ts` | Device provisioning, simulators, end-to-end demo, RLS checks |

## Edge Functions

All are deployed with `verify_jwt = false` and check their caller themselves: a per-device key (SHA-256 stored), the webhook secret (`?key=`), the internal secret kept in Vault (pg_net and pg_cron calls), or a staff session (`auth.getUser` + `app_metadata.role`). Errors: `{ "error": { "code", "message" }, "details"? }`.

| Function | Caller | Does |
|---|---|---|
| `ingest-station` | stations, replay | PRD §14.2 readings, single or ≤ 500, idempotent on `readingId`, UTC + original offset |
| `ingest-seismoscope` | ESP32 / observers | batches (offline queue replay), idempotent on (sensor, time) |
| `sensor-heartbeat` | all devices | battery, signal, power, clock, noise → status online |
| `submit-report` | app, web | the app's 5 questions; idempotent on `reportId`; signed evidence upload URLs |
| `sms-webhook` | SMS provider / simulator | `FAKO <0-4\|word> <ZONE> [RUMBLE\|BOOM] [GAS\|ASH\|ROCK\|LAVA] [T1814]`, EN/FR, reply by SMS |
| `ussd-webhook` | USSD aggregator / simulator | zone → level → sound → signs → send; abandoned sessions store nothing |
| `fusion-run` | triggers, pg_cron, analysts | correlation of a time window; lock; then alerts and AI for changed events |
| `evaluate-alerts` | fusion, analysts | applies the active alert rule; in `ai_recommended` mode (default) only analyst/responder notices go out, alerts wait for a recommendation |
| `send-alert` | alerts trigger; admin/analyst with `recommendationId` | SMS by zone and language + app inbox; delivery logged. With `recommendationId`: sends a recommended **danger alert** (needs an analyst-confirmed event; a real alert also needs `ALERTS_LIVE=true` and `confirm: "SEND"`), push fan-out via `danger_alert_fanout`, `alert_deliveries` rows, expires after 2 h |
| `explain-event` | fusion, analysts | EXPLAIN_EVENT: verdict, summary, evidence with refs, flags, actions, public summary → `events.ai_analysis`; each run also stores a row in `ai_analyses` (at most one every 5 s per event) and re-evaluates the recommendation; `diagnose` lists usable models |
| `evaluate-recommendation` | internal, staff | runs `recommendation_criteria` (≥ `min_analyses` analyses, engine confidence ≥ `recommend_min_confidence`, agreement ≥ `min_agreement`, level ≥ `min_level`, engine status confirmed) and creates or refreshes the event's pending `alert_recommendations` row with an EN/FR draft; automatic mode sends it |
| `alert-ack` | the mobile app | `{alertId, status: delivered\|opened\|stopped\|acknowledged_safe, pushToken?}` → `alert_deliveries` (statuses only move forward) |
| `alert-cancel` | admin, analyst | "Send all clear": cancels an active danger alert and pushes `danger_alert_cancel` to every phone that got it |
| `ask-ai` | analysts | ASK_AI: answer from the event (or 24 h overview) context, sources, confidence note, follow-ups; stored in `ai_messages` |
| `extract-report-tags` | report trigger, analysts | EXTRACT_REPORT_TAGS on report free text → `reports.ai_tags`; injection → `suspicious_content`; volcanic sign → urgent notification |
| `draft-public-alert` | analysts | DRAFT_PUBLIC_ALERT: EN/FR title, body, SMS (≤ 160, ASCII) and tips for the alert composer; `[EXERCISE]` on simulations; a human still approves |
| `weekly-summary` | pg_cron (Monday 07:01 UTC), analysts | WEEKLY_SUMMARY of confirmed real events into the weekly app message |
| `get-config` | staff browsers | Maps browser key + non-secret runtime settings |
| `simulation-start` / `simulation-stop` / `simulation-reset` | admin, analyst (reset: admin) | drill through the real backend (`SIMULATION_ENABLED=true`); stop sets the run to `stopping` (the loop checks it before every step), expires pending Wokwi commands, cancels unsent automatic [EXERCISE] alerts, runs one final fusion and one final AI analysis, then `stopped` with `stopped_by` / `stopped_at`; reset deletes simulated rows only (see `admin-web/README.md`, `docs/DEMO.md`) |

## Fusion engine (deterministic, never the LLM)

All numbers are settings (`regions.fusion`, `alert_rules`). Defaults follow PRD v1.1.

- **Candidates:** ≥ 2 instrument detections (stations, or a station + a seismoscope) within 60 s. A single-station trigger is noise. ≥ 5 different reporters in one zone within 10 min make a crowd-only candidate.
- **Location:** grid search over 4.0–4.4°N, 9.0–9.45°E (0.005° step after a 0.025° pass), depth 0–20 km. It minimises the RMS of the P and S residuals (Vp 6.0 km/s, Vs 3.47 km/s). Depth is fixed at 5 km with exactly 3 stations. Radius = 90th percentile of 50 re-locations with ±0.2 s pick noise, at least 1 km. With fewer than 3 stations, or RMS > 2 s: centroid fallback, radius ≥ 10 km.
- **Linking:** seismoscopes within 30 km when |t − (origin + R/Vs)| ≤ uncertainty + 120 s. Reports within 40 km and felt between −2 and +10 min. Each source goes to the event with the smallest time difference.
- **Windows:** each pass reads a time window (insert ± 15 min, report review ± 30 min, cron: last 2 h). An event that started before the window, and every source already linked to it, are **frozen** for that pass (`get_fusion_input` → `frozen`): the window holds only part of its data, so it is not regrouped, re-scored, reset to pending or marked noise. Before this rule (migration `20261208160000`), the cron pass built new crowd-only events from an event's reports 2 h 10–2 h 15 after it, about 56 per simulation run.
- **Expected intensity:** `MMI(R) = MMI_ref − log2(R / R_ref) + site_correction`. The reference is the nearest station's instrumental MMI (Worden et al. 2012 from PGV/PGA), else the nearest seismoscope. R is the hypocentral distance including elevation. A report at least 2 MMI above the expected value → `implausible_intensity`, weight × 0.3, status `review`.
- **Felt validation:** ≥ 5 different reporters in a zone after removing duplicates and implausible reports, and a weighted felt share ≥ 60%. Uses the weighted median MMI.
- **Confidence:** `min(100, S + K + min(30, E) − P)`.
  - S = 40 with ≥ 2 stations; K = 30 with ≥ 1 seismoscope; E = 15 for a trusted observer + 15 per felt-validated zone (at most 30); P = 10 when half the reports are implausible.
  - No instrument → capped at 40.
  - A stale/offline station within 30 km → `provisional`, capped at 85.
  - Duplicates are never linked.
- **Level:**
  - 5 = instrumental or predicted MMI ≥ VIII;
  - 4 = ≥ 3 felt-validated zones or a zone median ≥ VI;
  - 3 = zone median IV–V;
  - otherwise 2. Levels 3–5 require both instrumental and ground support.
- **Status:** `confirmed` = instrumental support with triangulation from ≥ 3 stations, or instrumental + ground. Otherwise `unverified`. `rejected`/`noise` by an analyst, or a crowd-only cluster > 30 min old with most reports flagged.
- **Alerts:** never for reports alone or instruments alone.
  - Level 3 with instrumental + ground support → automatic.
  - Level 4–5 ≥ 70% → analyst approval, plus a responder "pending" SMS.
  - Below 70% → Level 3 actions, plus an analyst page.
  - These automatic sends apply only in `alert_rules.mode = 'automatic'`. In the default `ai_recommended` mode the rules
    send nothing by themselves: an **alert recommendation** appears on the Alerts page once the deterministic criteria
    hold (4 analyses, engine confidence ≥ 90 %, ≥ 80 % of the last 4 analyses with the same verdict and level, level ≥
    `min_level`, engine status confirmed), and a person sends it after an analyst confirms the event. Every send,
    dismissal, all clear and mode change goes to `audit_log`.

## AI analyst (explains, never decides)

The fusion engine sets level, confidence, location and status; the AI only explains them. Every call goes through `runTask()` in `_shared/ai/index.ts`:

1. **Context:** `context-loader.ts` reads the database and `context-builder.ts` builds the JSON the model sees (event, score breakdown, stations, seismoscopes, report summary and up to 30 reports, sensors, swarm rate, similar events, alert rule). Report text is wrapped in `<<<UNTRUSTED_TEXT>>>…<<<END>>>`, phone numbers are masked and reports are cited as `R-XXXXXX`.
2. **Prompt:** the system prompt (`system-prompt.ts`) plus the task instructions and few-shot examples (`tasks.ts`); the user turn is `<task name language audience />`, `<context>…</context>` and, for ASK_AI, `<question>`.
3. **Gemini:** `gemini.ts`, model `GEMINI_MODEL` (default `gemini-flash-lite-latest`), temperature 0.2, JSON with a `responseSchema`, 5 s per attempt (10 s for EXPLAIN_EVENT, 8 s for drafts and questions), 1 retry. The retry goes to the next model in `GEMINI_FALLBACK_MODELS` (default `gemini-3.5-flash,gemini-3.5-flash-lite`) when the first one answers 429/503, times out or returns 404. To see which models answer right now: `POST explain-event {"diagnose": true, "probe": ["model-a", "model-b"]}` as an analyst.
4. **Checks** (`validate.ts`): the zod schema, then the answer is rejected when it writes a number, level or ID that is not in the context, a phone number, or a prediction / "safe" claim. Some fields are corrected instead (verdict from status and confidence, `[EXERCISE]` prefix, list lengths).
5. **Fallback:** a rejected or failed answer is replaced by a template built from the same context (`fallbacks.ts`). The stored output says which one was used (`source`: the model name or `template:<reason>`) and why (`rejected`).

The free Gemini tier sometimes answers 429 or 503: the dashboard then shows the template, marked as such.

## Commands

```bash
# Unit tests (fusion, location, confidence, dedup, trust, SMS parser, USSD, alert rules, AI checks and fallbacks)
(cd supabase/functions/tests && npm install)   # zod for the AI tests, once
bun test supabase/functions/tests/core.test.ts supabase/functions/tests/ai.test.ts

# Migrations
# Normal network: CLI (access token in SUPABASE_ACCESS_TOKEN or `npx supabase login`)
npx supabase@3.5.0 db push --remote=zxcqrrzeygbhdfaqflrj --dry-run
npx supabase@3.5.0 db push --remote=zxcqrrzeygbhdfaqflrj --yes
# If port 5432 is blocked (it was during development): POST each file to the Management API
#   https://api.supabase.com/v1/projects/<ref>/database/migrations  {query, name}
#   then rename the file to the version the API recorded (GET .../database/migrations).

# Edge Functions (no Docker needed)
npx supabase@3.5.0 functions deploy <name ...> --use-api --remote=zxcqrrzeygbhdfaqflrj --yes

# Non-secret function settings (secrets such as GEMINI_API_KEY are set in the dashboard)
npx supabase@3.5.0 secrets set SMS_PROVIDER=mock ALERTS_LIVE=false --remote=zxcqrrzeygbhdfaqflrj --yes

# Demo data (needs .env.local: FAKO_ADMIN_EMAIL, FAKO_ADMIN_PASSWORD, SMS_WEBHOOK_SECRET, SMS_TEST_NUMBERS)
bun scripts/provision_devices.ts          # device keys → scripts/.device_keys.json (git-ignored), hashes in DB
bun scripts/demo.ts --check               # full scenario + end-to-end checks
bun scripts/simulate_heartbeats.ts --loop # keep the synthetic network online during a live demo
bun scripts/check_rls.ts                  # RLS and privacy checks
python scripts/replay_seismic.py --endpoint https://zxcqrrzeygbhdfaqflrj.supabase.co/functions/v1/ingest-station \
  --keys-file scripts/.device_keys.json --batch --speed 60 --shift-to-now   # real XB archive (provenance replay)
```

## Mocks and how to switch them to real services

| Area | Now | To go live |
|---|---|---|
| SMS out | `SMS_PROVIDER=mock`; only `SMS_TEST_NUMBERS` while `ALERTS_LIVE=false` | Set `SMS_PROVIDER` = `android_gateway` \| `africastalking` \| `twilio` and that provider's secrets (names in `.env.example`). `ALERTS_LIVE=true` only after review. |
| SMS in | `sms-webhook?key=<SMS_WEBHOOK_SECRET>` (simulator) | Point the provider's inbound webhook at that URL |
| USSD | Simulated (same format as aggregators) | Register `ussd-webhook?key=…` as the callback of a USSD service code |
| Push | Alerts go to the app inbox (`app_messages`) | The mobile backend adds device registration and Expo push |
| Reporter identity | `REPORTER_VERIFICATION=mock` (app sends its phone) | Phone sign-in with SMS code (mobile backend), then `REPORTER_VERIFICATION=otp` |
| AI | Gemini `gemini-flash-lite-latest` (`gemini-2.5-flash` is no longer available to new keys) | — (templates are used when Gemini fails or an answer fails the checks) |
| Maps | `GOOGLE_MAPS_BROWSER_KEY` secret, served by `get-config`. Google currently refuses the key (`ApiNotActivatedMapError`), so the dashboard shows OpenStreetMap | In the key's Google Cloud project: link a billing account, enable **Maps JavaScript API**, and restrict the key to the dashboard's addresses (steps in `admin-web/README.md`) |

## Data rules

- UTC in the database; Africa/Douala (UTC+1) on screen.
- `provenance` on every record: `simulator`, `replay` (real archived XB data), `device`. Synthetic data is never labelled real.
- Phone numbers: reporters keep an HMAC hash (pepper in Vault) and a masked form. SMS subscribers are encrypted with pgcrypto (key in Vault) and server-only. The dashboard only sees masked numbers.
- RLS on every table; this project needs explicit grants for new tables (migration `grants`).
