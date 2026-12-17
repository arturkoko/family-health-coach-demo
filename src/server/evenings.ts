import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import webPush from 'web-push'
import { type Context, id } from './context'
import { sql, type Tx } from './db'
import { asJson, digest, HttpError } from './http'
import { calculateDay, rescore, today } from './dashboard'
import { atLocal, eveningStep, localClock, quietAt, ruleInput, type Rule } from '@/domain/evening'
import { instant, localDay } from '@/domain/time'
import { enqueue, type Job } from './outbox'
import { bookMeal, mealSchema } from './meals'
import { coachText } from './coach-adapter'

async function profiles(query:typeof sql|Tx, household?:string) {
  return query<{ id:string;timezone:string;evening_at:string }[]>`SELECT id,timezone,evening_at::text FROM profiles
    WHERE ${household ?? null}::uuid IS NULL OR household_id=${household ?? null}::uuid`
}
export async function scheduleChecks(at:Temporal.Instant = instant(), householdId?:string) {
  return sql.begin(async (tx) => {
    const people = await profiles(tx,householdId)
    for (const profile of people) {
      const day = localDay(at.toString(),profile.timezone)
      const due = atLocal(day,profile.evening_at,profile.timezone)
      if (Temporal.Instant.compare(at,due)>=0) {
        const [session] = await tx`INSERT INTO evening_sessions (profile_id,day,due_at)
          VALUES (${profile.id},${day},${due.toString()}) ON CONFLICT DO NOTHING RETURNING id`
        if (session) await enqueue(tx,profile.id,'evening',session.id,{id:session.id, at:at.toString(), quiet:localClock(at,profile.timezone)>='22:00'})
      }
      const rules = await tx<{id:string;config:Rule}[]>`SELECT id,config FROM reminder_rules WHERE profile_id=${profile.id}`
      for (const {id,config} of rules) {
        const time = localClock(at,profile.timezone)
        const weekday = Temporal.PlainDate.from(day).dayOfWeek
        if (!config.enabled || !config.weekdays.includes(weekday) || time<config.start || time>config.end || quietAt(time,config.restStart,config.restEnd)) continue
        if (await fulfilled(tx,profile.id,day,config.kind)) continue
        const [task] = await tx`INSERT INTO reminder_occurrences(rule_id,profile_id,day,due_at)
          VALUES (${id},${profile.id},${day},${at.toString()}) ON CONFLICT DO NOTHING RETURNING id`
        if (task) await enqueue(tx,profile.id,'reminder',task.id,{id:task.id})
      }
    }
  })
}
async function fulfilled(tx:Tx,profileId:string,day:string,kind:Rule['kind']) {
  if (kind==='water' || kind==='creatine') {
    const [value] = await tx`SELECT id FROM habit_entries WHERE profile_id=${profileId} AND day=${day} AND kind=${kind} LIMIT 1`
    return !!value
  }
  if (kind==='weight') {
    const [value] = await tx`SELECT measurement_id FROM weigh_ins WHERE profile_id=${profileId} AND metric='weight_kg'
      AND (measured_at AT TIME ZONE 'Europe/Berlin')::date=${day} LIMIT 1`
    return !!value
  }
  const card = await calculateDay(tx,profileId,day)
  if (kind==='training') return !card.trainings.some((item)=>item.status==='geplant'||item.status==='Bestätigung offen')
  return card.total.protein_g!==null && card.goals?.ranges.protein_g?.min!=null && card.total.protein_g>=card.goals.ranges.protein_g.min
}
export async function notificationState(ctx:Context) {
  const evenings = await sql`SELECT id,day::text,state,delivery,due_at FROM evening_sessions
    WHERE profile_id=${ctx.default_profile_id} OR profile_id=${ctx.active_profile_id} ORDER BY day DESC LIMIT 10`
  const rules = await sql`SELECT kind,config FROM reminder_rules WHERE profile_id=${ctx.active_profile_id}`
  const tasks = await sql`SELECT o.id,o.day::text,o.due_at,r.kind,o.state FROM reminder_occurrences o JOIN reminder_rules r ON r.id=o.rule_id
    WHERE o.profile_id=${ctx.active_profile_id} AND o.state IN ('open','snoozed') ORDER BY o.due_at DESC LIMIT 20`
  const [profile] = await sql`SELECT evening_at::text,timezone FROM profiles WHERE id=${ctx.active_profile_id}`
  const [sub] = await sql`SELECT id FROM push_subscriptions WHERE device_id=${ctx.device_id} LIMIT 1`
  return { evenings,rules,tasks,eveningAt:profile.evening_at.slice(0,5),push:!!sub,vapid:process.env.WEB_PUSH_PUBLIC_KEY ?? null,demo:process.env.COACH_MODE==='demo' }
}
export async function readEvening(ctx:Context,sessionId:string) {
  const [row] = await sql`SELECT e.*,e.day::text AS day,p.name,p.slot,p.household_id FROM evening_sessions e
    JOIN profiles p ON p.id=e.profile_id WHERE e.id=${sessionId} AND p.household_id=${ctx.household_id}`
  if (!row) throw new HttpError(404,'Tagescheck nicht gefunden.')
  if (row.profile_id!==ctx.active_profile_id) return { switch_to:row.profile_id,name:row.name,day:row.day }
  const card = await calculateDay(sql,ctx.active_profile_id,row.day)
  const step = eveningStep(card,row.answers)
  const [source] = await sql`SELECT max(last_success_at) AS last_sync FROM health_sync_status WHERE profile_id=${ctx.active_profile_id}`
  const proposal = row.state==='open' && step.key!=='review' ? await coachText({
    actor:{ actor_profile_id:row.profile_id,household_id:row.household_id,context_revision:ctx.revision,conversation_id:row.conversation_id,
      day:row.day,slot:row.slot,session_id:ctx.session_id }, feature:'evening', text:step.question,
    context:{ step:step.key, card, sync:source.last_sync },
  }) : null
  return { id:row.id,day:row.day,state:row.state,revision:row.revision,answers:row.answers,card,step:proposal?.kind==='evening'
    ? {...step,question:proposal.payload.question} : step,sync:source.last_sync }
}
const answerInput = z.object({ answerId:id, revision:z.number().int().positive(),
  step:z.enum(['meal','training','tomorrow']), text:z.string().trim().min(1).max(500) })
