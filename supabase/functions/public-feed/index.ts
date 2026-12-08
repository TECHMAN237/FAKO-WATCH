// GET /public-feed?zone=&limit=&lang=en|fr&messages=0|1 — PUBLIC (no sign-in). Low-data status for the app:
// current Activity Level (highest confirmed felt event of the last 24 h, else 1 "Calm"), the last public events
// and the last update time. Cacheable for 30 s; supports If-None-Match (304) to save data (RES-01).
import { serve, json, HttpError } from '../_shared/http.ts';
import { rpc } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { PublicFeedQuery } from '../_shared/mobile/contract.ts';
import { clientKey } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';

const CACHE = 'public, max-age=30, s-maxage=30, stale-while-revalidate=60';

async function etagOf(body: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return `W/"${[...new Uint8Array(buf)].slice(0, 10).map((b) => b.toString(16).padStart(2, '0')).join('')}"`;
}

serve(async (req) => {
  if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
  await rateLimit('publicFeed', await clientKey(req));
  const parsed = PublicFeedQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  const q = parsed.data;

  const feed = await rpc<Record<string, unknown>>('mobile_public_feed',
    { p_zone: q.zone ?? null, p_limit: q.limit, p_lang: q.lang, p_with_messages: q.messages === '1' });
  // generatedAt changes every call: keep it out of the ETag so unchanged data gives 304.
  const { generatedAt: _g, ...stable } = feed;
  const etag = await etagOf(JSON.stringify(stable));
  if (req.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': CACHE, 'Access-Control-Allow-Origin': '*' } });
  }
  return json(feed, 200, { ETag: etag, 'Cache-Control': CACHE, Vary: 'Accept-Encoding' });
});
