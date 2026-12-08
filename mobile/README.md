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

Sign-in uses the **mock auth provider**: enter any valid Cameroon number, then the code `123456`.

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
                            SeismicEvent, Alert, AppNotification, WeeklyReport, ActivityStatus
  data/                     zones, report option labels, realistic mock data
  services/
    auth/                   AuthService interface · MockAuthService · provider switch (mock | firebase)
    reports/                ReportService interface · SupabaseReportService (default) · MockReportService
    backend/                Supabase project URL + publishable key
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

## Backend integration points

- `src/services/auth/index.ts` — implement `FirebaseAuthService` (phone sign-in) and set `AUTH_PROVIDER = 'firebase'`.
- `src/services/reports/` — reports go to the Supabase `submit-report` Edge Function (demo mode: the signed-in
  phone number is sent in the body). Media are uploaded afterwards to the signed URLs it returns. Set
  `EXPO_PUBLIC_REPORT_BACKEND=mock` in `.env` to use `MockReportService` instead.
- `src/services/content/ContentService.ts` — fetch activity status, inbox, alerts and weekly reports from the backend.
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
- Push-token registration (`register-device`) is not implemented yet: see the TODO in
  `src/services/alerts/notifications.ts`.
