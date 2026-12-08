// GET /get-config — browser configuration for signed-in staff. Returns the Google Maps browser key (kept in
// Supabase secrets, restricted to the dashboard domain in Google Cloud) and non-secret runtime settings.
// Never returns API keys, tokens or phone numbers.
import { serve, json, env } from '../_shared/http.ts';
import { requireUser } from '../_shared/db.ts';

serve(async (req) => {
  await requireUser(req, ['admin', 'analyst', 'responder']);
  return json({
    googleMapsKey: env('GOOGLE_MAPS_BROWSER_KEY') || null,
    alertLanguages: env('ALERT_LANGUAGES', 'en,fr').split(','),
    smsProvider: env('SMS_PROVIDER', 'mock'),
    alertsLive: env('ALERTS_LIVE', 'false') === 'true',
    // Outgoing alerts by SMS (the Alerts page enables its SMS box only when true). Alerts go online otherwise.
    smsAlertsEnabled: env('SMS_ALERTS_ENABLED', 'false') === 'true',
    pushProvider: env('PUSH_PROVIDER', 'mock') === 'expo' ? 'expo' : 'mock',
    testNumbersConfigured: env('SMS_TEST_NUMBERS').split(',').filter((s) => s.trim()).length,
    smsKeyword: env('SMS_KEYWORD', 'FAKO'),
    aiModel: env('GEMINI_MODEL', 'gemini-flash-lite-latest'),
    aiConfigured: !!env('GEMINI_API_KEY'),
    reporterVerification: env('REPORTER_VERIFICATION', 'mock'),
    ussd: 'simulated',
  }, 200, { 'Cache-Control': 'private, max-age=300' });
});
