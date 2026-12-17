import { z } from 'zod'
import { id, type Context } from './context'
import { sql, type Tx } from './db'
import { asJson, HttpError } from './http'
import { calendar } from '@/adapters/calendar'
import { nextLoad } from '@/domain/training'
import { dayOffset, localDay, weekDays } from '@/domain/time'
import { daySchema, type DayTraining, type TrainingStatus } from '@/domain/nutrition'
import { enqueue, type Job } from './outbox'
import { rescore } from './dashboard'
import { effectiveNow } from './clock'

export const configuration = z.object({
  day:daySchema, days:z.array(z.number().int().min(0).max(6)).min(1).max(7),
  minutes:z.number().int().min(10).max(180), restrictions:z.string().max(300).default(''),
  exercises:z.array(z.string().max(30)).max(8).default([]),
})
export const appointmentInput = z.object({
  start:z.iso.datetime({offset:true}), minutes:z.number().int().min(10).max(180), profiles:z.array(id).min(1).max(2),
})
export async function planTraining(tx:Tx,ctx:Context,input:z.infer<typeof configuration>) {
  const available = await tx`SELECT x.key,x.label,x.equipment_label,e.loads FROM exercises x LEFT JOIN equipment e
      ON e.label=x.equipment_label AND e.household_id=${ctx.household_id} WHERE x.equipment_label IS NULL OR e.id IS NOT NULL ORDER BY x.key`
  if (input.restrictions && !input.exercises.length) throw new HttpError(422,'Wähle bei Einschränkungen die Übungen, die für dich infrage kommen.')
  const exercises = available.filter((entry) => !input.exercises.length || input.exercises.includes(entry.key))
  if (!exercises.length) throw new HttpError(422,'Wähle mindestens eine Übung mit vorhandenen Geräten.')
  const [last] = await tx`SELECT max(revision)::int AS revision FROM plans WHERE profile_id=${ctx.active_profile_id}`
  const days = weekDays(input.day)
  const choices: {key:string;label:string;sets:number;min:number;max:number;rest:number;load:number|null;progression:boolean;alternatives:string[]}[] = []
  for (const entry of exercises) {
    const prior = await tx<{sets:{load:number;reps:number;reserve:number|null}[]}[]>`SELECT
      jsonb_agg(jsonb_build_object('load',t.load,'reps',t.reps,'reserve',t.reserve) ORDER BY t.position) AS sets
      FROM sessions s JOIN sets t ON t.session_id=s.id WHERE s.profile_id=${ctx.active_profile_id}
      AND s.exercise_key=${entry.key} AND s.completed_at IS NOT NULL GROUP BY s.id ORDER BY s.completed_at DESC LIMIT 2`
    const last = prior[0]?.sets.at(-1)?.load ?? null
    const progression = nextLoad(prior.map((item)=>item.sets),entry.loads ?? [],3,12)
    choices.push({ key:entry.key,label:entry.label,sets:3,min:8,max:12,rest:90,load:progression ?? last,
      progression:progression!==null, alternatives:exercises.filter((alt)=>alt.key!==entry.key).map((alt)=>alt.label) })
  }
  const payload = { ...input,units:[...new Set(input.days)].sort().map((index)=>({ day:days[index],minutes:input.minutes,exercises:choices })) }
  await tx`INSERT INTO plans VALUES (${ctx.active_profile_id},${(last.revision ?? 0)+1},${days[0]},${asJson(payload)}::text::jsonb)`
  return payload
}
export async function createAppointment(tx:Tx,ctx:Context,input:z.infer<typeof appointmentInput>) {
  const start = new Date(input.start)
  if (start.getTime() <= await effectiveNow(tx,ctx.active_profile_id)) throw new HttpError(422,'Wähle einen zukünftigen Termin.')
  const end = new Date(start.getTime()+input.minutes*60_000)
  const people = [...new Set(input.profiles)]
  if (!people.includes(ctx.active_profile_id)) throw new HttpError(422,'Wähle die aktive Person als Teilnehmer.')
  const members = await tx`SELECT id FROM profiles WHERE household_id=${ctx.household_id}`
  if (people.some((profile)=>!members.some((member)=>member.id===profile))) throw new HttpError(404,'Teilnehmer nicht gefunden.')
  const [created] = await tx`INSERT INTO appointments(household_id,profile_id,starts_at,ends_at)
    VALUES (${ctx.household_id},${ctx.active_profile_id},${start},${end}) RETURNING id`
  for (const profile of people) await tx`INSERT INTO participants(appointment_id,profile_id) VALUES (${created.id},${profile})`
  let blocked = false
  try { blocked = (await calendar(tx).busy({start:start.toISOString(),end:end.toISOString()})).length>0 } catch {
    // The worker checks an unavailable calendar again before writing.
  }
  const conflict = blocked ? asJson({reason:'Für diese Zeit ist der Familienkalender belegt.',current:null,planned:{start:start.toISOString(),end:end.toISOString()}}) : null
  await tx`INSERT INTO calendar_links(appointment_id,request_id,status,conflict)
    VALUES (${created.id},${'coach-'+created.id},${blocked?'conflict':'pending'},${conflict}::text::jsonb)`
  return created
}
export async function actOnAppointment(tx:Tx,ctx:Context,appointmentId:string,action:string,revision:number) {
  const [appointment] = await tx`SELECT a.*,p.approval,p.outcome FROM appointments a JOIN participants p ON p.appointment_id=a.id
    WHERE a.id=${appointmentId} AND a.household_id=${ctx.household_id} AND p.profile_id=${ctx.active_profile_id} FOR UPDATE OF a,p`
  if (!appointment) throw new HttpError(404,'Trainingstermin nicht gefunden.')
  if (appointment.revision!==revision) throw new HttpError(409,'Der Termin wurde inzwischen geändert.')
  const day = localDay(appointment.starts_at.toISOString())
  if (['erledigt','ausgelassen','verschoben'].includes(action)) {
    if (appointment.status!=='agreed') throw new HttpError(422,'Der Termin braucht zuerst eine Zustimmung.')
    if (action !== 'verschoben' && appointment.starts_at.getTime()>await effectiveNow(tx,ctx.active_profile_id)) throw new HttpError(422,'Der Termin ist noch nicht fällig.')
    await tx`UPDATE participants SET outcome=${action} WHERE appointment_id=${appointmentId} AND profile_id=${ctx.active_profile_id}`
    await rescore(tx,ctx.active_profile_id,day)
    return { ok:true }
  }
  if (action==='decline' && appointment.status==='proposed') {
    await tx`UPDATE participants SET approval='declined' WHERE appointment_id=${appointmentId} AND profile_id=${ctx.active_profile_id}`
    await tx`UPDATE appointments SET status='declined',revision=revision+1 WHERE id=${appointmentId}`
    return { ok:true }
  }
  if (action==='approve' && appointment.status==='proposed') {
    await tx`UPDATE participants SET approval='approved' WHERE appointment_id=${appointmentId} AND profile_id=${ctx.active_profile_id}`
    const [pending] = await tx`SELECT true FROM participants WHERE appointment_id=${appointmentId} AND approval<>'approved' LIMIT 1`
    if (pending) return { ok:true }
    await tx`UPDATE appointments SET status='agreed' WHERE id=${appointmentId}`
    await enqueue(tx,appointment.profile_id,'calendar',appointmentId+':'+revision,{id:appointmentId,revision})
    const people = await tx`SELECT profile_id FROM participants WHERE appointment_id=${appointmentId}`
    for (const person of people) await rescore(tx,person.profile_id,day)
    return { ok:true }
  }
  if (action==='approve' && appointment.status==='agreed') return { ok:true }
  if (action==='cancel' && appointment.profile_id===ctx.active_profile_id) {
    if (appointment.status==='canceled') return { ok:true }
    await tx`UPDATE appointments SET status='canceled',revision=revision+1 WHERE id=${appointmentId}`
    await enqueue(tx,appointment.profile_id,'calendar',appointmentId+':'+(revision+1),{id:appointmentId,revision:revision+1})
    const people = await tx`SELECT profile_id FROM participants WHERE appointment_id=${appointmentId}`
    for (const person of people) await rescore(tx,person.profile_id,day)
    return { ok:true }
  }
  throw new HttpError(422,'Diese Aktion ist für den Termin nicht verfügbar.')
}
export async function moveAppointment(tx:Tx,ctx:Context,appointmentId:string,input:z.infer<typeof appointmentInput>,revision:number) {
  const [old] = await tx`SELECT id,starts_at,revision FROM appointments WHERE id=${appointmentId}
    AND profile_id=${ctx.active_profile_id} AND status IN ('agreed','proposed') FOR UPDATE`
  if (!old || old.revision!==revision) throw new HttpError(409,'Termin wurde inzwischen geändert oder gehört zu einer anderen Person.')
  const start = new Date(input.start), end = new Date(start.getTime()+input.minutes*60_000)
  if (start.getTime()<=await effectiveNow(tx,ctx.active_profile_id)) throw new HttpError(422,'Wähle einen zukünftigen Termin.')
  await tx`UPDATE appointments SET starts_at=${start},ends_at=${end},status='proposed',revision=revision+1 WHERE id=${appointmentId}`
  await tx`UPDATE participants SET approval='pending',outcome=NULL WHERE appointment_id=${appointmentId}`
  await tx`UPDATE calendar_links SET status='pending' WHERE appointment_id=${appointmentId}`
  const people = await tx`SELECT profile_id FROM participants WHERE appointment_id=${appointmentId}`
  for (const person of people) {
    await rescore(tx,person.profile_id,localDay(old.starts_at.toISOString()))
    await rescore(tx,person.profile_id,localDay(start.toISOString()))
  }
  return { revision:revision+1 }
}
export async function calendarJob(tx:Tx,job:Job,openCalendar=calendar) {
  const [item] = await tx`SELECT a.*,l.uid,l.synced,l.request_id FROM appointments a JOIN calendar_links l ON l.appointment_id=a.id
    WHERE a.id=${String(job.payload.id)} AND a.profile_id=${job.profile_id} FOR UPDATE OF a,l`
  if (!item || item.revision!==job.payload.revision || !['agreed','canceled'].includes(item.status)) return
  const adapter = openCalendar(tx)
  const existing = item.uid ? await adapter.get(item.uid) : await adapter.find(item.request_id)
  const times = { start:item.starts_at.toISOString(),end:item.ends_at.toISOString() }
  const previous = item.synced
  async function conflict(reason:string,current:unknown) {
    await tx`UPDATE calendar_links SET status='conflict',conflict=${asJson({ reason,current,planned:times })}::text::jsonb WHERE appointment_id=${item.id}`
  }
  const matches = existing && existing.title==='Training' && new Date(existing.start).toISOString()===times.start && new Date(existing.end).toISOString()===times.end
  if (previous && (!existing || String(existing.revision)!==String(previous.revision)) && !(item.status==='agreed' && matches)) {
    if (item.status==='canceled' && !existing) {
      await tx`UPDATE calendar_links SET status='canceled',conflict=NULL WHERE appointment_id=${item.id}`
      return
    }
    await conflict('Der Kalendereintrag wurde extern geändert.',existing)
    return
  }
  if (item.status==='canceled') {
    if (existing) await adapter.cancel(existing.uid,existing)
    await tx`UPDATE calendar_links SET status='canceled',conflict=NULL WHERE appointment_id=${item.id}`
    return
  }
  if (!previous && existing && !matches) {
    await conflict('Der Kalendereintrag zum ursprünglichen Auftrag hat einen anderen Stand.',existing)
    return
  }
  if ((await adapter.busy(times,existing?.uid)).length) {
    await conflict('Für diese Zeit ist der Familienkalender belegt.',existing)
    return
  }
  const written = matches ? existing : existing ? await adapter.update(existing.uid,times,existing) : await adapter.create(times,item.request_id)
  await tx`UPDATE calendar_links SET uid=${written.uid},synced=${asJson(written)}::text::jsonb,status='synced',conflict=NULL WHERE appointment_id=${item.id}`
  if ((await adapter.busy(times,written.uid)).length) await conflict('Nach dem Schreiben wurde eine Überschneidung erkannt.',written)
}
export async function dayTraining(query:typeof sql|Tx, profileId:string, day:string):Promise<DayTraining[]> {
  const rows = await query<{id:string;starts_at:Date;outcome:TrainingStatus|null}[]>`SELECT a.id,a.starts_at,p.outcome FROM appointments a
    JOIN participants p ON p.appointment_id=a.id WHERE p.profile_id=${profileId} AND a.status='agreed'
    AND (a.starts_at AT TIME ZONE 'Europe/Berlin')::date=${day} ORDER BY a.starts_at`
  const now = rows.length ? await effectiveNow(query,profileId) : 0
  return rows.map((entry) => {
    const due = entry.starts_at.getTime()<=now
    return { id:entry.id,label:'Training',due,status:entry.outcome ?? (due?'Bestätigung offen':'geplant') }
  })
}
export async function trainingState(ctx:Context,day:string) {
  const next = dayOffset(day,14)
  const [appointments, equipment, plan, sessions, watch] = await Promise.all([
    sql`SELECT a.id,a.profile_id,a.starts_at,a.ends_at,a.revision,a.status,l.status AS calendar_status,l.conflict,l.uid,
      jsonb_agg(jsonb_build_object('id',p.profile_id,'name',pr.name,'approval',p.approval,'outcome',p.outcome) ORDER BY pr.slot) AS people
      FROM appointments a JOIN participants p ON p.appointment_id=a.id JOIN profiles pr ON pr.id=p.profile_id
      JOIN calendar_links l ON l.appointment_id=a.id WHERE a.household_id=${ctx.household_id}
      AND (a.starts_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN ${day} AND ${next}
      GROUP BY a.id,l.appointment_id ORDER BY a.starts_at`,
    sql`SELECT * FROM equipment WHERE household_id=${ctx.household_id} ORDER BY label`,
    sql`SELECT payload FROM plans WHERE profile_id=${ctx.active_profile_id} AND (payload->>'kind') IS DISTINCT FROM 'assessment' ORDER BY revision DESC LIMIT 1`,
    sql`SELECT s.id,s.label,s.completed_at,s.day::text,coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.position) FILTER(WHERE t.position IS NOT NULL),'[]') AS sets
      FROM sessions s LEFT JOIN sets t ON t.session_id=s.id WHERE s.profile_id=${ctx.active_profile_id} GROUP BY s.id ORDER BY s.day DESC LIMIT 15`,
    sql`SELECT w.connection_id,w.external_id,w.sport,w.starts_at,w.ends_at FROM workouts w
      LEFT JOIN workout_links l USING(connection_id,external_id) WHERE w.profile_id=${ctx.active_profile_id} AND l.session_id IS NULL ORDER BY w.starts_at DESC LIMIT 15`,
  ])
  return { appointments,equipment,plan:plan[0]?.payload ?? null,sessions,watch }
}
