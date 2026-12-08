// Device commands (deployed with --no-verify-jwt; device-key auth only, header x-device-key or Bearer).
//   GET  /device-commands?device_code=FKO-SC01 → { serverTime, commands: [...] }  Returned commands become "acked".
//   POST /device-commands/ack { deviceId, commandId, status: done|failed, result } → { ok: true }
// Pending commands older than 60 s expire. Commands are created by simulation-start (or by staff through RLS).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { authenticateDevice, db, rpc } from '../_shared/db.ts';

const EXPIRE_S = 60;

async function expireOld() {
  const { data } = await db().from('device_commands').update({ status: 'expired' })
    .eq('status', 'pending').lt('created_at', new Date(Date.now() - EXPIRE_S * 1000).toISOString()).select('id, run_id, device_code');
  for (const c of data ?? []) {
    if (c.run_id) await rpc('sim_step', { p_run: c.run_id, p_key: 'command_expired', p_state: 'warn', p_label: `Command for ${c.device_code} expired (not picked up within ${EXPIRE_S} s)`, p_detail: { commandId: c.id } }).catch(() => undefined);
  }
}

serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === 'GET') {
    const code = url.searchParams.get('device_code') ?? url.searchParams.get('deviceId') ?? '';
    if (!code) throw new HttpError(400, 'validation_failed', [{ field: 'device_code', message: 'required' }]);
    const se = await authenticateDevice(req, code);
    await expireOld();
    const now = new Date();
    const { data, error } = await db().from('device_commands').update({ status: 'acked', acked_at: now.toISOString() })
      .eq('device_code', se.code).eq('status', 'pending').select('id, run_id, command, params, fire_at, created_at');
    if (error) throw new Error(error.message);
    const commands = (data ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const c of commands) {
      if (!c.run_id) continue;
      const leadMs = c.fire_at ? Date.parse(c.fire_at) - now.getTime() : null;
      await rpc('sim_step', {
        p_run: c.run_id, p_key: 'wokwi_ack', p_state: leadMs !== null && leadMs < 0 ? 'warn' : 'ok',
        p_label: `${se.code} picked up the ${c.command} command${leadMs !== null ? (leadMs >= 0 ? ` (${(leadMs / 1000).toFixed(1)} s before it fires)` : ` (${(-leadMs / 1000).toFixed(1)} s late)`) : ''}`,
        p_detail: { commandId: c.id, leadMs },
      }).catch(() => undefined);
    }
    return json({
      serverTime: now.toISOString(),
      commands: commands.map((c) => ({ id: c.id, runId: c.run_id, command: c.command, params: c.params, fireAt: c.fire_at })),
    });
  }

  if (req.method === 'POST' && url.pathname.replace(/\/+$/, '').endsWith('/ack')) {
    const b = await readJson(req) as { deviceId?: string; device_code?: string; commandId?: string; status?: string; result?: unknown };
    const code = b.deviceId ?? b.device_code ?? '';
    if (!code || !b.commandId) throw new HttpError(400, 'validation_failed', [{ field: 'commandId', message: 'deviceId and commandId are required' }]);
    const se = await authenticateDevice(req, code);
    const status = b.status === 'failed' ? 'failed' : 'done';
    const result = b.result && typeof b.result === 'object' ? b.result as Record<string, unknown> : {};
    const { data, error } = await db().from('device_commands').update({ status, done_at: new Date().toISOString(), result })
      .eq('id', b.commandId).eq('device_code', se.code).in('status', ['pending', 'acked', 'expired']).select('id, run_id, command').maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new HttpError(404, 'not_found');
    if (data.run_id) {
      const peak = typeof result.peakG === 'number' ? `${(result.peakG as number).toFixed(3)} g` : '';
      await rpc('sim_step', {
        p_run: data.run_id, p_key: 'wokwi_done', p_state: status === 'done' ? 'ok' : 'fail',
        p_label: status === 'done' ? `${se.code} fired the ${data.command}${peak ? ` (peak ${peak})` : ''} and reported back` : `${se.code} could not run the ${data.command}`,
        p_detail: { commandId: data.id, ...result },
      }).catch(() => undefined);
    }
    return json({ ok: true });
  }

  throw new HttpError(405, 'method_not_allowed');
});
