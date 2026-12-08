# Fako Watch — Mobile API (citizen app)

For the developers who connect the Expo app (`mobile/`) to the Supabase backend. Everything the app needs is here: sign-in, the Edge Functions, the offline queue rules, push notifications, Realtime and the shared types.

- **Project URL:** `https://zxcqrrzeygbhdfaqflrj.supabase.co`
- **Functions:** `https://zxcqrrzeygbhdfaqflrj.supabase.co/functions/v1/<name>`
- **Key in the app:** the publishable key only (`sb_publishable_…`). Never ship the secret key.
- **Languages:** `en` and `fr`. **Times:** UTC ISO 8601 in and out; show them in Africa/Douala (UTC+1).
- **Shared types:** [`docs/mobile-api/contract.ts`](mobile-api/contract.ts) (zod request schemas and response types). The report body is `AppReport` in [`supabase/functions/_shared/schemas.ts`](../supabase/functions/_shared/schemas.ts).

## 1. Common rules

**Headers.** Call the functions with `supabase.functions.invoke(name, { body })` or plain `fetch`:

```
Authorization: Bearer <user access token>   (or the publishable key for public-feed)
apikey: <publishable key>
Content-Type: application/json
```

**Errors.** Every function answers errors the same way. Show `message` to the user and branch on `code`:

```json
{ "error": { "code": "rate_limited", "message": "Too many requests. Try again later." }, "details": { "resetAt": "2026-12-08T10:01:00.000Z" } }
```

| HTTP | Codes | What the app does |
|---|---|---|
| 400 | `invalid_json`, `validation_failed` (`details` = `[{ field, message }]`), `video_too_long`, `too_many_files`, `invalid_push_token` | Fix the request; do not retry as is |
| 401 | `sign_in_required`, `invalid_session` | Refresh the session once, then send the user to sign-in |
| 403 | `forbidden`, `phone_not_verified`, `no_profile` | Sign out and sign in again |
| 404 | `not_found` | — |
| 405 | `method_not_allowed` | — |
| 409 | `client_id_conflict`, `not_in_report` | See the offline queue rules (§4) |
| 413 / 415 | `file_too_large` / `unsupported_media_type` | Tell the user; keep the report |
| 429 | `rate_limited` | Wait until `details.resetAt` |
| 500 | `internal_error` | Retry with backoff |

**Rate limits** (per signed-in user, or per IP for public-feed):

| Function | Limit |
|---|---|
| submit-report (signed in) | 10 per minute. Separately, the PRD rule flags more than 5 reports in 24 h as `rate_limited` (stored, not counted). |
| create-evidence-upload-url | 30 per hour |
| upsert-profile | 20 per minute |
| register-device, unregister-device | 20 per minute (shared) |
| my-reports, notifications-list, notifications-mark-read | 120 per minute (shared) |
| delete-account | 3 per day |
| public-feed | 60 per minute per IP |

**Zones** (`zoneId`, `homeNeighbourhood`): `buea`, `molyko`, `muea`, `bokwango`, `limbe`, `tiko`, `mutengene`, `ekona`, `other`. The app's list must add **`ekona`**. Zone names and centres are public: `select id, name from zones`.

## 2. Sign-in (Supabase Auth, phone code)

```ts
await supabase.auth.signInWithOtp({ phone: '+237680123456' });           // E.164, default country +237
const { data } = await supabase.auth.verifyOtp({ phone: '+237680123456', token: '123456', type: 'sms' });
```

- Codes have 6 digits, are valid for 5 minutes, and can be re-sent once per 60 seconds.
- **Demo numbers** (no SMS, fixed code `123456`): `+237600000001` to `+237600000005`.
- The first sign-in creates the account with role **`citizen`** (`app_metadata.role`), a **profile**, and links it to the phone's **reporter**. Someone who already reported by SMS keeps the same reporter, so their trust score and SMS reports show in the app.
- Only phone sign-ups are accepted. Email sign-ups are refused unless an admin has allowed that address for a staff account.
- After sign-in, call `register-device` (§3.5). On sign-out, call `unregister-device` **before** `supabase.auth.signOut()`.
- Keep the session with `expo-secure-store` as the Supabase storage adapter.

