import { sql, type Tx } from './db'
import { asJson } from './http'
export type Job = { id:string; profile_id:string; purpose:string; payload:Record<string,unknown>; lease_token:string; attempts:number }

export async function enqueue(tx: Tx, profileId: string, purpose: string, dedupe: string, payload: unknown) {
  await tx`INSERT INTO outbox(profile_id,purpose,dedupe,payload) VALUES
    (${profileId},${purpose},${dedupe},${asJson(payload)}::text::jsonb) ON CONFLICT DO NOTHING`
}
export class PermanentJobError extends Error {}
export async function claimJob(purposes: string[]) {
  const [job] = await sql<Job[]>`WITH next AS (
    SELECT id FROM outbox WHERE purpose IN ${sql(purposes)}
      AND ((state='queued' AND available_at<=now()) OR (state='running' AND lease_until<=now()))
    ORDER BY available_at,id FOR UPDATE SKIP LOCKED LIMIT 1
  ) UPDATE outbox o SET state='running',attempts=attempts+1,lease_until=now()+interval '60 seconds',lease_token=gen_random_uuid()
    FROM next WHERE o.id=next.id RETURNING o.id,o.profile_id,o.purpose,o.payload,o.lease_token,o.attempts`
  return job
}
export async function runJobs(runners: Record<string,(tx:Tx,job:Job)=>Promise<void>>, limit = 20) {
  const purposes = Object.keys(runners)
  if (!purposes.length) return 0
  let processed = 0
  for (; processed<limit; processed++) {
    const job = await claimJob(purposes)
    if (!job) break
    try {
      await sql.begin(async (tx) => {
        const [lease] = await tx`SELECT id FROM outbox WHERE id=${job.id} AND lease_token=${job.lease_token} AND state='running' FOR NO KEY UPDATE`
        if (!lease) return
        if (job.attempts>5) throw new PermanentJobError('Versandsperre nach fünf Versuchen')
        await runners[job.purpose](tx,job)
        await tx`UPDATE outbox SET state='done', lease_until=NULL, lease_token=NULL, last_error=NULL WHERE id=${job.id}`
      })
    } catch (reason) {
      const permanent = reason instanceof PermanentJobError || job.attempts>=5
      const delay = Math.min(900, 2 ** job.attempts * 10)
      await sql`UPDATE outbox SET state=${permanent ? 'review' : 'queued'},last_error=${reason instanceof PermanentJobError ? 'invalid_or_revoked' : 'temporary'},
        available_at=now()+(${delay}::int * interval '1 second'),lease_until=NULL,lease_token=NULL
        WHERE id=${job.id} AND lease_token=${job.lease_token}`
    }
  }
  return processed
}
