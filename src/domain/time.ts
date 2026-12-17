import { Temporal } from '@js-temporal/polyfill'

export const zone = 'Europe/Berlin'
export function instant() {
  return process.env.COACH_MODE === 'demo' && process.env.DEMO_NOW
    ? Temporal.Instant.from(process.env.DEMO_NOW) : Temporal.Now.instant()
}
export function localDay(at: string = instant().toString(), timezone = zone) {
  return Temporal.Instant.from(at).toZonedDateTimeISO(timezone).toPlainDate().toString()
}
export function dayOffset(day: string, days: number) {
  return Temporal.PlainDate.from(day).add({ days }).toString()
}
export function weekDays(day: string) {
  const monday = Temporal.PlainDate.from(day).subtract({ days: Temporal.PlainDate.from(day).dayOfWeek - 1 })
  return Array.from({ length: 7 }, (_, index) => monday.add({ days: index }).toString())
}
