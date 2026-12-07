// HTTP helpers for Edge Functions (Deno).

export const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-fako-internal, x-device-key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

/** Thrown by handlers. `message` is the machine code; `human` is shown to people. */
export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown, public human?: string) { super(message); }
}

const HUMAN: Record<string, string> = {
  invalid_json: 'The request body is not valid JSON.',
  validation_failed: 'Some fields are missing or invalid.',
  sign_in_required: 'Sign in first.',
  invalid_session: 'Your session has expired. Sign in again.',
  forbidden: 'Your account cannot do this.',
  device_key_required: 'This device must send its key.',
  invalid_device_key: 'The device key is not valid for this device.',
  unknown_device: 'This device is not registered.',
  wrong_device_type: 'This endpoint does not accept this type of device.',
  unauthorized: 'Not allowed.',
  not_found: 'Not found.',
  phone_required: 'A phone number is required.',
  invalid_phone: 'The phone number is not valid.',
  batch_too_large: 'Send at most 500 readings per request.',
  internal_error: 'Something went wrong on the server.',
};

/** Error body used by every function: { error: { code, message }, details? }. */
export function errorBody(code: string, human?: string, details?: unknown) {
  return { error: { code, message: human ?? HUMAN[code] ?? code }, ...(details !== undefined ? { details } : {}) };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', ...headers } });
}

export function text(body: string, status = 200, contentType = 'text/plain; charset=utf-8'): Response {
  return new Response(body, { status, headers: { ...CORS, 'Content-Type': contentType } });
}

/** Wraps a handler: CORS preflight, HttpError → JSON error, unexpected errors → 500 without details. */
export function serve(fn: (req: Request) => Promise<Response>) {
  Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    try {
      return await fn(req);
    } catch (e) {
      if (e instanceof HttpError) return json(errorBody(e.message, e.human, e.details), e.status);
      console.error(e instanceof Error ? e.stack ?? e.message : e);
      return json(errorBody('internal_error'), 500);
    }
  });
}

export async function readJson(req: Request): Promise<unknown> {
  try { return await req.json(); } catch { throw new HttpError(400, 'invalid_json'); }
}

export function env(name: string, fallback = ''): string {
  return Deno.env.get(name) ?? fallback;
}

export function bearer(req: Request): string {
  return (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
}
