import { sql, type Tx } from './db'
import { asJson, canonical, HttpError } from './http'
import { type Context } from './context'
import { type DayCard, type DayTraining, type Goals, type Nutrition, metrics, score, totals, weekSummary } from '@/domain/nutrition'
import { dayOffset, instant, localDay, weekDays } from '@/domain/time'
import { dayTraining } from './training'

export async function effectiveGoals(query: typeof sql | Tx, profileId: string, day: string) {
  const [version] = await query<{ id: string; payload: Goals }[]>`SELECT id, payload FROM goal_versions
     WHERE profile_id = ${profileId} AND effective_from <= ${day} ORDER BY effective_from DESC, ordinal DESC LIMIT 1`
  return version
}
export async function calculateDay(query: typeof sql | Tx, profileId: string, day: string) {
  const trainings: DayTraining[] = await dayTraining(query,profileId,day)
  const version = await effectiveGoals(query, profileId, day)
  const mealRows = await query<{ payload: { nutrition: Nutrition } }[]>`SELECT payload FROM meals
    WHERE profile_id = ${profileId} AND day = ${day} AND canceled_at IS NULL`
  const [state] = await query<{ closed: boolean }[]>`SELECT closed FROM day_status WHERE profile_id = ${profileId} AND day = ${day}`
  const nutrition = mealRows.map((row) => row.payload.nutrition)
  const uncertain = metrics.filter((metric) => nutrition.some((value) => value[metric] === null))
  const complete = !!state?.closed && uncertain.length === 0
  const total = totals(nutrition)
  const goals = version?.payload ?? null
  return { day, profileId, version: version?.id ?? null, goals, total, uncertain, complete, mealCount: mealRows.length,
    trainings, score: score(goals, total, complete, trainings) }
}
export async function rescore(tx: Tx, profileId: string, day: string) {
  const payload = await calculateDay(tx, profileId, day)
  const [written] = await tx<{ revision: number; calculated_at: Date }[]>`INSERT INTO daily_scorecards (profile_id, day, goal_version_id, payload)
    VALUES (${profileId}, ${day}, ${payload.version}, ${asJson(payload)}::text::jsonb)
    ON CONFLICT (profile_id, day) DO UPDATE SET goal_version_id = EXCLUDED.goal_version_id, payload = EXCLUDED.payload,
    revision = daily_scorecards.revision + 1, calculated_at = now() RETURNING revision, calculated_at`
  return { ...payload, revision: written.revision, calculatedAt: written.calculated_at.toISOString() }
}
async function persistedDay(tx: Tx, profileId: string, day: string): Promise<DayCard> {
  const [found] = await tx<{ payload: Omit<DayCard, 'revision' | 'calculatedAt'>; revision: number; calculated_at: Date }[]>
    `SELECT payload, revision, calculated_at FROM daily_scorecards WHERE profile_id = ${profileId} AND day = ${day}`
  if (found && canonical(found.payload.trainings)===canonical(await dayTraining(tx,profileId,day))) return { ...found.payload, revision: found.revision, calculatedAt: found.calculated_at.toISOString() }
  return rescore(tx, profileId, day)
}
export async function readDashboard(ctx: Context, day: string, viewing?: string) {
  return sql.begin(async (tx) => {
    await tx`SELECT id FROM households WHERE id = ${ctx.household_id} FOR UPDATE`
    const profiles = await tx<{ id: string; name: string; slot: number }[]>`SELECT id, name, slot FROM profiles WHERE household_id = ${ctx.household_id} ORDER BY id FOR UPDATE`
    const viewId = viewing ?? ctx.active_profile_id
    if (!profiles.some((p) => p.id === viewId)) throw new HttpError(404, 'Profil nicht gefunden.')
    const windows = weekDays(day)
    const cards = []
    for (const profile of [...profiles].sort((a,b) => a.slot-b.slot)) {
      const days = []
      for (const date of windows) days.push(await persistedDay(tx, profile.id, date))
      cards.push({ ...profile, today: days.find((d) => d.day === day)!, days, week: weekSummary(days) })
    }
    const meals = await tx<{ id: string; label: string; revision: number; payload: { nutrition: Nutrition } }[]>
      `SELECT id, label, revision, payload FROM meals WHERE profile_id = ${viewId} AND day = ${day} AND canceled_at IS NULL ORDER BY created_at, id`
    const [habits] = await tx`SELECT coalesce(sum(amount) FILTER (WHERE kind = 'water'),0)::float8 AS water,
      count(*) FILTER (WHERE kind = 'creatine')::int AS creatine FROM habit_entries WHERE profile_id = ${viewId} AND day = ${day}`
    const [activity] = await tx`SELECT steps::float8, active_energy::float8 FROM health_daily_rollups WHERE profile_id = ${viewId} AND day = ${day}`
    const sources = await tx`SELECT c.source, s.last_success_at, s.data_through::text FROM connections c
      LEFT JOIN health_sync_status s ON s.connection_id = c.id WHERE c.profile_id = ${viewId} AND c.revoked_at IS NULL`
    return { day, viewId, cards, meals, habits, activity: activity ?? null, sources }
  })
}
export async function trends(profileId: string, through: string, days: number) {
  const from = dayOffset(through, 1-days)
  const rows = await sql<{ day: string; metric: string; value: number; measured_at: Date; source: string; last_success_at: Date | null }[]>`
    SELECT DISTINCT ON (w.metric, (w.measured_at AT TIME ZONE p.timezone)::date)
      (w.measured_at AT TIME ZONE p.timezone)::date::text AS day, w.metric, w.value::float8, w.measured_at,
      c.source, s.last_success_at
    FROM weigh_ins w JOIN profiles p ON p.id=w.profile_id JOIN connections c ON c.id=w.connection_id
    LEFT JOIN health_sync_status s ON s.connection_id=c.id WHERE w.profile_id=${profileId}
      AND (w.measured_at AT TIME ZONE p.timezone)::date BETWEEN ${dayOffset(from,-6)} AND ${through}
    ORDER BY w.metric, (w.measured_at AT TIME ZONE p.timezone)::date, w.measured_at DESC, w.measurement_id DESC, w.connection_id`
  return rows.filter((row) => row.day >= from).map((row) => {
    const window = rows.filter((other) => other.metric === row.metric && other.day >= dayOffset(row.day,-6) && other.day <= row.day)
    return { ...row, average: window.reduce((sum, point) => sum+point.value, 0) / window.length, count: window.length }
  })
}
export async function saveGoals(tx: Tx, profileId: string, goal: Goals, draftId?: string) {
  const [version] = await tx<{ id: string }[]>`INSERT INTO goal_versions (profile_id, effective_from, payload, draft_id)
    VALUES (${profileId}, ${goal.effective_from}, ${asJson(goal)}::text::jsonb, ${draftId ?? null}) RETURNING id`
  for (const metric of metrics) {
    const range = goal.ranges[metric]
    if (range) await tx`INSERT INTO goal_ranges VALUES (${version.id}, ${metric}, ${range.min}, ${range.max})`
  }
  const touched = await tx<{ day: string }[]>`SELECT day::text FROM daily_scorecards WHERE profile_id = ${profileId} AND day >= ${goal.effective_from}`
  for (const { day } of touched) await rescore(tx, profileId, day)
  return version
}
export function today() { return localDay(instant().toString()) }
