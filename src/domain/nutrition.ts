import { z } from 'zod'

export const metrics = ['energy_kcal', 'protein_g', 'carbs_g', 'fat_g'] as const
export type Metric = typeof metrics[number]
export const names = { energy_kcal: 'Energie', protein_g: 'Protein', carbs_g: 'Kohlenhydrate', fat_g: 'Fett' }
export function unit(metric: Metric) { return metric === 'energy_kcal' ? 'kcal' : 'g' }
const amount = z.number().finite().min(0).max(100_000).nullable()
export const nutrition = z.object({ energy_kcal: amount, protein_g: amount, carbs_g: amount, fat_g: amount })
export type Nutrition = z.infer<typeof nutrition>
export const missing: Nutrition = { energy_kcal: null, protein_g: null, carbs_g: null, fat_g: null }
export const daySchema = z.iso.date()
const range = z.object({ min: amount, max: amount }).refine(({ min, max }) => min === null || max === null || min <= max, 'Die Untergrenze muss unter der Obergrenze liegen.')
export const goalsSchema = nutrition.extend({
  effective_from: daySchema,
  objective: z.string().trim().min(1).max(140),
  weight_target_kg: z.number().positive().max(500).nullable(),
  ranges: z.partialRecord(z.enum(metrics), range),
  variance_reason: z.string().trim().max(300).optional(),
})
export type Goals = z.infer<typeof goalsSchema>
export function macroEnergy({ protein_g, carbs_g, fat_g }: Nutrition) {
  return protein_g === null || carbs_g === null || fat_g === null ? null : 4 * protein_g + 4 * carbs_g + 9 * fat_g
}
export function variance(goals: Nutrition) {
  const derived = macroEnergy(goals)
  const target = goals.energy_kcal
  return { derived, exceeds: derived !== null && target !== null && Math.abs(derived - target) > target * 0.05 }
}
export function gramTargets(energy: number, shares: [number, number, number]) {
  if (shares.reduce((a,b) => a+b, 0) !== 100) throw Error('Die Anteile müssen zusammen 100 % ergeben.')
  return shares.map((share, index) => energy * share / 100 / (index === 2 ? 9 : 4))
}
type Range = { min: number | null; max: number | null }
export function metricStatus(amount: number | null, bounds: Range | undefined, complete: boolean, uncertain = false) {
  if (uncertain) return 'unvollständig'
  if (!bounds || (bounds.min === null && bounds.max === null)) return 'offen'
  if (amount === null) return 'unvollständig'
  if (bounds.max !== null && amount > bounds.max) return 'über Zielbereich'
  if (bounds.min === null || amount >= bounds.min) return 'erreicht'
  return complete ? 'unter Zielbereich' : 'noch offen'
}
export type TrainingStatus = 'geplant' | 'Bestätigung offen' | 'erledigt' | 'verschoben' | 'ausgelassen'
export type DayTraining = { id: string; label: string; status: TrainingStatus; due: boolean }
export function score(goals: Goals | null, total: Nutrition, complete: boolean, workouts: DayTraining[]) {
  const eligible = complete ? metrics.filter((key) => {
    const range = goals?.ranges[key]
    return range && (range.min !== null || range.max !== null) && total[key] !== null
  }) : []
  const completed = workouts.filter((workout) => workout.due && (workout.status === 'erledigt' || workout.status === 'ausgelassen'))
  return {
    achieved: eligible.filter((key) => metricStatus(total[key], goals?.ranges[key], true) === 'erreicht').length
      + completed.filter((workout) => workout.status === 'erledigt').length,
    eligible: eligible.length + completed.length,
    openTrainings: workouts.filter((workout) => workout.status === 'geplant' || workout.status === 'Bestätigung offen').length,
  }
}
export function totals(rows: Nutrition[]): Nutrition {
  return Object.fromEntries(metrics.map((key) => {
    const present = rows.flatMap((row) => row[key] === null ? [] : [row[key]])
    return [key, present.length ? present.reduce((a,b) => a+b, 0) : null]
  })) as Nutrition
}
export type DayCard = {
  day: string; profileId: string; version: string | null; goals: Goals | null;
  total: Nutrition; uncertain: Metric[]; complete: boolean;
  mealCount: number; trainings: DayTraining[]; score: ReturnType<typeof score>; revision: number; calculatedAt: string;
}
export function weekSummary(days: DayCard[]) {
  const targeted = days.filter((d) => d.goals?.energy_kcal != null)
  const budget = targeted.reduce((sum,d) => sum + d.goals!.energy_kcal!, 0)
  const logged = targeted.reduce((sum,d) => sum + (d.total.energy_kcal ?? 0), 0)
  const achieved = days.reduce((sum,d) => sum+d.score.achieved, 0)
  const eligible = days.reduce((sum,d) => sum+d.score.eligible, 0)
  const open = days.filter((d) => !d.complete).length
  const openTrainings = days.reduce((sum,d) => sum + d.score.openTrainings, 0)
  return { budget, logged, remaining: targeted.length ? budget - logged : null, targeted: targeted.length, achieved, eligible, open, openTrainings }
}
