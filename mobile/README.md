# Fako Watch — mobile app

React Native + Expo SDK 58 + TypeScript + Expo Router. Resident-facing app for the Mount Cameroon seismic activity monitor (see `../Fako_Watch_PRD.md`).

## Run it

```bash
cd mobile
npm install
npm start            # LAN mode: scan the QR code with Expo Go (phone on the same Wi-Fi)
npm run start:tunnel # if the phone is on another network (installs @expo/ngrok on first use)
npm run android      # open on a connected Android device / emulator
```

Sign-in (hackathon demo): **any phone number with the code `12345678`**, no SMS. The Edge Function `phone-sign-in`
creates the citizen account on first use and returns a normal Supabase session. These accounts also receive exercise
alerts. Staff numbers are refused. Turn it off after the event with
`update public.app_config set value = 'off' where key = 'demo_phone_login';`. Anyone who knows the code can sign in
as any number, so it is for the demo only. Set `EXPO_PUBLIC_AUTH_BACKEND=mock` in `.env` for the offline sign-in
(any number, code `12345678`, no server features).

## Quality checks

```bash
npm run typecheck    # tsc --noEmit
npm run lint         # expo lint
npm run doctor       # expo-doctor
```

## Architecture

```
app/                        Expo Router routes (file-based)
  _layout.tsx               Providers + protected groups (onboarding / auth / tabs)
  (onboarding)/             splash → intro → monitoring → reporting-intro → updates
  (auth)/                   login (phone) → verify-otp
  (tabs)/_layout.tsx        Tabs with the custom floating pill tab bar
    (home)/                 index (Home) · profile/ · profile/edit · reports/ · reports/[id] · settings/
    report/                 index (Step 1) · details (Step 2) · submitted (Step 3)
    notifications/          index (inbox) · [id] (alert / weekly report details)
src/
  theme/                    colors, spacing, radius, typography, shadows
  types/models.ts           User, SeismicStation, StationReading, SeismoscopeRecord, EyewitnessReport,
                            SeismicEvent, Alert, AppMessage, WeeklyReport, ActivityStatus
  data/                     zones, report option labels, realistic mock data
  services/
    auth/                   AuthService interface · SupabaseAuthService (default) · MockAuthService
    reports/                ReportService interface · SupabaseReportService (default) · MockReportService
    profile/                upsert-profile: read/save the profile, avatar upload
    backend/                config.ts (project URL, publishable key) · session.ts (session, token refresh, callFunction)
    content/                ContentService (activity status, inbox, alerts, weekly reports)
    storage/                AsyncStorage + SecureStore wrappers, storage keys
  store/                    NetworkProvider · AuthProvider · ContentProvider · ReportsProvider (draft + offline queue)
  components/               ui/ · navigation/ · activity/ · notifications/ · report/ · onboarding/ · auth/ · brand/
  validation/               zod schemas (report steps, profile)
  utils/                    date, phone, id helpers
assets/images/              photography (credits in CREDITS.md)
```

## Offline-first behaviour

- The report draft is persisted to AsyncStorage on every change and survives navigation and restarts.
- Submitting while offline stores the report with `syncStatus: 'queued'` and the original `feltAt` time.
- `ReportsProvider` flushes the queue automatically when `expo-network` reports connectivity again.
- The notification inbox and the activity status are cached locally and shown when offline.
- App Settings has a "Simulate offline mode" switch to test the queue without disabling data.

## Backend (Supabase, docs/mobile-api.md)

| Feature | Endpoint | Needs sign-in |
|---|---|---|
| Sign-in, token refresh, sign-out | `/auth/v1/otp`, `/auth/v1/verify`, `/auth/v1/token`, `/auth/v1/logout` | — |
| Send a report (queued offline, idempotent on its id) | `submit-report` + signed upload URLs for media | yes (session token) |
| Report status in My Reports (also SMS/USSD reports of the same phone) | `my-reports` | yes |
| Profile: name, area, language, alert zones, photo | `upsert-profile` | yes |
| Messages inbox and read state | `notifications-list`, `notifications-mark-read` | yes (public feed when signed out) |
| Activity level on Home | `rpc/get_public_feed` | no |
| Push token | `register-device` / `unregister-device` | yes |

- Every call goes through `src/services/backend/session.ts`: it adds the access token, refreshes it a minute before it
  expires and once more after a 401, and signs the user out when the refresh token is refused.
- Sessions saved by the old mock sign-in are not valid on the server: the app asks to sign in again once.
- The time felt follows "now" until the person edits it or starts filling the form (it used to keep the time the app
  was opened, which made reports look an hour old on the dashboard).
- Set `EXPO_PUBLIC_REPORT_BACKEND=mock` or `EXPO_PUBLIC_CONTENT_BACKEND=mock` in `.env` to use the mock services.
- SMS inbox reading (Android dev build) is not part of this phase.

## Emergency alert

- `app/alert/critical.tsx`: full-screen alert with a looping siren (`assets/sounds/emergency.wav`, generated) and a STOP
  button. It opens for push data `{ type: 'alert', critical: true, demo, level, event_id, message_id }`, in the
  foreground or on tap.
- Settings → **Test alarm** plays the siren and opens the screen in DEMO mode; it works in Expo Go and sends nothing.
  **Test alert notification** schedules a local demo notification (10 s) to test the foreground and tap paths.
- **Development build required** for remote push (unavailable in Expo Go on Android since SDK 53) and for the custom
  siren on the Android channel `fako-critical`. In Expo Go that channel falls back to the default sound. Android
  channels cannot change their sound once created: reinstall the app after changing it.
- Push-token registration (`register-device`) runs after every sign-in and `unregister-device` before sign-out. It is
  skipped, with the reason in the log, in Expo Go on Android and while `app.json` has no EAS `projectId`
  (run `npx eas-cli init` once, then make a development build).

## Danger alert (Alerts page → "Send alert")

- `app/alert/danger.tsx`: red full-screen alarm (looping siren ≤ 60 s + vibration, EXERCISE banner for drills) with
  **Stop alarm**, **I'm safe** and **View details**; `app/alert/all-clear.tsx` for "all clear". Push type
  `danger_alert` on the Android channel `danger_alerts`; acknowledgements go to `alert-ack` (offline queue); a fallback
  poll (`rpc/get_active_danger_alerts`, every 20 s while the app is open) covers a late or lost push.
- Logic without React Native: `src/services/alerts/dangerAlert.ts`, checked by `bun mobile/scripts/check-danger-alert.ts`.
- Permissions, channels, iOS and Android 14 limits, builds (`eas.json` → `preview` APK) and how to test the three app
  states: **[docs/mobile-alerts.md](../docs/mobile-alerts.md)**.
