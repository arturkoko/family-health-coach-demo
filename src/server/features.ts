import { z } from 'zod'
import { type Context, id } from './context'
import { sql, type Tx } from './db'
import { asJson, HttpError } from './http'
import { importKind, registerConnection } from './imports'
import { actOnAppointment, appointmentInput, configuration, createAppointment, moveAppointment, planTraining, trainingState } from './training'
import { mutateEvening, notificationState, readEvening, reminderAction, savePush } from './evenings'
import { clockTime } from '@/domain/evening'
import { daySchema } from '@/domain/nutrition'
import { localDay } from '@/domain/time'
import { rescore } from './dashboard'
import { equipmentInput, equipmentLabel, exerciseIdentity, performedSets, setValues } from '@/domain/training-coach'
import { appendTrainingSets, exerciseHistory, readAssessmentTrainingPlan, saveAssessmentTrainingPlan, updateLoggedSet } from './training-coach'

export async function featureRead(ctx:Context,path:string[],day:string) {
  const operation = path.join('/')
  if (operation==='training') return trainingState(ctx,day)
  if (operation==='notifications') return notificationState(ctx)
  if (operation==='connections') return sql`
    SELECT c.id,c.profile_id,p.name,c.source,c.external_identity,c.revoked_at,s.last_success_at,s.last_received_at,s.data_through::text,s.last_error,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('metric',o.metric,'value',o.value,'observed_at',o.observed_at)),'[]')
       FROM scale_observations o WHERE o.connection_id=c.id) AS observations,
      (SELECT count(*)::int FROM import_conflicts x WHERE x.connection_id=c.id) AS conflicts
    FROM connections c JOIN profiles p ON p.id=c.profile_id LEFT JOIN health_sync_status s ON s.connection_id=c.id
    WHERE p.household_id=${ctx.household_id} ORDER BY p.slot,c.source,c.id`
  if (path[0]==='evenings' && path.length===2) return readEvening(ctx,id.parse(path[1]))
  return undefined
}
export async function featureWrite(tx:Tx,ctx:Context,path:string[],method:string,body:unknown) {
  const operation = path.join('/')
  if (operation==='connections') {
    const input = z.object({ source:importKind,identity:z.string().trim().min(2).max(100) }).parse(body)
    return registerConnection(tx,ctx,input.source,input.identity)
  }
  if (path[0]==='connections' && path[2]==='revoke') {
    await tx`UPDATE connections SET revoked_at=now() WHERE id=${id.parse(path[1])} AND profile_id=${ctx.active_profile_id}`
    return { ok:true }
  }
  if (path[0]==='connections' && path[2]==='confirm-observation') {
    const input = z.object({ day:daySchema,metrics:z.array(z.enum(['weight_kg','fat_kg','muscle_kg','fat_pct'])).min(1) }).parse(body)
    const connection = id.parse(path[1])
    const selected = await tx`SELECT metric,value,observed_at FROM scale_observations WHERE profile_id=${ctx.active_profile_id}
      AND connection_id=${connection} AND metric IN ${tx(input.metrics)} ORDER BY metric`
    if (selected.length!==new Set(input.metrics).size) throw new HttpError(422,'Wähle vorhandene Messwerte.')
    if (selected.some((point)=>localDay(point.observed_at.toISOString())!==input.day)) throw new HttpError(422,'Wähle den Tag, an dem die Messwerte beobachtet wurden.')
    for (const point of selected) await tx`INSERT INTO weigh_ins (profile_id,connection_id,measurement_id,metric,value,measured_at,observed_at)
      VALUES (${ctx.active_profile_id},${connection},${'manual-'+input.day},${point.metric},${point.value},${point.observed_at},${point.observed_at})
      ON CONFLICT(connection_id,measurement_id,metric) DO UPDATE SET value=EXCLUDED.value,observed_at=EXCLUDED.observed_at,measured_at=EXCLUDED.measured_at`
    await rescore(tx,ctx.active_profile_id,input.day)
    return { ok:true }
  }
  if (operation==='training/log-sets') {
    const input=z.object({day:daySchema,sets:performedSets}).parse(body)
    return appendTrainingSets(tx,ctx,input.day,input.sets)
  }
  if (operation==='training/plan/set-count') {
    const input=z.object({revision:z.number().int().positive(),exercise:performedSets.element.shape.exercise,
      sets:z.number().int().min(1).max(6)}).parse(body)
    const saved=await readAssessmentTrainingPlan(tx,ctx.active_profile_id)
    if (!saved || saved.revision!==input.revision) throw new HttpError(409,'Dein Plan wurde geändert. Lade das Training erneut.')
    const entry=saved.plan.exercises.find((item) => exerciseIdentity(item.exercise)===exerciseIdentity(input.exercise))
    if (!entry) throw new HttpError(404,'Übung im Plan nicht gefunden.')
    entry.sets=input.sets
    return saveAssessmentTrainingPlan(tx,ctx.active_profile_id,saved.plan)
  }
  if (operation==='training/edit-sets') {
    const input=z.object({
      day:daySchema,exercise:performedSets.element.shape.exercise,
      edits:z.array(z.object({sessionId:id,position:z.number().int().min(1).max(50),previous:setValues,values:setValues})).max(50),
      additions:z.array(setValues).max(6),count:z.number().int().nonnegative(),
    }).parse(body)
    if (input.additions.length) {
      const sets=await exerciseHistory(tx,ctx.active_profile_id,input.day,1)
      const current=sets.find((entry) => exerciseIdentity(entry.exercise)===exerciseIdentity(input.exercise))?.sets.length ?? 0
      if (current!==input.count) throw new HttpError(409,'Für diese Übung wurden weitere Sätze erfasst. Lade die Tabelle erneut.')
    }
    for (const edit of input.edits) await updateLoggedSet(tx,ctx.active_profile_id,edit.sessionId,edit.position,edit.previous,edit.values)
    if (input.additions.length) await appendTrainingSets(tx,ctx,input.day,input.additions.map((set) => ({...set,exercise:input.exercise})))
    return {ok:true}
  }
  if (operation==='training/import-equipment') {
    for (const item of equipmentInput.parse(body)) {
      await tx`INSERT INTO equipment(household_id,label,loads) VALUES
        (${ctx.household_id},${item.label},${asJson([...new Set(item.loads)].sort((a,b)=>a-b))}::text::jsonb)
        ON CONFLICT(household_id,label) DO UPDATE SET loads=EXCLUDED.loads`
    }
    return {ok:true}
  }
  if (operation==='training/equipment') {
    const input = z.object({ label:equipmentLabel, space:z.string().max(80).default(''),
      height:z.number().int().positive().max(1000).nullable(),loads:z.array(z.number().nonnegative().max(500)).max(30) }).parse(body)
    await tx`INSERT INTO equipment(household_id,label,loads,space,height_cm) VALUES
      (${ctx.household_id},${input.label},${asJson([...new Set(input.loads)].sort((a,b)=>a-b))}::text::jsonb,${input.space},${input.height})
      ON CONFLICT(household_id,label) DO UPDATE SET loads=EXCLUDED.loads,space=EXCLUDED.space,height_cm=EXCLUDED.height_cm`
    return { ok:true }
  }
  if (operation==='training/plan') return planTraining(tx,ctx,configuration.parse(body))
  if (operation==='appointments') return createAppointment(tx,ctx,appointmentInput.parse(body))
  if (path[0]==='appointments' && path.length===3) {
    const appointmentId = id.parse(path[1])
    if (path[2]==='move') {
      const input = appointmentInput.extend({revision:z.number().int().positive()}).parse(body)
      return moveAppointment(tx,ctx,appointmentId,input,input.revision)
    }
    const input = z.object({ revision:z.number().int().positive() }).parse(body)
    return actOnAppointment(tx,ctx,appointmentId,path[2],input.revision)
  }
  if (operation==='sessions') {
    const value = z.object({ label:z.string().trim().min(1).max(100),day:daySchema,appointmentId:id.optional(),exerciseKey:z.string().max(30).optional() }).parse(body)
    if (value.appointmentId) {
      const [appointment] = await tx`SELECT a.id FROM appointments a JOIN participants p ON p.appointment_id=a.id
        WHERE a.id=${value.appointmentId} AND a.status='agreed' AND p.profile_id=${ctx.active_profile_id}`
      if (!appointment) throw new HttpError(404,'Bestätigter Termin fehlt.')
    }
    const [session] = await tx`INSERT INTO sessions(profile_id,day,label,appointment_id,exercise_key)
      VALUES (${ctx.active_profile_id},${value.day},${value.label},${value.appointmentId??null},${value.exerciseKey??null})
      ON CONFLICT (profile_id,appointment_id) DO UPDATE SET label=sessions.label RETURNING id`
    return session
  }
  if (path[0]==='sessions' && path.length===3) {
    const sessionId = id.parse(path[1])
    const [session] = await tx`SELECT *,day::text AS day FROM sessions WHERE id=${sessionId} AND profile_id=${ctx.active_profile_id} FOR UPDATE`
    if (!session) throw new HttpError(404,'Trainingseinheit nicht gefunden.')
    if (path[2]==='sets') {
      if (session.completed_at) throw new HttpError(409,'Diese Trainingseinheit ist abgeschlossen.')
      const set = z.object({ position:z.number().int().min(1).max(50),load:z.number().nonnegative().max(500),
        reps:z.number().int().positive().max(500),reserve:z.number().int().nonnegative().max(50).nullable() }).parse(body)
      await tx`INSERT INTO sets VALUES (${sessionId},${set.position},${set.load},${set.reps},${set.reserve})
        ON CONFLICT(session_id,position) DO UPDATE SET load=EXCLUDED.load,reps=EXCLUDED.reps,reserve=EXCLUDED.reserve`
      return { ok:true }
    }
    if (path[2]==='finish') {
      const [set] = await tx`SELECT position FROM sets WHERE session_id=${sessionId} LIMIT 1`
      if (!set) throw new HttpError(422,'Erfasse mindestens einen Satz.')
      await tx`UPDATE sessions SET completed_at=coalesce(completed_at,now()) WHERE id=${sessionId}`
      if (session.appointment_id) await tx`UPDATE participants SET outcome='erledigt' WHERE appointment_id=${session.appointment_id} AND profile_id=${ctx.active_profile_id}`
      await rescore(tx,ctx.active_profile_id,session.day)
      return { ok:true }
    }
    if (path[2]==='link-watch') {
      const value = z.object({ connectionId:id, externalId:z.string().min(1).max(100) }).parse(body)
      const [watch] = await tx`SELECT starts_at FROM workouts WHERE connection_id=${value.connectionId}
        AND external_id=${value.externalId} AND profile_id=${ctx.active_profile_id}`
      if (!session.completed_at || !watch || localDay(watch.starts_at.toISOString())!==session.day) {
        throw new HttpError(422,'Wähle eine absolvierte Einheit mit einer Aufzeichnung vom selben Tag.')
      }
      const [link] = await tx`INSERT INTO workout_links VALUES (${sessionId},${value.connectionId},${value.externalId}) ON CONFLICT DO NOTHING RETURNING session_id`
      if (!link) throw new HttpError(409,'Diese Aufzeichnung wurde bereits verknüpft.')
      await rescore(tx,ctx.active_profile_id,session.day)
      return { ok:true }
    }
  }
  if (operation==='settings/evening') {
    const value = z.object({time:clockTime}).parse(body)
    await tx`UPDATE profiles SET evening_at=${value.time} WHERE id=${ctx.active_profile_id}`
    return { ok:true }
  }
  if (operation==='push/subscriptions') {
    if (method==='DELETE') {
      await tx`DELETE FROM push_subscriptions WHERE device_id=${ctx.device_id}`
      return { ok:true }
    }
    return savePush(tx,ctx,body)
  }
  if (path[0]==='reminders' && method==='PUT') return reminderAction(tx,ctx,'','rule',body)
  if (path[0]==='reminders' && path.length===3) return reminderAction(tx,ctx,id.parse(path[1]),path[2],body)
  if (path[0]==='evenings' && path.length===3) return mutateEvening(tx,ctx,id.parse(path[1]),path[2],body)
  return undefined
}
