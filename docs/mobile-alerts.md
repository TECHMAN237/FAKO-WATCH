# Mobile danger alerts

How the Fako Watch app (Expo SDK 58, `mobile/`) rings a loud danger alarm when an analyst clicks **Send alert** in the
admin Alerts page, and how to test it. Languages: English and French.

## Online delivery (no SMS) — short note

- **Send alert** (Alerts page) calls `send-alert`: one `alerts` row (`severity: danger`, exercise for simulations,
  `expires_at` +2 h) and one `active_alerts` row. Alerts go **online only**; SMS for alerts is off unless
  `SMS_ALERTS_ENABLED=true` (never for exercises). Sign-in codes (OTP) are unaffected.
- Three paths, one handler, deduplicated by `alert_id` (rings once): **Supabase Realtime** on `active_alerts` while the
  app is open (`src/services/alerts/dangerRealtime.ts`), the **HTTPS check** `alerts-active` (start, resume, reconnect,
  every 30 s), and the **Expo push** (needs a build with FCM credentials; a closed app is only reached by push).
- RLS: a citizen reads the active alerts of their zones; exercises only for test accounts (demo numbers
  +237600000001…05, code 123456). Acks (`delivered` with the path, `opened`, `stopped`, `acknowledged_safe`) go to
  `alert-ack` and show on the Alerts page live.