## 3. Functions

### 3.1 `submit-report` — POST, signed in

The same endpoint serves the app, the web form and the demo. With a citizen session the phone comes from the session and `phone` in the body is ignored.

Request (PRD §14.4, camelCase):

```json
{
  "reportId": "0b6f7a1e-8c1e-4f61-9a39-5c3f0f7d2a10",
  "zoneId": "buea",
  "gps": { "latitude": 4.1537, "longitude": 9.2412, "accuracyM": 25 },
  "feltAt": "2026-12-07T18:14:00+01:00",
  "createdAt": "2026-12-07T17:16:02Z",
  "sentAt": "2026-12-07T17:45:30Z",
  "clientQueued": true,
  "shaking": "moderate",
  "sounds": ["rumble"],
  "visibleSigns": [],
  "description": "Windows rattled for a few seconds",
  "language": "en",
  "media": [
    { "mediaId": "m1", "type": "image", "fileName": "IMG_001.jpg", "contentType": "image/jpeg", "sizeBytes": 2412000 },
    { "mediaId": "m2", "type": "video", "fileName": "clip.mp4", "contentType": "video/mp4", "sizeBytes": 48000000, "durationMs": 30000 }
  ]
}
```

| Field | Rules |
|---|---|
| `reportId` | Client id of the report: 1–64 characters `[A-Za-z0-9_-]`. Use a UUID v4. It makes retries idempotent (§4). |
| `zoneId`, `gps` | At least one. GPS more than 5 km outside the chosen zone moves the report to the GPS zone (`gps_zone_mismatch`). |
| `feltAt` | When the person felt it, with its offset. Not in the future, at most 72 h old. |
| `sentAt` | Phone clock at transmission. A skew of more than 5 min corrects `feltAt` (`clock_corrected`). |
| `shaking` | `none` (I felt nothing), `light`, `moderate`, `strong`, `severe` |
| `sounds` | `rumble`, `boom` |
| `visibleSigns` | `gas_smoke`, `ash_dust`, `rockfall`, `lava` (any sign sends the report to an analyst) |
| `description` | ≤ 500 characters |
| `media` | ≤ 4 files. Photos: JPEG, PNG, WebP or HEIC, ≤ 10 MB. Videos: MP4, MOV or 3GP, ≤ 60 MB and ≤ 60 s. Send `contentType`, `sizeBytes` and `durationMs` so bad files are refused at once. |

Response `201` (first time) or `200` with `"repeated": true` (same `reportId` again):

```json
{
  "serverId": "3d0c…", "reportId": "0b6f7a1e-…", "acceptedAt": "2026-12-07T17:45:31.120Z",
  "status": "pending", "flags": ["clock_corrected"], "checks": [{ "ok": true, "text": "Reporter phone verified." }],
  "zoneId": "buea", "repeated": false,
  "uploads": [
    { "mediaId": "m1", "index": 1, "path": "<userId>/0b6f7a1e-…/1-IMG_001.jpg", "signedUrl": "https://…", "token": "…", "expiresInS": 7200, "error": null },
    { "mediaId": "m2", "index": 2, "path": null, "signedUrl": null, "token": null, "expiresInS": null,
      "error": { "code": "file_too_large", "message": "This file is too large (photos up to 10 MB, videos up to 60 MB)." } }
  ]
}
```

Upload each accepted file to its path:

```ts
await supabase.storage.from('report-evidence').uploadToSignedUrl(u.path, u.token, file, { contentType });
```

A refused file never blocks the report. `status` starts as `pending`, `review`, `duplicate` or `rejected`; the fusion engine later moves `pending` reports to `linked` or `review`.

### 3.2 `create-evidence-upload-url` — POST, signed in

A fresh signed upload URL for one file of a report. Use it to upload **before** the report is sent, or **later** (Wi-Fi, expired URL). The path is the same one `submit-report` reserves for the same `reportId`, `index` and `fileName`.

