/**
 * Supabase project used by the app. The publishable key is public by design (it only allows what
 * row-level security and the Edge Functions allow). Override both with EXPO_PUBLIC_ variables
 * in `.env` to point the app at another project.
 */
export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://zxcqrrzeygbhdfaqflrj.supabase.co';

export const SUPABASE_PUBLISHABLE_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_I8ATTe7QCoQm-c7t4Uv3MA_s82pKDUI';

export const FUNCTIONS_URL = `${SUPABASE_URL}/functions/v1`;
export const REST_URL = `${SUPABASE_URL}/rest/v1`;

/** Abort a request that hangs (bad mobile network) so the offline queue can take over. */
export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 20_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
