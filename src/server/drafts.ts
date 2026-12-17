import type { Context } from './context'
import type { Tx } from './db'
import { asJson, canonical, digest, HttpError } from './http'

export async function propose(tx: Tx, ctx: Context, kind: string, payload: unknown) {
  const hash = digest(canonical(payload))
  const [row] = await tx<{ id: string; revision: number; expires_at: Date }[]>`INSERT INTO coach_drafts
    (profile_id, session_id, context_revision, kind, payload, payload_hash, expires_at)
    VALUES (${ctx.active_profile_id}, ${ctx.session_id}, ${ctx.revision}, ${kind}, ${asJson(payload)}::text::jsonb, ${hash}, now() + interval '30 minutes')
    RETURNING id, revision, expires_at`
  return { ...row, draft_id: row.id, payload_hash: hash, payload }
}
export async function accept(tx: Tx, ctx: Context, draftId: string, agreement: { revision: number; payload_hash: string },
  allowed: (draft: { kind: string; payload: unknown }) => Promise<unknown>) {
  const [draft] = await tx`SELECT * FROM coach_drafts WHERE id=${draftId} AND profile_id=${ctx.active_profile_id}
    AND session_id=${ctx.session_id} AND context_revision=${ctx.revision} FOR UPDATE`
  if (!draft || draft.revision !== agreement.revision || draft.payload_hash !== agreement.payload_hash) {
    throw new HttpError(409, 'Dieser Entwurf gehört zu einer anderen oder älteren Sitzung.')
  }
  if (draft.accepted_at) return draft.result
  if (draft.expires_at <= new Date()) throw new HttpError(409, 'Der Entwurf ist abgelaufen. Erstelle eine neue Vorschau.')
  const result = await allowed(draft as { kind: string; payload: unknown })
  await tx`UPDATE coach_drafts SET accepted_at=now(), result=${asJson(result)}::text::jsonb WHERE id=${draftId}`
  await tx`INSERT INTO audit (profile_id,action,object_id) VALUES (${ctx.active_profile_id}, ${'confirm:' + draft.kind}, ${draftId})`
  return result
}