```json
{ "reportId": "0b6f7a1e-…", "index": 1, "type": "image", "contentType": "image/jpeg", "sizeBytes": 2412000, "fileName": "IMG_001.jpg" }
```

`200`:

```json
{ "bucket": "report-evidence", "path": "<userId>/0b6f7a1e-…/1-IMG_001.jpg", "signedUrl": "https://…", "token": "…", "expiresInS": 7200 }
```

Errors:

- `413 file_too_large`, `415 unsupported_media_type`, `400 video_too_long` (`details.limits` gives the limits).
- `400 too_many_files`.
- `409 client_id_conflict`: the `reportId` belongs to someone else.
- `409 not_in_report`: the report was already sent without this file, or with another position or file name.

### 3.3 `upsert-profile` — GET or POST, signed in

`GET` returns the profile. `POST` changes it (all fields optional):

```json
{ "displayName": "Ewane", "preferredLanguage": "fr", "homeNeighbourhood": "molyko", "alertZones": ["buea", "muea"],
  "avatar": { "contentType": "image/jpeg", "sizeBytes": 180000 } }
```

`removeAvatar: true` deletes the photo. Response `200`:

```json
{
  "profile": {
    "userId": "7d0c…", "phoneMasked": "+237 6•• •• 34 56", "displayName": "Ewane",
    "avatarPath": "7d0c…/avatar-1765190000000.jpg", "avatarUrl": "https://…(1 h)",
    "preferredLanguage": "fr", "homeNeighbourhood": "molyko", "alertZones": ["buea", "muea"], "role": "citizen",
    "trustedObserver": false, "trustScore": 0.55, "reportsCount": 3, "confirmedReportsCount": 1,
    "createdAt": "…", "updatedAt": "…"
  },
  "avatarUpload": { "bucket": "avatars", "path": "7d0c…/avatar-1765190000000.jpg", "signedUrl": "https://…", "token": "…", "expiresInS": 7200 }
}
```

- Avatars are JPEG, PNG or WebP, ≤ 2 MB. Upload with `supabase.storage.from('avatars').uploadToSignedUrl(path, token, file)`.
- The home neighbourhood and language also update the user's devices (alerts follow the profile). They also update the zone used for SMS reports without a zone (`FAKO 2`).
- **Trusted Observer** (`trustedObserver`) becomes true automatically at trust score ≥ 0.80 with ≥ 6 reports that helped confirm an event. An admin can grant or remove it. Show it as a badge.

### 3.4 `public-feed` — GET, public (no sign-in)

`?zone=buea&limit=10&lang=fr&messages=0`. Light by default, under 5 KB. Sent with `Cache-Control: public, max-age=30` and an `ETag`; send `If-None-Match` to get `304` without a body.

```json
{
  "level": 3, "levelLabel": "Perceptible", "confidence": 82, "zones": ["buea"],
  "safetyAdvice": "Restez calme. Si ça tremble, abritez-vous sous une table solide.",
  "lastUpdated": "2026-12-07T17:31:02.000Z", "generatedAt": "2026-12-07T17:40:00.000Z",
  "events": [{
    "id": "…", "originTime": "2026-12-07T17:14:03.400Z", "level": 3, "levelLabel": "Perceptible",
    "zoneIds": ["buea", "muea"], "zoneLabel": "Buea, Muea", "confidence": 82, "status": "confirmed", "alertSent": true,
    "simulated": false,
    "summary": "Niveau 3 sur 5 (Perceptible) près de Buea, Muea à 18:14 le 7 déc. Fiable à 82 %.",
    "safetyAdvice": "Restez calme. …"
  }],
  "messages": null
}
```

- `level` is the highest **confirmed, felt**, real event of the last 24 h, or 1 (Calm). Drills never raise it.
- `messages=1` adds the public messages of the last 14 days.
- **Drills:** events from simulations and exercises have `"simulated": true` and a summary starting with "Exercise – " / "Exercice – ". Show an "Exercise" badge, and never present them as real activity. The same `simulated` column is in `public_events` and in Realtime rows.

