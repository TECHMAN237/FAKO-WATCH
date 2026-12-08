import { FUNCTIONS_REGION, FUNCTIONS_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, fetchWithTimeout } from './config';

/**
 * Supabase Auth session shared by every backend call (docs/mobile-api.md §1–§2).
 *
 * Plain fetch, no supabase-js: the access token is sent as `Authorization: Bearer`, refreshed
 * one minute before it expires, and refreshed once more when a function answers 401.
 * AuthProvider persists every change (SecureStore) through `onBackendSessionChange`.
 */
export interface BackendSession {
  accessToken: string;
  refreshToken: string;
  /** Expiry of the access token, in seconds since 1970. */
  expiresAt: number;
  userId: string;
  /** E.164 with the leading +. */
  phone: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  /** No answer at all (offline, timeout, DNS). */
  get isNetwork(): boolean {
    return this.status === 0;
  }
}

type Listener = (session: BackendSession | null) => void;

let current: BackendSession | null = null;
const listeners = new Set<Listener>();
let refreshing: Promise<BackendSession | null> | null = null;

export function getBackendSession(): BackendSession | null {
  return current;
}

export function setBackendSession(session: BackendSession | null): void {
  current = session;
  listeners.forEach((listener) => listener(session));
}

export function onBackendSessionChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function withPlus(phone: string): string {
  const digits = phone.replace(/[^\d]/g, '');
  return digits ? `+${digits}` : phone;
}

/** Session from a GoTrue answer (`/auth/v1/verify` or `/auth/v1/token`). */
export function sessionFromAuthResponse(body: unknown, fallbackPhone?: string): BackendSession {
  const b = (body ?? {}) as {
    access_token?: string;
    refresh_token?: string;
    expires_at?: number;
    expires_in?: number;
    user?: { id?: string; phone?: string };
  };
  if (!b.access_token || !b.refresh_token || !b.user?.id) {
    throw new ApiError('The sign-in service sent an unexpected answer.', 200, 'bad_auth_response');
  }
  const now = Math.floor(Date.now() / 1000);
  return {
    accessToken: b.access_token,
    refreshToken: b.refresh_token,
    expiresAt: typeof b.expires_at === 'number' ? b.expires_at : now + (b.expires_in ?? 3600),
    userId: b.user.id,
    phone: withPlus(b.user.phone || fallbackPhone || ''),
  };
}

/** POST to Supabase Auth (GoTrue) with the publishable key. */
export async function authRequest(path: string, body: unknown, accessToken?: string, timeoutMs = 20_000): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      `${SUPABASE_URL}/auth/v1${path}`,
      {
        method: 'POST',
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify(body ?? {}),
      },
      timeoutMs,
    );
  } catch {
    throw new ApiError('Could not reach the Fako Watch server.', 0, 'network');
  }
  const payload: unknown = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const p = (payload ?? {}) as { msg?: string; message?: string; error_description?: string; error_code?: string; code?: string | number; error?: string };
    const message = p.msg || p.message || p.error_description || `The sign-in service answered with status ${response.status}.`;
    throw new ApiError(message, response.status, String(p.error_code || p.error || p.code || `http_${response.status}`));
  }
  return payload;
}

/**
 * Exchanges the refresh token for a new session. Returns null (and clears the session) when the
 * refresh token is no longer valid; throws ApiError on network problems so the session is kept.
 */
export async function refreshBackendSession(): Promise<BackendSession | null> {
  const session = current;
  if (!session?.refreshToken) return null;
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const body = await authRequest('/token?grant_type=refresh_token', { refresh_token: session.refreshToken });
        const next = sessionFromAuthResponse(body, session.phone);
        setBackendSession(next);
        return next;
      } catch (error) {
        if (error instanceof ApiError && !error.isNetwork && error.status >= 400 && error.status < 500) {
          setBackendSession(null);
          return null;
        }
        throw error;
      }
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

/** A usable access token, refreshed when it expires within a minute. Null when signed out. */
export async function getAccessToken(): Promise<string | null> {
  if (!current) return null;
  if (current.expiresAt - 60 <= Math.floor(Date.now() / 1000)) {
    const next = await refreshBackendSession();
    return next?.accessToken ?? null;
  }
  return current.accessToken;
}

interface CallOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  timeoutMs?: number;
  /** Throw `sign_in_required` instead of calling without a session. */
  requireAuth?: boolean;
}

/** Calls an Edge Function with the session token. Errors follow docs/mobile-api.md §1. */
export async function callFunction<T>(name: string, options: CallOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const params = Object.entries(options.query ?? {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  const url = `${FUNCTIONS_URL}/${name}${params ? `?${params}` : ''}`;

  const send = async (token: string | null): Promise<Response> => {
    try {
      return await fetchWithTimeout(
        url,
        {
          method,
          headers: {
            apikey: SUPABASE_PUBLISHABLE_KEY,
            'Content-Type': 'application/json',
            // Run the function next to the database (danger alerts: faster HTTPS check and acks).
            'x-region': FUNCTIONS_REGION,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: method === 'POST' ? JSON.stringify(options.body ?? {}) : undefined,
        },
        options.timeoutMs ?? 20_000,
      );
    } catch {
      throw new ApiError('Could not reach the Fako Watch server.', 0, 'network');
    }
  };

  const token = await getAccessToken();
  if (options.requireAuth && !token) {
    throw new ApiError('Sign in to use this feature.', 401, 'sign_in_required');
  }
  let response = await send(token);
  if (response.status === 401 && token) {
    const next = await refreshBackendSession();
    if (next) response = await send(next.accessToken);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const p = (payload ?? {}) as { error?: { code?: string; message?: string }; details?: unknown };
    throw new ApiError(
      p.error?.message ?? `The server answered with status ${response.status}.`,
      response.status,
      p.error?.code ?? `http_${response.status}`,
      p.details,
    );
  }
  return payload as T;
}
