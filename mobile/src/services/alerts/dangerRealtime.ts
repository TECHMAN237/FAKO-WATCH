/**
 * Supabase Realtime for danger alerts, over a secure WebSocket (wss://, TLS): postgres_changes (INSERT / UPDATE) on
 * public.active_alerts. Every phone receives every row (signed in: the user's access token in the join; signed out:
 * anon through the publishable key; RLS allows both). No dependency: the global WebSocket of React
 * Native (also browsers and Bun), and no React Native import, so scripts can run it under bun.
 *
 * Protocol: Phoenix channels v1 (JSON objects): phx_join with { config: { postgres_changes: [...] }, access_token },
 * a heartbeat every 25 s, "access_token" to refresh the token, "postgres_changes" messages with data.record.
 * Reconnects with backoff (1 s → 30 s) and a fresh token; the HTTPS check covers the gaps.
 */

export interface ActiveAlertRow {
  alert_id: string;
  status: 'active' | 'cancelled';
  payload: unknown;
  expires_at: string;
  is_exercise?: boolean;
}

export type RealtimeStatus = 'connecting' | 'subscribed' | 'closed' | 'error';

export interface DangerRealtimeOptions {
  /** https://<project>.supabase.co */
  url: string;
  /** The publishable (anon) key: the socket's apikey. */
  apiKey: string;
  /** The signed-in user's access token. Null when signed out: the channel then joins as anon. */
  getToken: () => Promise<string | null>;
  onRow: (row: ActiveAlertRow, event: 'INSERT' | 'UPDATE') => void;
  onStatus?: (status: RealtimeStatus, detail?: string) => void;
  /** For tests; defaults to the global WebSocket. */
  WebSocketImpl?: typeof WebSocket;
}

export const REALTIME_TOPIC = 'realtime:fako-danger-alerts';
const HEARTBEAT_MS = 25_000;

export function realtimeSocketUrl(httpUrl: string, apiKey: string): string {
  return `${httpUrl.replace(/^http/, 'ws').replace(/\/+$/, '')}/realtime/v1/websocket?apikey=${encodeURIComponent(apiKey)}&vsn=1.0.0`;
}

/**
 * The join message: INSERT (new alert) and UPDATE ("all clear") of active_alerts, with the user's token. Without a
 * session (null) the channel joins as anon through the socket's apikey: every phone receives every danger alert.
 */
export function joinMessage(ref: string, token: string | null) {
  return {
    topic: REALTIME_TOPIC, event: 'phx_join', ref, join_ref: ref,
    payload: {
      config: {
        broadcast: { ack: false, self: false }, presence: { key: '' }, private: false,
        postgres_changes: [
          { event: 'INSERT', schema: 'public', table: 'active_alerts' },
          { event: 'UPDATE', schema: 'public', table: 'active_alerts' },
        ],
      },
      ...(token ? { access_token: token } : {}),
    },
  };
}

/** The changed row of a postgres_changes message (raw protocol: data.type + data.record), or null. */
export function changeFromMessage(msg: unknown): { event: 'INSERT' | 'UPDATE'; row: ActiveAlertRow } | null {
  const m = msg as { topic?: string; event?: string; payload?: { data?: Record<string, unknown> } };
  if (!m || m.topic !== REALTIME_TOPIC || m.event !== 'postgres_changes') return null;
  const d = m.payload?.data;
  if (!d || d.table !== 'active_alerts') return null;
  const type = (d.type ?? d.eventType) as string | undefined;
  const record = (d.record ?? d.new) as ActiveAlertRow | undefined;
  if ((type !== 'INSERT' && type !== 'UPDATE') || !record || typeof record !== 'object') return null;
  return { event: type, row: record };
}

export class DangerRealtime {
  private ws: WebSocket | null = null;
  private refCounter = 0;
  private joinRef = '';
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private running = false;

  constructor(private readonly o: DangerRealtimeOptions) {}

  get connected(): boolean {
    return !!this.ws && this.ws.readyState === 1;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.connect();
  }

  stop(): void {
    this.running = false;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch { /* already closed */ }
  }

  /** After a session refresh: give the open channel the new token (RLS keeps working). */
  async refreshToken(): Promise<void> {
    const token = await this.o.getToken();
    if (token && this.connected) this.send(REALTIME_TOPIC, 'access_token', { access_token: token });
  }

  private nextRef(): string {
    this.refCounter += 1;
    return String(this.refCounter);
  }

  private send(topic: string, event: string, payload: unknown, joinRef: string | null = this.joinRef): void {
    try { this.ws?.send(JSON.stringify({ topic, event, payload, ref: this.nextRef(), join_ref: joinRef })); } catch { /* closing */ }
  }

  private clearTimers(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.retry) clearTimeout(this.retry);
    this.heartbeat = null;
    this.retry = null;
  }

  private scheduleRetry(): void {
    if (!this.running) return;
    if (this.retry) clearTimeout(this.retry);
    const ms = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts, 5));
    this.attempts += 1;
    this.retry = setTimeout(() => { this.retry = null; void this.connect(); }, ms);
  }

  private async connect(): Promise<void> {
    if (!this.running) return;
    // No session: join as anon (the publishable key), RLS lets every phone read active_alerts.
    const token = await this.o.getToken().catch(() => null);
    if (!this.running) return;
    const WS = this.o.WebSocketImpl ?? WebSocket;
    this.o.onStatus?.('connecting');
    let ws: WebSocket;
    try { ws = new WS(realtimeSocketUrl(this.o.url, this.o.apiKey)); } catch (e) {
      this.o.onStatus?.('error', e instanceof Error ? e.message : String(e));
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.joinRef = this.nextRef();
      ws.send(JSON.stringify(joinMessage(this.joinRef, token)));
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => this.send('phoenix', 'heartbeat', {}, null), HEARTBEAT_MS);
    };
    ws.onmessage = (m: { data: unknown }) => this.onMessage(typeof m.data === 'string' ? m.data : String(m.data));
    ws.onerror = () => this.o.onStatus?.('error');
    ws.onclose = () => {
      if (this.ws !== ws) return; // replaced or stopped
      this.ws = null;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      this.o.onStatus?.('closed');
      this.scheduleRetry();
    };
  }

  private onMessage(raw: string): void {
    let msg: { topic?: string; event?: string; ref?: string; payload?: Record<string, unknown> };
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.topic !== REALTIME_TOPIC) return;
    if (msg.event === 'phx_reply' && msg.ref === this.joinRef) {
      if (msg.payload?.status !== 'ok') this.o.onStatus?.('error', JSON.stringify(msg.payload?.response ?? {}));
      return;
    }
    if (msg.event === 'system') {
      if (msg.payload?.status === 'ok' && msg.payload?.extension === 'postgres_changes') { this.attempts = 0; this.o.onStatus?.('subscribed'); }
      else if (msg.payload?.status === 'error') this.o.onStatus?.('error', String(msg.payload?.message ?? 'system error'));
      return;
    }
    if (msg.event === 'phx_error' || msg.event === 'phx_close') {
      try { this.ws?.close(); } catch { /* reconnects in onclose */ }
      return;
    }
    const change = changeFromMessage(msg);
    if (change) this.o.onRow(change.row, change.event);
  }
}
