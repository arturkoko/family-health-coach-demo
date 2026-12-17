import { randomBytes } from 'node:crypto'
import { appleExport, measurementKey, normalizeApple, withingsExport } from '@/domain/imports'
import { localDay } from '@/domain/time'
import { z } from 'zod'
import { sql, type Tx } from './db'
import { asJson, canonical, digest, HttpError } from './http'
import { rescore } from './dashboard'
import { enqueue, PermanentJobError, type Job } from './outbox'
import type { Context } from './context'

export const importKind = z.enum(['apple','withings-ha'])
type Kind = z.infer<typeof importKind>
export async function registerConnection(tx: Tx, ctx: Context, source: Kind, identity: string) {
  const token = randomBytes(32).toString('base64url')
  const [available] = await tx`INSERT INTO connections(profile_id,source,external_identity,token_hash)
    VALUES (${ctx.active_profile_id},${source},${identity},${digest(token)}) ON CONFLICT DO NOTHING RETURNING id`
  if (!available) throw new HttpError(409,'Diese externe Kennung ist bereits mit einem Profil verbunden.')
  return { id:available.id, token }
}
export async function receiveImport(request: Request, kind: Kind) {
  const bearer = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
  if (!bearer) throw new HttpError(401,'Gerätetoken fehlt oder ist ungültig.')
  if (Number(request.headers.get('content-length'))>1_000_000) throw new HttpError(413,'Importdatei ist zu groß.')
  const [connection] = await sql<{id:string;profile_id:string;timezone:string}[]>`SELECT c.id,c.profile_id,p.timezone FROM connections c
    JOIN profiles p ON p.id=c.profile_id WHERE c.token_hash=${digest(bearer)} AND c.source=${kind} AND c.revoked_at IS NULL`
  if (!connection) throw new HttpError(401,'Gerätetoken fehlt oder ist ungültig.')
  const automation = z.enum(['metrics','workouts','daily','withings']).parse(request.headers.get('x-health-automation') ?? (kind==='apple' ? 'daily' : 'withings'))
  if ((kind==='withings-ha') !== (automation==='withings')) throw new HttpError(422,'Diese Automation passt nicht zur Quelle.')
  const raw = await request.text()
  if (raw.length>1_000_000) throw new HttpError(413,'Importdatei ist zu groß.')
  const input:unknown = JSON.parse(raw)
  let parsed
  if (kind==='apple') {
    const validation = appleExport.parse(input)
    try { parsed = normalizeApple(validation,connection.timezone) }
    catch (error) { throw new HttpError(422,(error as Error).message) }
  } else parsed = withingsExport.parse(input)
  const hash = digest(canonical(parsed))
  return sql.begin(async (tx) => {
    const [active] = await tx`SELECT id FROM connections WHERE id=${connection.id} AND revoked_at IS NULL FOR UPDATE`
    if (!active) throw new HttpError(401,'Gerätetoken wurde widerrufen.')
    const [batch] = await tx`INSERT INTO ingest_batches(id,profile_id,connection_id,automation,payload_hash,payload)
      VALUES (gen_random_uuid(),${connection.profile_id},${connection.id},${automation},${hash},${asJson({kind,parsed})}::text::jsonb)
      ON CONFLICT(connection_id,automation,payload_hash) DO UPDATE SET payload_hash=EXCLUDED.payload_hash RETURNING id`
    await tx`INSERT INTO health_sync_status(connection_id,profile_id,last_received_at) VALUES (${connection.id},${connection.profile_id},now())
      ON CONFLICT(connection_id) DO UPDATE SET last_received_at=now()`
    await enqueue(tx,connection.profile_id,'import',batch.id,{ id:batch.id })
    return { batchId:batch.id }
  })
}
type Apple = ReturnType<typeof normalizeApple>
type Scale = z.infer<typeof withingsExport>
export async function processImport(tx: Tx, job: Job) {
  const [batch] = await tx<{id:string;connection_id:string;processed_at:Date|null;revoked_at:Date|null;timezone:string;
    payload:{ kind:'apple';parsed:Apple }|{ kind:'withings-ha';parsed:Scale }}[]>`
    SELECT b.*,c.revoked_at,p.timezone FROM ingest_batches b JOIN connections c ON c.id=b.connection_id
    JOIN profiles p ON p.id=b.profile_id WHERE b.id=${String(job.payload.id)} AND b.profile_id=${job.profile_id} FOR UPDATE OF b,c`
  if (!batch || batch.revoked_at) throw new PermanentJobError('Verbindung widerrufen')
  if (batch.processed_at) return
  const days = new Set<string>()
  let conflicts = 0
  const profile = job.profile_id
  await tx`SELECT id FROM profiles WHERE id=${profile} FOR UPDATE`
  if (batch.payload.kind==='apple') {
    const { parsed } = batch.payload
    for (const item of parsed.series) {
      const [old] = await tx<{value:number;source_at:Date|null;connection_id:string}[]>`
        SELECT value::float8,source_at,connection_id FROM health_daily_metrics WHERE profile_id=${profile}
        AND source='apple' AND day=${item.day} AND metric=${item.metric}`
      const newer = parsed.exportedAt && (!old?.source_at || new Date(parsed.exportedAt)>old.source_at)
      if (old && old.value!==item.value && (old.connection_id!==batch.connection_id || !newer)) {
        if (!parsed.exportedAt || !old.source_at || new Date(parsed.exportedAt)>=old.source_at || old.connection_id!==batch.connection_id) {
          conflicts++
          await tx`INSERT INTO import_conflicts(profile_id,connection_id,batch_id,day,metric)
            VALUES (${profile},${batch.connection_id},${batch.id},${item.day},${item.metric})`
        }
        continue
      }
      if ((!old || newer) && (!old || old.connection_id===batch.connection_id)) await tx`INSERT INTO health_daily_metrics
        (day,metric,value,batch_id,profile_id,connection_id,source,source_at)
        VALUES (${item.day},${item.metric},${item.value},${batch.id},${profile},${batch.connection_id},'apple',${parsed.exportedAt})
        ON CONFLICT(profile_id,source,day,metric) DO UPDATE SET value=EXCLUDED.value,batch_id=EXCLUDED.batch_id,source_at=EXCLUDED.source_at`
      days.add(item.day)
    }
    for (const item of parsed.workouts) {
      await tx`INSERT INTO workouts(external_id,sport,starts_at,ends_at,duration_seconds,batch_id,profile_id,connection_id)
        VALUES (${item.id},${item.name},${item.start},${item.end},${item.duration},${batch.id},${profile},${batch.connection_id})
        ON CONFLICT(connection_id,external_id) DO NOTHING`
      days.add(localDay(item.start,batch.timezone))
    }
    for (const day of days) await tx`INSERT INTO health_daily_rollups (day,profile_id,steps,active_energy)
      SELECT ${day}::date,${profile}::uuid,
        max(value) FILTER (WHERE metric='steps'),max(value) FILTER (WHERE metric='active_energy')
        FROM health_daily_metrics WHERE profile_id=${profile} AND day=${day} HAVING count(*)>0
      ON CONFLICT(profile_id,day) DO UPDATE SET steps=EXCLUDED.steps,active_energy=EXCLUDED.active_energy`
  } else {
    for (const point of batch.payload.parsed.values) {
      if (typeof point.value !== 'number') continue
      const key = measurementKey(point)
      if (point.measuredAt && key) {
        days.add(localDay(point.measuredAt,batch.timezone))
        await tx`INSERT INTO weigh_ins(profile_id,connection_id,measurement_id,metric,value,measured_at,observed_at)
          VALUES (${profile},${batch.connection_id},${key},${point.metric},${point.value},${point.measuredAt},${point.observedAt})
          ON CONFLICT (connection_id,measurement_id,metric) DO UPDATE SET value=EXCLUDED.value,observed_at=EXCLUDED.observed_at,measured_at=EXCLUDED.measured_at
          WHERE EXCLUDED.observed_at>weigh_ins.observed_at`
      } else {
        await tx`INSERT INTO scale_observations VALUES (${profile},${batch.connection_id},${point.metric},${point.value},${point.observedAt})
          ON CONFLICT (connection_id,metric) DO UPDATE SET value=EXCLUDED.value,observed_at=EXCLUDED.observed_at
          WHERE EXCLUDED.observed_at>scale_observations.observed_at`
      }
    }
  }
  for (const day of days) await rescore(tx,profile,day)
  await tx`UPDATE ingest_batches SET processed_at=now() WHERE id=${batch.id}`
  const through = [...days].sort().at(-1) ?? null
  await tx`UPDATE health_sync_status SET last_success_at=CASE WHEN ${conflicts}=0 THEN now() ELSE last_success_at END,
    data_through=greatest(data_through,${through}::date),last_error=${conflicts ? 'Tageswerte mit unklarer Reihenfolge: frischen Export prüfen.' : null}
    WHERE connection_id=${batch.connection_id}`
}
