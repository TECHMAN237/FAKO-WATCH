# Fako Watch — Emergency alerts and SMS

How critical alerts are proposed, approved and delivered, how SMS works with Africa's Talking, and how to run the DEMO test. For the backend team and whoever runs the demo.

## 1. Pipeline

The pieces are separate, and each has its own authentication:

| Step | Where | Who can call it |
|---|---|---|
| SMS in (gateway → backend) | `sms-webhook` | Africa's Talking (or another gateway) with `?key=SMS_WEBHOOK_SECRET` |
| Report ingestion and validation | `_shared/ingest.ts` (shared by app, web, SMS, USSD) | the functions above |
| Risk engine | `fusion-run` → `evaluate-alerts` (PRD rules) | pg_cron / pg_net (internal secret), staff |
| Approval | `approve_alert` / `cancel_alert` (database) | signed-in staff; **critical alerts: admin only** |
| Distribution | `send-alert` (SMS) → `app_messages` → `push-dispatch` (push) | the alerts trigger (internal) |
| Delivery tracking | `sms-delivery-report` (SMS), Expo receipts (push) | Africa's Talking with `?key=…`; pg_cron |
| DEMO test | `test-emergency-alert` | signed-in admin or analyst |

The mobile app never calculates or publishes an official alert; it only shows what the backend sends.

## 2. Incoming SMS (reports)

- **Format:** `FAKO <0-4> <AREA> [RUMBLE|BOOM] [GAS|ASH|ROCK]`, for example `FAKO 3 BUEA BOOM`. French words work too.
- **What is kept:** the sender's number becomes the reporter identity. It is stored as a hash plus a masked number, never in clear, as the PRD privacy rule requires. The message body is kept in `raw_text`, and the received time in `received_at`. The area word gives the location; without one, the area registered in the sender's profile is used.
- **Where it goes:** the report has `channel = 'sms'` and goes through the same validation, duplicate and trust rules as app reports. It appears in **Inbox / Reports moderation** and counts in the event confidence like any other report.
- **Reply:** every SMS gets a short confirmation or a format help reply.

## 3. Critical alerts

- **Critical** means a public alert at **Level ≥ 5** with **confidence ≥ 90 %**. The PRD scale stops at 5, so the brief's "5–6" maps to 5.
- The thresholds are rules in the database (`alert_rules.critical_level`, `critical_confidence`). Change them on the Alerts page (admin).
- A critical alert is **never sent automatically**. A database trigger forces it to `pending_approval`, whatever created it: the rules, a manual composer, or a queued row.
- Analysts can see a critical alert, but the approve button says **Administrator only**, and the database refuses an analyst's approval.
- **Audit trail:** every proposal, approval, rejection and test is written to `alert_decisions` (who, role, when, level, zones). The History table shows the last decision ("Approved by … · 10:42").
- After approval, `send-alert` sends:
  - **SMS** to the subscribers of the zones, in their language;
  - **push** with the **emergency sound**: `emergency.wav` on the Android channel `fako-critical`, time-sensitive on iOS;
  - a message in the app inbox.

  Each message gives the level, zones, time, confidence and what to do.
- **Delivery tracking:** each SMS keeps its provider message id. Africa's Talking delivery reports update the SMS log ("delivery: Success / Failed"), and the History shows "n SMS confirmed". For push, Expo receipts mark failed tokens.

## 4. DEMO test (dashboard → Alerts → "Test Emergency Alert")

- **What it sends:** a DEMO Level 5 critical alert with a simulated approval. It is recorded as `test_sent` with your name.
- **SMS** go only to the **test numbers**: `SMS_TEST_NUMBERS` + `SMS_DEMO_NUMBERS`. The text starts with "DEMO - TEST, NOT A REAL ALERT".
- **Push** goes only to the **phones of accounts signed in with a test number**, with the emergency sound. It lands in their inbox as a personal DEMO item.
- **What it never does:** write to the public feed (`app_messages`), reach subscribers, or get queued. The database refuses to queue or approve a DEMO alert.
- **Mobile "Test Alarm"** is local to the phone: it plays the sound, shows the critical screen and has a Stop button, with no server call.

## 5. Africa's Talking sandbox setup

1. **Function secrets:**
   - `SMS_PROVIDER=africastalking`
   - `AT_USERNAME=sandbox`
   - `AT_API_KEY` (the sandbox app's key)
   - `SMS_DEMO_NUMBERS=+237600000001,…,+237600000005`

   Keep `ALERTS_LIVE=false` for the demo.
2. **Callbacks**, in the Africa's Talking sandbox app under SMS (`<ref>` = project ref, `<secret>` = `SMS_WEBHOOK_SECRET`):
   - Incoming messages: `https://<ref>.supabase.co/functions/v1/sms-webhook?key=<secret>`
   - Delivery reports: `https://<ref>.supabase.co/functions/v1/sms-delivery-report?key=<secret>`
3. **Simulator:** open the [Africa's Talking simulator](https://simulator.africastalking.com) and launch a phone with a test number, for example `+237600000001`. SMS sent to that number appear there, and SMS typed there reach `sms-webhook`.

**The sandbox never delivers to real phones.** For real SMS, use a live Africa's Talking app with its username, key and sender ID, and only then set `ALERTS_LIVE=true`.

## 6. Demo script (5 minutes)

1. **Phone:** sign in with `+237600000001`, code `123456`. In the profile, set the area to Buea and turn on SMS alerts.
2. **Simulator:** launch `+237600000002` and send `FAKO 3 BUEA BOOM`. The report appears in the dashboard Inbox, and the simulator receives the confirmation SMS.
3. **Event:** run the simulator scenario (`bun scripts/demo.ts`), or confirm a Level 5 event at ≥ 90 % in Events. A **CRITICAL** alert appears in Alerts → Waiting for approval.
4. **Approval:** sign in as an analyst. "Administrator only" is shown and the database refuses the analyst. Sign in as an admin and click **Approve critical alert**. The SMS reaches the simulator, and the phone gets the push with the emergency sound.
5. **Audit:** History shows "Approved by …". The SMS log shows "delivery: Success" once the delivery report arrives.
6. **Test:** click **Test Emergency Alert**. Only the test numbers and test phones receive it, marked DEMO.