### 3.5 `register-device` / `unregister-device` — POST, signed in

```json
{ "pushToken": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]", "provider": "expo", "platform": "android", "language": "fr", "neighbourhood": "molyko", "appVersion": "1.0.0" }
```

- `register-device` upserts by token. A phone that changes account moves its token. Language and neighbourhood default to the profile. `200 { "device": { "id", "provider", "platform", "language", "neighbourhood", "appVersion", "active", "lastSeen", "createdAt" } }`.
- `unregister-device` takes `{ "pushToken": "…" }` and returns `200 { "ok": true, "deactivated": 1 }`. It is idempotent.
- Call `register-device` after every sign-in and whenever Expo gives a new token. Tokens rejected by Expo, or idle for 90 days, are deactivated by the server.

### 3.6 `my-reports` — GET, signed in

`?limit=20&before=<feltAt>&lang=en`. Returns the user's app reports **and** the SMS or USSD reports sent from the same phone, newest first:

```json
{
  "items": [{
    "id": "3d0c…", "clientId": "0b6f7a1e-…", "channel": "app", "feltAt": "…", "receivedAt": "…",
    "neighbourhood": "buea", "shakingLevel": "moderate", "sounds": ["rumble"], "visibleSigns": [],
    "freeText": "Windows rattled…", "evidenceCount": 1,
    "status": "linked", "statusLabel": "Helped confirm an event",
    "event": { "id": "…", "originTime": "…", "level": 3, "levelLabel": "Noticeable", "zoneLabel": "Buea, Muea", "status": "confirmed" }
  }],
  "nextBefore": null
}
```

| `status` | `statusLabel` (en) | (fr) |
|---|---|---|
| `pending` | Pending | En attente |
| `linked` | Helped confirm an event | A aidé à confirmer un événement |
| `review` | Under review | En cours de vérification |
| `duplicate` | Already reported | Déjà signalé |
| `rejected` | Not counted | Non retenu |

`event` is only filled when the linked event is public (confirmed or alerted).

### 3.7 `notifications-list` — GET, signed in · `notifications-mark-read` — POST, signed in

`?type=alert&limit=20&before=<createdAt>`. `type` is one of `activity`, `alert`, `weekly`, `all_clear` or `report_update`. The inbox merges:

- **Public messages** for the user's zones (home neighbourhood and alert zones; every message when the user has no zone), from the last 30 days.
- **Personal notifications** (`report_update`).

Text comes in the user's language.

```json
{
  "items": [{
    "id": "…", "source": "broadcast", "type": "alert", "title": "Mise à jour de l’activité", "headline": "Niveau 4 – Forte",
    "body": "ALERTE FAKO Niveau 4 sur 5 …", "level": 4, "confidence": 85, "zones": ["buea", "muea"],
    "eventId": "…", "reportId": null, "alertId": "…", "data": {}, "readAt": null, "createdAt": "…"
  }],
  "unreadCount": 3,
  "nextBefore": "…"
}
```

`notifications-mark-read` takes `{ "ids": ["…"] }` or `{ "all": true }` and returns `200 { "ok": true, "marked": 2 }`.

### 3.8 `delete-account` — POST, signed in

Request: `{ "confirm": "DELETE" }`. Response `200 { "deleted": true, "policy": "anonymize", "reportsAnonymized": 4, "filesRemoved": 2 }`. Then clear the local session and queue.

Retention policy (anonymize):

- **Kept for science:** each report's zone, time, shaking, sounds and signs.
- **Removed:**
  - free text, raw SMS text, exact GPS (replaced by the zone centre) and photos and videos;
  - the profile, avatar, devices and notifications;
  - the SMS alert subscription and the phone hash.
- **Account:** the auth account is deleted. The same number signing up later starts fresh.

## 4. Offline queue rules

