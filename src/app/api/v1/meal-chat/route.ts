import { z } from 'zod'
import { mealChatInput, type MealChatResult } from '@/domain/meal-chat'
import { metrics } from '@/domain/nutrition'
import { authorized, mutate } from '@/server/context'
import { actorFromContext, coachText, normalizePhoto } from '@/server/coach-adapter'
import { today } from '@/server/dashboard'
import { sql } from '@/server/db'
import { canonical, digest, endpoint, HttpError, reply, sameOrigin } from '@/server/http'
import { bookMeal, mealSchema } from '@/server/meals'

export function POST(request:Request) {
  return endpoint(async () => {
    sameOrigin(request)
    const ctx = await authorized()
    if (String(ctx.revision) !== request.headers.get('x-context-revision')) throw new HttpError(409,'Die aktive Person hat gewechselt.')
    const key = z.string().min(8).max(100).parse(request.headers.get('idempotency-key'))
    if (Number(request.headers.get('content-length')) > 1_600_000) throw new HttpError(413,'Die Anfrage ist zu groß.')
    const raw = await request.text()
    if (raw.length > 1_600_000) throw new HttpError(413,'Die Anfrage ist zu groß.')
    const input = mealChatInput.parse(JSON.parse(raw))
    if (input.day > today()) throw new HttpError(422,'Mahlzeiten können für heutige oder frühere Tage erfasst werden.')
    const [existing] = await sql<{ hash:string; result:MealChatResult }[]>`SELECT hash,result FROM idempotency
      WHERE profile_id=${ctx.active_profile_id} AND operation='meal-chat' AND key=${key}`
    if (existing) {
      if (existing.hash !== digest(canonical(input))) throw new HttpError(409,'Diese Anfrage wurde mit anderen Angaben bereits ausgeführt.')
      return reply(existing.result)
    }
    const image = input.photo ? await normalizePhoto(input.photo) : undefined
    const actor = await actorFromContext(ctx,input.day,digest(ctx.session_id+':'+ctx.revision+':'+input.conversation))
    const answer = await coachText({ actor, feature:'meal', text:input.text, image, context:{ history:input.history } })
    if (!answer || answer.kind !== 'meal') return reply({ status:'unavailable' } satisfies MealChatResult)
    const { nutrition,lower,upper,question,assumption,label } = answer.payload
    if (!question && metrics.some((metric) => {
      const low = lower[metric], high = upper[metric], value = nutrition[metric]
      return low === null || high === null || value === null || low > value || value > high
    })) return reply({ status:'unavailable' } satisfies MealChatResult)

    return reply(await mutate<MealChatResult>(request,'meal-chat',input,async (tx,active) => {
      if (question) return { status:'question',question }
      const meal = mealSchema.parse({ label:label ?? (input.text.slice(0,140) || 'Foto-Mahlzeit'), day:input.day,
        nutrition,lower,upper,notes:assumption,source:'Hermes' })
      const entry = await bookMeal(tx,active.active_profile_id,meal,'hermes-chat')
      return { status:'booked', id:entry.id, revision:entry.revision, label:meal.label,nutrition,lower,upper,notes:assumption }
    }))
  })
}
