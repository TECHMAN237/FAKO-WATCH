// POST /delete-account { confirm: "DELETE" } — deletes the signed-in citizen's account.
// Retention policy (app_config 'mobile_retention'.onAccountDelete = anonymize):
//   • reports are kept for science without the person: zone, time, shaking, sounds and signs stay; free text,
//     raw SMS text, exact GPS (replaced by the zone centre), evidence and the phone hash are removed;
//   • evidence files and the avatar are deleted from Storage, push devices stop, SMS alert subscription removed;
//   • the auth user is deleted (profile, devices, notifications and read marks go with it).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, rpc } from '../_shared/db.ts';
import { fieldErrors } from '../_shared/schemas.ts';
import { DeleteAccountRequest } from '../_shared/mobile/contract.ts';
import { requireCitizen } from '../_shared/mobile/auth.ts';
import { rateLimit } from '../_shared/mobile/limits.ts';
import { AVATAR_BUCKET, EVIDENCE_BUCKET } from '../_shared/mobile/evidence.ts';

async function removeAll(bucket: string, names: string[]): Promise<number> {
  let removed = 0;
  const unique = [...new Set(names.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 100) {
    const { data, error } = await db().storage.from(bucket).remove(unique.slice(i, i + 100));
    if (error) console.error(`[delete-account] storage remove in ${bucket}: ${error.message}`);
    removed += data?.length ?? 0;
  }
  return removed;
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const c = await requireCitizen(req);
  await rateLimit('deleteAccount', c.userId);
  const parsed = DeleteAccountRequest.safeParse(await readJson(req));
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error), 'Send { "confirm": "DELETE" } to delete the account.');

  const res = await rpc<{ reportsAnonymized: number; evidencePaths: string[]; avatarPath: string | null }>(
    'anonymize_account', { p_user_id: c.userId });
  const evidence = [...res.evidencePaths, ...await rpc<string[]>('storage_object_names', { p_bucket: EVIDENCE_BUCKET, p_user_id: c.userId })];
  const avatars = [...(res.avatarPath ? [res.avatarPath] : []), ...await rpc<string[]>('storage_object_names', { p_bucket: AVATAR_BUCKET, p_user_id: c.userId })];
  const filesRemoved = await removeAll(EVIDENCE_BUCKET, evidence) + await removeAll(AVATAR_BUCKET, avatars);

  const { error } = await db().auth.admin.deleteUser(c.userId);
  if (error) throw new Error(`auth delete: ${error.message}`); // the data is already anonymized; a retry finishes the job
  console.log(`[delete-account] account deleted: ${res.reportsAnonymized} reports anonymized, ${filesRemoved} files removed`);
  return json({ deleted: true, policy: 'anonymize', reportsAnonymized: res.reportsAnonymized, filesRemoved });
});