1. Create the report on the phone with `reportId = crypto.randomUUID()` (from `expo-crypto`). The current `rpt_<time>_<rand>` ids are also accepted. Keep `feltAt` as the time the person felt it, with its offset, and set `clientQueued: true` when it waited in the queue.
2. Set `sentAt` to the phone clock at each attempt.
3. Send the text first (`submit-report`). Upload media afterwards: right away on Wi-Fi, otherwise later. When a URL has expired, call `create-evidence-upload-url`.
4. Retry only on network errors, `5xx` and `429`. Use exponential backoff with jitter: 2 s, 4 s, 8 s … capped at 5 min. On `429`, wait until `details.resetAt`. Also retry when connectivity returns, which `ReportsProvider` already does.
5. **Idempotency:** resending the same `reportId` never creates a second report. You get `200` with `"repeated": true` and the original `serverId` and status. Mark the item `synced` on `200` or `201`.
6. Do not retry `400`, `403` or `413`/`415`/`400` media errors. On `401`, refresh the session once and retry. On `409 client_id_conflict` (an id collision), give the report a new UUID and send it once more.
7. Report times are validated on the server: at most 5 min in the future and 72 h in the past. A report queued longer than 72 h is stored but logged only.

## 5. Push notifications

- **Provider:** Expo Push Service. Add `expo-notifications` and get the token with `getExpoPushTokenAsync({ projectId })`. On Android, create a notification channel with id **`fako-alerts`**, high importance.
- **Who gets what:**
  - Public messages go to active devices whose neighbourhood, or whose owner's alert zones, are in the message zones. A message with no zones goes to every device.
  - Personal `report_update` notifications go to every active device of that user.
- **Language:** the device language, which follows the profile.
- **Safety:** while `ALERTS_LIVE=false`, public pushes only reach the phones of `SMS_TEST_NUMBERS` and `SMS_DEMO_NUMBERS`. `report_update` pushes are always sent.
- **Critical alerts** (`data.critical: true`) arrive on the Android channel **`fako-critical`** with the sound **`emergency.wav`**, time-sensitive on iOS.
  - In the app: bundle `emergency.wav` through the `expo-notifications` plugin (`sounds`), and create the `fako-critical` channel with that sound and maximum importance.
  - Open the full-screen critical alert view when such a notification arrives or is tapped.
- **DEMO alerts** (`data.demo: true`) are tests sent from the dashboard to test phones only. Always show a **DEMO** banner, and never present them as a real emergency. They are personal inbox items of type `alert_test`.
- **SMS alerts:** `upsert-profile` with `{ "smsAlerts": true }` subscribes the phone number to SMS alerts for the home neighbourhood and alert zones (all zones when none is set). `false` stops them.

Payload received by the app:

```json
{
  "title": "Your report helped confirm an event",
  "body": "Thank you. Your report helped confirm the Level 3 tremor (Noticeable) felt near Buea at 18:14 on 7 Dec.",
  "data": { "type": "report_update", "event_id": "…", "report_id": "…", "notification_id": "…" }
}
```

| `data.type` | Other fields | Deep link in the app |
|---|---|---|
| `alert` | `message_id`, `event_id`, `alert_id`, `level`, `critical`, `demo` | `notifications/[message_id]` (alert detail); the critical screen when `critical` |
| `alert` (DEMO test) | `notification_id`, `alert_id`, `level`, `critical: true`, `demo: true` | critical screen with the DEMO banner |
| `activity`, `all_clear` | `message_id`, `event_id?`, `level` | `notifications/[message_id]` |
| `weekly` | `message_id`, `level` | `notifications/[message_id]` (weekly report) |
| `report_update` | `report_id`, `event_id`, `notification_id` | `(home)/reports/[report_id]` |

After opening, call `notifications-mark-read` with the inbox `id`: `message_id` for public messages, `notification_id` for personal ones.

**Weekly report:** every Monday at 08:00 Africa/Douala, in English and French. It gives the number of confirmed tremors, how many were felt, the highest level, the zones and what to do. It is pushed to every device and stays in the inbox.

## 6. Realtime

The app may subscribe to **one** table: `public_event_cards`. It holds the same public data as the `public_events` view: confirmed or alerted events, rounded coordinates, no personal data. Anonymous and signed-in users can read it.

