import type { Temporal } from '@js-temporal/polyfill'
import { instant } from '@/domain/time'
import { sql,type Tx } from './db'

export async function effectiveNow(query:typeof sql|Tx,profileId:string) {
  if(process.env.COACH_MODE==='demo') {
    const [clock]=await query<{now_at:Date}[]>`SELECT c.now_at FROM demo_clocks c JOIN profiles p ON p.household_id=c.household_id WHERE p.id=${profileId}`
    if(clock)return clock.now_at.getTime()
  }
  return instant().epochMilliseconds
}
export async function moveDemoClock(household:string,to:Temporal.Instant) {
  if(process.env.COACH_MODE!=='demo')return
  await sql`INSERT INTO demo_clocks VALUES (${household},${to.toString()}) ON CONFLICT(household_id) DO UPDATE SET now_at=EXCLUDED.now_at`
}