- Functions run in the database's region (`x-region` / `forceFunctionRegion` = `eu-west-1`). Measured on
  2026-12-08 (simulated phone using the app's Realtime module): Send alert → alarm about 4 s on a cold function,
  `send-alert` 0.9 s warm; "I'm safe" visible to the admin about 1 s after the tap.
- Demo: admin → Monitor → Trigger simulation (about 100 s) → Alerts → Confirm event → Send exercise alert; the phone
  with the app open (signed in with a demo number) shows the red screen and the siren → Stop alarm → I'm safe.
- Quick demo without a simulation: Alerts → **Demo alert (always ready)** → **Send to all app users**. It reaches every
  signed-in app account (zones `all`, Realtime + HTTPS check + push), labelled [EXERCISE], no SMS; "Send all clear"
  stops it. Monitor: **Update AI analysis** re-runs the AI on the current event; **Clear data** (admin) deletes all
  simulated and test data (real data is kept) so a new collection starts clean.

## What the user sees

1. The phone rings with the siren `emergency.wav` on the Android channel `danger_alerts` (alarm audio stream), or the
   iOS time-sensitive notification with the same sound.
2. With the app open, the red full-screen **DangerAlertScreen** (`app/alert/danger.tsx`) opens at once. With the app
   in the background or closed, tapping the notification opens it.
3. The screen shows **DANGER – Level 4 Strong** (FR: **DANGER – Niveau 4 Forte**), a pulsing warning icon, the message
   and the safety tips in the user's language. Drills show a yellow **EXERCISE – TEST ALERT** banner
   (FR: **EXERCICE – ALERTE TEST**).
4. In the app, the siren loops at full player volume for at most 60 s, with vibration. Buttons:
   - **Stop alarm**: stops the sound and vibration. Ack `stopped`.
   - **I'm safe**: ack `acknowledged_safe`, then stops the alarm and closes the screen.
   - **View details**: received time, valid until, event and alert ids.

   While the alarm rings, the hardware back button does not close the screen. Once stopped, back or **Close** does.
5. **All clear** (`danger_alert_cancel`) stops the alarm and replaces the red screen with a green
   **All clear / Fin d'alerte** screen (`app/alert/all-clear.tsx`).

Everything shown comes from the payload stored on the phone, so the screen works offline once the alert has arrived.

## Push payload (Expo push service)

The notification title and body are already in the device language. For drills they start with `[EXERCISE] `.

| Field | Value |
|---|---|
| `sound` | `emergency.wav` |
| `channelId` | `danger_alerts` |
| `priority` | `high` |
| `interruptionLevel` | `time-sensitive` |

```json
{
  "type": "danger_alert",
  "alert_id": "uuid",
  "level": 4,
  "is_exercise": true,
  "title": { "en": "…", "fr": "…" },
  "body": { "en": "…", "fr": "…" },
  "safety_tips": { "en": ["…"], "fr": ["…"] },
  "expires_at": "2026-12-08T12:00:00Z",
  "event_id": "uuid or null",
  "notification_id": "optional"
}
```

All clear: `{ "type": "danger_alert_cancel", "alert_id": "uuid" }`, on the channel `fako-alerts`.

The app ignores an alert whose `expires_at` has passed. It also ignores an alert id it already handled (ids are stored
for 3 days) and an alert already cancelled. The parsing also accepts nested objects sent as JSON strings, and string
booleans and levels. Code: `src/services/alerts/dangerAlert.ts` (pure, no React Native) and `dangerAlertRuntime.ts`.

## Acknowledgements (`alert-ack`)

`POST /functions/v1/alert-ack` with `{ alertId, status, pushToken }`, where `status` is `delivered`, `opened`,
`stopped` or `acknowledged_safe`. Send the citizen's `Authorization: Bearer <access token>` when signed in. `pushToken`
is the Expo token sent to `register-device`, so the server can find the device.

| Status | Sent when |
|---|---|
| `delivered` | The app sees the alert: foreground receipt, a tap, or the fallback poll. An alert that only rang while the app was closed sends `delivered` when the user opens it. There is no background task (expo-task-manager is not installed). |
| `opened` | The red screen shows. |
| `stopped` | **Stop alarm**. |
| `acknowledged_safe` | **I'm safe**. |

The acks wait in an offline queue in AsyncStorage (`fako.danger.ackQueue`):

- each (alert, status) pair is queued once, with at most 50 items, dropped after 24 h;
- they are retried on app start, when the network comes back, and every 30 s while some are queued;
- 4xx answers other than 401, 408 and 429 are dropped (refused for good); network errors and 5xx are retried.

## Fallback while the app is open

While the app is in the foreground and signed in, it calls `POST /rest/v1/rpc/get_active_danger_alerts` with body
`{}` every 20 s, and also as soon as the app comes back to the foreground. The answer is
`{ alerts: [<push-shaped payloads>], cancelled: [alert_id, …] }`. A new, unexpired alert opens the screen; a cancelled
one stops it. This covers a push that is late, lost, or blocked by notification settings.

## Android

### Channels

| Channel | Used for | Settings |
|---|---|---|
| `danger_alerts` | Danger alerts from the Alerts page | importance MAX, sound `emergency.wav`, long vibration pattern, red light, lock-screen PUBLIC, `bypassDnd`, audio usage ALARM |
| `fako-critical` | Existing Test Emergency Alert and demo | same siren, unchanged |
| `fako-alerts` | Ordinary alerts and updates, all clear | importance HIGH |

Android channels cannot change their sound or importance once created. After changing them, uninstall and reinstall
the app.

### Permissions

`app.json` declares `POST_NOTIFICATIONS` (asked at sign-in and from **Settings → Danger alerts → Allow**), `VIBRATE`
and `USE_FULL_SCREEN_INTENT`.

- **Full-screen intent: not available.** expo-notifications 58 has no option to attach a full-screen intent to a
  notification (checked in its type definitions: no `fullScreenIntent`). The permission is declared for a future native
  config plugin, but the app does **not** launch itself over the lock screen. Instead:
  - the `danger_alerts` channel shows a heads-up notification that rings on the alarm stream;
  - tapping it opens the red screen;
  - with the app in the foreground, the screen opens at once.
- **Android 14+ full-screen permission.** Android 14 lets users refuse full-screen intents. Since the app does not use
  one, nothing changes: the heads-up notification above is the behaviour in all cases.
- **Do Not Disturb.** `bypassDnd` only takes effect if the user allows "Override Do Not Disturb" for the Danger alerts
  channel. **Settings → Danger alerts → Alarm settings** opens the system settings and says what to turn on.

### In-app alarm volume

expo-audio has no way to choose the Android audio stream. The in-app loop therefore plays on the media stream at full
player volume, while the notification sound itself uses the alarm stream (channel audio usage ALARM). If the media
volume is at zero, the phone still rings through the notification, and vibration is always on.

## iOS

- **Time-sensitive notification with the custom sound.** It breaks through Focus modes when the user allows
  time-sensitive notifications. It does **not** sound in silent mode.
- **Critical Alerts are not available.** Sound in silent mode and Do Not Disturb needs Apple's entitlement
  `com.apple.developer.usernotifications.critical-alerts`, which we do not have. The code is ready behind
  `CRITICAL_ALERTS_ENTITLEMENT = false` in `src/services/alerts/notifications.ts`, and it is not claimed to work.
- The in-app siren uses `playsInSilentMode: true`, so it plays once the screen is open.

## Builds

Expo Go cannot receive remote push on Android (since SDK 53) and does not play custom channel sounds, so use a real
build on a real Android phone.

1. Run `npx eas-cli@latest init` once. It needs your Expo account, adds `extra.eas.projectId` to `app.json`, and
   without it the app skips push registration.
2. Upload the FCM V1 credentials to EAS (`npx eas-cli credentials`), so Android pushes are delivered.
3. Build: `npx eas-cli build -p android --profile preview`. This makes an installable APK (`eas.json`), with no
   dev-client package needed.
4. Optional: the `development` profile needs `npx expo install expo-dev-client` first. It is not installed.

## Who receives what

| Alert | Who receives it |
|---|---|
| Exercise (simulation) | Only devices flagged `is_test`: accounts whose phone number is a test number, set by `register-device`. Never the public. |
| Real alert | Devices whose zones match, and only when `ALERTS_LIVE=true`. The admin must confirm the event and type `SEND`. |

## How to test (real Android phone, preview build)

Before you start:

1. Sign in on the phone with a test number.
2. In **Settings → Danger alerts**, allow notifications.
3. In **Alarm settings**, allow "Override Do Not Disturb".

Then send an exercise alert from the admin (**Trigger simulation** → wait for **Recommendation ready** → Alerts page →
confirm the event → **Send alert**) and check each state:

| App state | Expected |
|---|---|
| Foreground | The red screen opens at once and the siren loops. Stop alarm, then I'm safe: the admin sees `opened`, `stopped` and `safe`. |
| Background | Heads-up notification with the siren. Tap it and the screen opens: `delivered` and `opened`. |
| Killed (swiped away) | The notification still rings. Tap it: the app starts and opens the screen. |
| All clear | Send it while a phone is still ringing: the alarm stops and the green screen shows. |
| Expired | An alert past `expires_at` does not ring and does not open. |

Without a phone, run the pure-logic checks with `bun mobile/scripts/check-danger-alert.ts`: parsing, dedupe, expiry,
cancel, the ack queue and the EN/FR texts.