const confirmInput = z.object({ revision:z.number().int().positive(), close:z.boolean(), meal:mealSchema.optional(),
  training:z.enum(['erledigt','ausgelassen','verschoben']).optional() })
export async function mutateEvening(tx:Tx,ctx:Context,sessionId:string,operation:string,input:unknown) {
  const [row] = await tx`SELECT *,day::text AS day FROM evening_sessions WHERE id=${sessionId} AND profile_id=${ctx.active_profile_id} FOR UPDATE`
  if (!row) throw new HttpError(404,'Wechsle zur Person, für die der Tagescheck vorgesehen ist.')
  if (row.state==='done') return { done:true }
  const card = await calculateDay(tx,ctx.active_profile_id,row.day)
  if (operation==='answers') {
    const value = answerInput.parse(input)
    const [duplicate] = await tx`SELECT step,payload FROM evening_answers WHERE session_id=${sessionId} AND answer_id=${value.answerId}`
    if (duplicate) {
      if (duplicate.step!==value.step || duplicate.payload.text!==value.text) throw new HttpError(409,'Diese Antwort wurde bereits anders gespeichert.')
      return { revision:row.revision }
    }
    if (row.revision!==value.revision) throw new HttpError(409,'Der Tagescheck wurde inzwischen geändert.')
    if (eveningStep(card,row.answers).key!==value.step) throw new HttpError(409,'Der Tagesstand hat sich geändert. Öffne den Check erneut.')
    if (value.text==='später') return { revision:row.revision }
    await tx`INSERT INTO evening_answers VALUES (${sessionId},${value.answerId},${value.step},${asJson({text:value.text})}::text::jsonb)`
    await tx`UPDATE evening_sessions SET answers=answers||${asJson({[value.step]:value.text})}::text::jsonb,revision=revision+1 WHERE id=${sessionId}`
    return { revision:row.revision+1 }
  }
  if (operation!=='confirm') throw new HttpError(404,'Aktion nicht gefunden.')
  const value = confirmInput.parse(input)
  if (row.revision!==value.revision) throw new HttpError(409,'Der Tagescheck wurde inzwischen geändert.')
  if (value.meal) await bookMeal(tx,ctx.active_profile_id,{...value.meal,day:row.day},'evening-confirmed')
  if (value.training) {
    const open = card.trainings.filter((item)=>item.status==='Bestätigung offen')
    if (open.length!==1) throw new HttpError(409,'Prüfe den offenen Trainingstermin in der Trainingsansicht.')
    await tx`UPDATE participants SET outcome=${value.training} WHERE appointment_id=${open[0].id} AND profile_id=${ctx.active_profile_id}`
  }
  if (value.close) {
    const revised = await calculateDay(tx,ctx.active_profile_id,row.day)
    if (revised.uncertain.length || (revised.mealCount===0 && row.answers.meal!=='nichts weiter')) throw new HttpError(422,'Bestätige die Vollständigkeit des Essensprotokolls.')
    await tx`INSERT INTO day_status VALUES (${ctx.active_profile_id},${row.day},true) ON CONFLICT (profile_id,day) DO UPDATE SET closed=true`
  }
  await rescore(tx,ctx.active_profile_id,row.day)
  await tx`UPDATE evening_sessions SET state='done',revision=revision+1 WHERE id=${sessionId}`
  return { done:true,day:row.day }
}
export async function reminderAction(tx:Tx,ctx:Context,taskId:string,operation:string,input:unknown) {
  if (operation==='rule') {
    const rule = ruleInput.parse(input)
    await tx`INSERT INTO reminder_rules(profile_id,kind,config) VALUES (${ctx.active_profile_id},${rule.kind},${asJson(rule)}::text::jsonb)
      ON CONFLICT (profile_id,kind) DO UPDATE SET config=EXCLUDED.config`
    return { ok:true }
  }
  const [task] = await tx`SELECT o.*,r.config FROM reminder_occurrences o JOIN reminder_rules r ON r.id=o.rule_id
      WHERE o.id=${taskId} AND o.profile_id=${ctx.active_profile_id} FOR UPDATE OF o`
  if (!task) throw new HttpError(404,'Erinnerung nicht gefunden.')
  if (operation==='done') await tx`UPDATE reminder_occurrences SET state='done' WHERE id=${taskId}`
  else if (operation==='snooze' && task.state!=='done') {
    const minutes = z.object({minutes:z.number().int().min(5).max(120)}).parse(input).minutes
    if (task.snooze_count+1>=task.config.dailyLimit) throw new HttpError(422,'Das Tageslimit ist erreicht.')
    await tx`UPDATE reminder_occurrences SET due_at=now()+(${minutes}::int*interval '1 minute'),state='snoozed',snooze_count=snooze_count+1 WHERE id=${taskId}`
    await enqueue(tx,ctx.active_profile_id,'reminder',taskId+':'+(task.snooze_count+1),{id:taskId})
    await tx`UPDATE outbox SET available_at=now()+(${minutes}::int*interval '1 minute') WHERE purpose='reminder' AND dedupe=${taskId+':'+(task.snooze_count+1)}`
  }
  return { ok:true }
}
const subscribe = z.object({ endpoint:z.url().max(1500), keys:z.object({ p256dh:z.string().min(30).max(160),auth:z.string().min(10).max(80) }) })
export async function savePush(tx:Tx,ctx:Context,input:unknown) {
  const sub = subscribe.parse(input)
  const endpoint = new URL(sub.endpoint)
  const providers = ['web.push.apple.com','fcm.googleapis.com','updates.push.services.mozilla.com','push.services.mozilla.com']
  if (endpoint.protocol!=='https:' || endpoint.port || endpoint.username || endpoint.password ||
      !providers.some((host)=>endpoint.hostname===host||endpoint.hostname.endsWith('.'+host))) throw new HttpError(422,'Unbekannter Push-Dienst.')
  await tx`INSERT INTO push_subscriptions(device_id,endpoint_hash,subscription)
    VALUES (${ctx.device_id},${digest(sub.endpoint)},${asJson(sub)}::text::jsonb)
    ON CONFLICT(endpoint_hash) DO UPDATE SET subscription=EXCLUDED.subscription WHERE push_subscriptions.device_id=EXCLUDED.device_id`
  return { ok:true }
}
async function deliver(tx:Tx,job:Job,link:string,notification:string) {
  const devices = await tx<{device_id:string;id:string;subscription:webPush.PushSubscription}[]>`SELECT d.id AS device_id,s.id,s.subscription FROM devices d
    JOIN push_subscriptions s ON s.device_id=d.id WHERE d.default_profile_id=${job.profile_id} AND d.revoked_at IS NULL`
  let sent = false
  for (const device of devices) {
    // Persist the attempt before sending so a worker crash cannot replay an ambiguous delivery.
    const [written] = await sql`INSERT INTO push_deliveries VALUES (${job.id},${device.device_id},'pending') ON CONFLICT DO NOTHING RETURNING device_id`
    if (!written) continue
    let state = 'in-app'
    if (process.env.COACH_MODE==='demo') { sent=true; state='simulated' }
    else if (process.env.WEB_PUSH_PUBLIC_KEY && process.env.WEB_PUSH_PRIVATE_KEY && process.env.WEB_PUSH_CONTACT) {
      try {
        await webPush.sendNotification(device.subscription,JSON.stringify({link,notification,tag:job.id}),{
          vapidDetails:{subject:process.env.WEB_PUSH_CONTACT,publicKey:process.env.WEB_PUSH_PUBLIC_KEY,privateKey:process.env.WEB_PUSH_PRIVATE_KEY},
          TTL:3600,timeout:6000,topic:job.id.replaceAll('-',''),
        })
        sent=true; state='accepted'
      } catch (reason) {
        const code = (reason as {statusCode?:number}).statusCode
        if (code===404 || code===410) await tx`DELETE FROM push_subscriptions WHERE id=${device.id}`
        state = 'in-app'
      }
    }
    await sql`UPDATE push_deliveries SET status=${state} WHERE job_id=${job.id} AND device_id=${device.device_id}`
  }
  return sent
}
export async function eveningJob(tx:Tx,job:Job) {
  const [row] = await tx`SELECT e.*,e.day::text AS day,p.timezone FROM evening_sessions e JOIN profiles p ON p.id=e.profile_id
    WHERE e.id=${String(job.payload.id)} AND e.profile_id=${job.profile_id} FOR UPDATE OF e`
  if (!row || row.state==='done' || row.delivery!=='pending') return
  const at = process.env.COACH_MODE==='demo' ? Temporal.Instant.from(String(job.payload.at)) : instant()
  const clock = localClock(at,row.timezone)
  await calculateDay(tx,job.profile_id,row.day)
  const quiet = await tx<{config:Rule}[]>`SELECT config FROM reminder_rules WHERE profile_id=${job.profile_id} AND config->>'enabled'='true'`
  const permitted = !job.payload.quiet && localDay(at.toString(),row.timezone)===row.day && clock<'22:00'
    && !quiet.some(({config})=>quietAt(clock,config.restStart,config.restEnd))
  const sent = permitted && await deliver(tx,job,'/?evening='+row.id,'Dein Tagescheck ist bereit')
  await tx`UPDATE evening_sessions SET delivery=${sent ? 'accepted' : 'in-app'} WHERE id=${row.id}`
}
export async function reminderJob(tx:Tx,job:Job) {
  const [row] = await tx`SELECT o.*,o.day::text AS day,r.config,p.timezone FROM reminder_occurrences o
    JOIN reminder_rules r ON r.id=o.rule_id JOIN profiles p ON p.id=o.profile_id WHERE o.id=${String(job.payload.id)} AND o.profile_id=${job.profile_id} FOR UPDATE OF o`
  if (!row || row.state==='done' || !row.config.enabled) return
  if (await fulfilled(tx,job.profile_id,row.day,row.config.kind)) {
    await tx`UPDATE reminder_occurrences SET state='done' WHERE id=${row.id}`
    return
  }
  const clock = localClock(instant(),row.timezone)
  if (!quietAt(clock,row.config.restStart,row.config.restEnd) && row.config.channel==='push') {
    await deliver(tx,job,'/','Eine Erinnerung ist bereit')
  }
}
export function demoEveningTime() { return atLocal(today(),'20:31','Europe/Berlin') }
