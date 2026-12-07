// GET /get-config — browser configuration for signed-in staff: the Google Maps browser key
// (kept in Supabase secrets, not in the repo; it must also be restricted to the dashboard domain in Google Cloud).
import { serve, json, env } from '../_shared/http.ts';
import { requireUser } from '../_shared/db.ts';

serve(async (req) => {
  await requireUser(req, ['admin', 'analyst', 'responder']);
  return json({ googleMapsKey: env('GOOGLE_MAPS_BROWSER_KEY') || null, alertLanguages: env('ALERT_LANGUAGES', 'en,fr').split(',') }, 200, { 'Cache-Control': 'private, max-age=300' });
});
