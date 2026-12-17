import { type Context } from './context'
import { sql, type Tx } from './db'
import { asJson, HttpError } from './http'
import { today } from './dashboard'
import { assessmentFacts } from '@/domain/assessment'
import { dayOffset } from '@/domain/time'
import { assessmentTrainingPlan, exerciseIdentity, trainingCoachState, type AssessmentTrainingPlan, type PerformedSet, type SavedTrainingPlan, type TrainingCoachState, type TrainingHistory } from '@/domain/training-coach'

export async function readCoachState(query:typeof sql|Tx, profileId:string):Promise<TrainingCoachState> {
  const [record] = await query<{ coaching:unknown }[]>`SELECT answers->'training_coach' AS coaching FROM onboarding_states
    WHERE profile_id=${profileId}`
  return record?.coaching ? trainingCoachState.parse(record.coaching) : { revision:0,turns:[],preferences:{} }
}

export async function saveCoachState(tx:Tx, profileId:string, coaching:TrainingCoachState) {
  await tx`INSERT INTO onboarding_states(profile_id,answers) VALUES (${profileId},${asJson({ training_coach:coaching })}::text::jsonb)
    ON CONFLICT(profile_id) DO UPDATE SET answers=onboarding_states.answers||EXCLUDED.answers,revision=onboarding_states.revision+1`
  return coaching
}

export function coachingEquipment(query:typeof sql|Tx, householdId:string) {
  return query<{ label:string;loads:number[] }[]>`SELECT label,loads FROM equipment WHERE household_id=${householdId} ORDER BY label`
}

export async function readAssessmentTrainingPlan(query:typeof sql|Tx, profileId:string):Promise<SavedTrainingPlan|null> {
  const [record] = await query<{revision:number;plan:unknown}[]>`SELECT revision,payload->'plan' AS plan FROM plans
    WHERE profile_id=${profileId} AND payload->>'kind'='assessment' ORDER BY revision DESC LIMIT 1`
  return record ? {revision:record.revision, plan:assessmentTrainingPlan.parse(record.plan)} : null
}

export async function coachingAssessmentFacts(query:typeof sql|Tx, profileId:string) {
  const [record] = await query<{facts:unknown}[]>`SELECT answers->'assessment'->'facts' AS facts
    FROM onboarding_states WHERE profile_id=${profileId} AND answers->'assessment'->>'combined'='true'`
  const facts = assessmentFacts.parse(record?.facts ?? {})
  return {goal:facts.trainingGoal,schedule:facts.trainingSchedule,experience:facts.trainingExperience,
    preferences:facts.trainingPreferences,limits:facts.trainingLimits}
}

export async function saveAssessmentTrainingPlan(tx:Tx, profileId:string, plan:AssessmentTrainingPlan) {
  const [last] = await tx<{revision:number}[]>`SELECT coalesce(max(revision),0)::int AS revision FROM plans WHERE profile_id=${profileId}`
  const revision = last.revision+1
  await tx`INSERT INTO plans(profile_id,revision,start_day,payload) VALUES (${profileId},${revision},${today()},
    ${asJson({kind:'assessment',plan})}::text::jsonb)`
  return {revision,plan}
}

export async function exerciseHistory(query:typeof sql|Tx, profileId:string, through:string, days:number):Promise<TrainingHistory[]> {
  const rows = await query<{ exercise:string; day:string; load:number; reps:number; reserve:number|null; sessionId:string; position:number }[]>`
    SELECT coalesce(e.label,s.label) AS exercise,s.day::text,t.load::float8,t.reps,t.reserve,s.id AS "sessionId",t.position
    FROM sessions s JOIN sets t ON t.session_id=s.id LEFT JOIN exercises e ON s.exercise_key=e.key
    WHERE s.profile_id=${profileId} AND s.day BETWEEN ${dayOffset(through,1-days)} AND ${through}
    ORDER BY s.day DESC,s.id,t.position`
  const history = new Map<string,TrainingHistory>()
  for (const {exercise,day,...set} of rows) {
    const key = day+':'+exerciseIdentity(exercise)
    const previous = history.get(key)
    if (previous) previous.sets.push(set)
    else history.set(key,{exercise,day,sets:[set]})
  }
  return [...history.values()]
}

export async function appendTrainingSets(tx:Tx, ctx:Context, day:string, sets:PerformedSet[]) {
  if (day > today()) throw new HttpError(422,'Sätze können für heutige oder frühere Tage erfasst werden.')
  for (const set of sets) {
    const label = set.exercise.normalize('NFKC').trim().replace(/\s+/g,' ')
    const key = exerciseIdentity(label)
    const open = await tx<{id:string;label:string;position:number}[]>`
      SELECT s.id,coalesce(e.label,s.label) AS label,coalesce(max(t.position),0)::int AS position
      FROM sessions s LEFT JOIN sets t ON t.session_id=s.id LEFT JOIN exercises e ON e.key=s.exercise_key
      WHERE s.profile_id=${ctx.active_profile_id} AND s.day=${day} AND s.completed_at IS NULL
      GROUP BY s.id,e.label ORDER BY s.id`
    const existing = open.find((session) => session.position < 50 && exerciseIdentity(session.label) === key)
    const [session] = existing ? [existing] : await tx<{ id:string }[]>`
      INSERT INTO sessions(profile_id,day,label,exercise_key) VALUES (${ctx.active_profile_id},${day},${label},
        (SELECT key FROM exercises WHERE lower(label)=${key} ORDER BY key LIMIT 1)) RETURNING id`
    await tx`INSERT INTO sets(session_id,position,load,reps,reserve)
      VALUES (${session.id},${(existing?.position ?? 0)+1},${set.load},${set.reps},${set.reserve ?? null})`
  }
  return {count:sets.length}
}

export async function updateLoggedSet(
  tx:Tx, profileId:string, sessionId:string, position:number, previous:Omit<PerformedSet,'exercise'>,
  values:Omit<PerformedSet,'exercise'>,
) {
  const [current] = await tx<{load:number;reps:number;reserve:number|null}[]>`
    SELECT t.load::float8,t.reps,t.reserve FROM sets t JOIN sessions s ON s.id=t.session_id
    WHERE s.profile_id=${profileId} AND s.id=${sessionId} AND t.position=${position}`
  if (!current) throw new HttpError(404,'Satz nicht gefunden.')
  if (current.load !== previous.load || current.reps !== previous.reps || current.reserve !== (previous.reserve ?? null)) {
    throw new HttpError(409,'Der Satz wurde inzwischen geändert. Lade die Tabelle erneut.')
  }
  await tx`UPDATE sets SET load=${values.load},reps=${values.reps},reserve=${values.reserve ?? null}
    WHERE session_id=${sessionId} AND position=${position}`
  return {ok:true}
}
