import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import { type DayCard } from './nutrition'

export const clockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
export const ruleInput = z.object({
  kind:z.enum(['weight','water','creatine','protein','training']),
  enabled:z.boolean(), weekdays:z.array(z.number().int().min(1).max(7)).min(1).max(7),
  start:clockTime,end:clockTime,restStart:clockTime,restEnd:clockTime,
  dailyLimit:z.number().int().min(1).max(3),channel:z.enum(['in-app','push','ha']),
}).refine((value)=>value.start<=value.end,'Das Zeitfenster muss am selben Tag enden.')
export type Rule = z.infer<typeof ruleInput>
export const reminderNames = { weight:'Wiegen',water:'Wasser',creatine:'Kreatin',protein:'Protein',training:'Training' }
export function atLocal(day:string, time:string, timezone:string) {
  return Temporal.PlainDateTime.from(day+'T'+time.slice(0,5)).toZonedDateTime(timezone,{disambiguation:'compatible'}).toInstant()
}
export function localClock(at:Temporal.Instant, timezone:string) { return at.toZonedDateTimeISO(timezone).toPlainTime().toString().slice(0,5) }
export function quietAt(time:string,start:string,end:string) {
  return start===end ? false : start<end ? time>=start && time<end : time>=start || time<end
}
export function eveningStep(card:Pick<DayCard,'mealCount'|'complete'|'uncertain'|'trainings'>,answers:Record<string,string>) {
  if (!answers.meal && (!card.complete || card.mealCount===0)) return {
    key:'meal',question:card.uncertain.length ? 'Bei einer Mahlzeit fehlen Mengen. Kannst du sie ergänzen?'
      : card.mealCount===0 ? 'Was hast du heute gegessen und getrunken? Du kannst es auch kurz diktieren.'
      : 'Eine Mahlzeit ist erfasst. Gab es danach noch etwas?',
  }
  if (!answers.training && card.trainings.some((item)=>item.status==='Bestätigung offen')) {
    return { key:'training',question:'Hast du dein Training erledigt, verschoben oder ausgelassen?' }
  }
  if (!answers.tomorrow) return { key:'tomorrow',question:'Was möchtest du morgen beibehalten oder anders machen?' }
  return { key:'review',question:'Möchtest du den Tagescheck bestätigen?' }
}