```ts
supabase.channel('public-events')
  .on('postgres_changes', { event: '*', schema: 'public', table: 'public_event_cards' }, (p) => refreshFeed(p.new))
  .subscribe();
```

Realtime rows use `event_id`, `summary_en`/`summary_fr` and `advice_en`/`advice_fr`. The view `public_events` renames them to `id`, `public_summary`/`public_summary_fr` and `safety_advice`/`safety_advice_fr` (`PublicEventRow` in the contract). A deleted row means the event was rejected; remove it from the list. On a slow connection, poll `public-feed` every 60 s instead.

## 7. Types

- **Request schemas and response types:** [`docs/mobile-api/contract.ts`](mobile-api/contract.ts), generated by `node supabase/scripts/export-mobile-contract.mjs` from `supabase/functions/_shared/mobile/contract.ts`. It imports `zod` (the app already uses zod 4).
- **Report body:** `AppReport` in `supabase/functions/_shared/schemas.ts`.
- **Database types**, after the mobile migrations are deployed:
  `npx supabase gen types typescript --project-id zxcqrrzeygbhdfaqflrj --schema public > mobile/src/types/database.ts`

## 8. What the current app must change

- `services/auth`: replace `MockAuthService` with Supabase phone sign-in (§2). Drop `devHint` outside the demo numbers.
- `services/reports`:
  - `submit()` → `submit-report` (§3.1);
  - `listMine()` → `my-reports` (§3.6);
  - `ReportMedia` needs `contentType` and `sizeBytes`.
- `services/content`:
  - `getActivityStatus` → `public-feed`;
  - `listNotifications` → `notifications-list`;
  - `getAlert` and `getWeeklyReport` → items of `notifications-list`, or `public_events`.
- `types/models.ts`:
  - `Language` is `'en' | 'fr'` (remove `pidgin`);
  - `ZoneId` adds `ekona`;
  - `NotificationKind` adds `alert` and `report_update`;
  - `UserRole` adds `citizen`;
  - `ReportOutcome` comes from `status` (above).
- `utils/phone.ts`: `maskPhone` currently returns the full number. Use `profile.phoneMasked` from the server instead.

## 9. Operating notes (backend)

- **Deploy:**
  - Migrations `20261208005016_mobile_identity` to `20261208005054_emergency_alerts` (applied on 8 Dec 2026 with `supabase/scripts/apply-migrations.mjs`). The emergency workflow is described in [`emergency-alerts.md`](emergency-alerts.md).
  - The 12 functions listed in `supabase/config.jsonc`, plus `submit-report` and `send-alert` again (both changed).
  - Then run `node supabase/scripts/configure-mobile-auth.mjs --env-file .env.local` (a dry run; add `--apply`), which enables phone sign-in, the demo numbers and the two Auth hooks.
- **Function secrets:** `PUSH_PROVIDER` (`mock`|`expo`), `EXPO_ACCESS_TOKEN` (optional), `SEND_SMS_HOOK_SECRETS`. See `supabase/functions/.env.example`.
- **REPORTER_VERIFICATION:** set it to `otp` once the app signs in. While it is `mock`, anyone can send a report "as" any phone number through the web/demo path, and those reports join that number's reporter.
- **Cron jobs:**

  | Job | When (UTC) |
  |---|---|
  | `weekly-report` | Monday 07:00 |
  | `devices-cleanup` | 03:15 daily |
  | `push-dispatch` | every minute, a safety net; pushes are also sent right away through pg_net |
  | `mobile-maintenance` | 03:30 daily (evidence retention 365 days, orphan uploads 7 days, oversize photos) |

- **Settings** (in `app_config`, editable without a redeploy): `mobile_trusted_observer`, `mobile_evidence_limits`, `mobile_avatar_limits`, `mobile_retention`, `staff_signup_emails`.
- **Tests:**
  - `supabase/tests/db` (PGlite: schema, RLS and triggers, no Docker);
  - `supabase/functions/tests/mobile.test.ts` (Deno unit tests);
  - `supabase/tests/e2e` (against the deployed project).
