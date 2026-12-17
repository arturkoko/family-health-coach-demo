import { z } from 'zod'
import { authorized, id, mutate } from '@/server/context'
import { sql } from '@/server/db'
import { calculateDay, effectiveGoals, readDashboard, rescore, saveGoals, today, trends } from '@/server/dashboard'
import { accept, propose } from '@/server/drafts'
import { asJson, endpoint, HttpError, reply, sameOrigin } from '@/server/http'
import { daySchema, goalsSchema, variance } from '@/domain/nutrition'
import { activeRecipes, bookMeal, changeMeal, importFixture, mealSchema, previewFixture, recipeDraft, recipeInput, recipeSuggestions } from '@/server/meals'
import { actorFromContext, coachText, estimateInput, estimateMeal } from '@/server/coach-adapter'
import { featureRead, featureWrite } from '@/server/features'
import { demoEveningTime,scheduleChecks } from '@/server/evenings'
import { workOnce } from '@/worker/run'
import { moveDemoClock } from '@/server/clock'

type Route = { params: Promise<{ path: string[] }> }
const habit = z.object({ kind: z.enum(['water','creatine']), day: daySchema, amount: z.number().positive().max(3000) })
const agreement = z.object({ revision: z.number().int().positive(), payload_hash: z.string().length(64) })
export function GET(request: Request, { params }: Route) {
  return endpoint(async () => {
    const ctx = await authorized()
    const { path } = await params
    const query = new URL(request.url).searchParams
    const day = daySchema.parse(query.get('date') ?? today())
    switch (path.join('/')) {
      case 'today':
      case 'household/comparison':
        return reply(await readDashboard(ctx, day, query.has('profile') ? id.parse(query.get('profile')) : undefined))
      case 'trends':
        return reply(await trends(ctx.active_profile_id, day, z.enum(['7','30','90']).transform(Number).parse(query.get('days') ?? '7')))
      case 'recipes': return reply(await activeRecipes(ctx.household_id,ctx.active_profile_id))
      case 'recipes/import':
        if (process.env.COACH_MODE !== 'demo') throw new HttpError(404,'Keine Rezeptquelle konfiguriert.')
        return reply(await previewFixture(ctx))
      case 'recipes/suggestions': return reply(await recipeSuggestions(ctx,day))
      case 'meals/shared': return reply(await sql`SELECT id,payload FROM meal_shares WHERE profile_id=${ctx.active_profile_id}
        AND declined_at IS NULL AND confirmed_meal_id IS NULL ORDER BY id`)
      case 'onboarding':
        return reply({
          state: (await sql`SELECT answers, revision FROM onboarding_states WHERE profile_id=${ctx.active_profile_id}`)[0] ?? { answers: {}, revision: 0 },
          previous: await effectiveGoals(sql, ctx.active_profile_id, day),
        })
      default: {
        const result = await featureRead(ctx,path,day)
        if (result !== undefined) return reply(result)
        throw new HttpError(404, 'Nicht gefunden.')
      }
    }
  })
}
export function POST(request: Request, route: Route) { return write(request,route) }
export function PATCH(request: Request, route: Route) { return write(request,route) }
export function PUT(request: Request, route: Route) { return write(request,route) }
export function DELETE(request: Request, route: Route) { return write(request,route) }

function write(request: Request, { params }: Route) {
  return endpoint(async () => {
    sameOrigin(request)
    const { path } = await params
    if (Number(request.headers.get('content-length')) > 1_600_000) throw new HttpError(413,'Die Anfrage ist zu groß.')
    const raw = await request.text()
    if (raw.length > 1_600_000) throw new HttpError(413,'Die Anfrage ist zu groß.')
    const body: unknown = JSON.parse(raw)
    const operation = path.join('/')
    if (operation==='demo/worker' && process.env.COACH_MODE==='demo') {
      const ctx = await authorized()
      if (z.object({evening:z.boolean().optional()}).parse(body).evening) {
        const time = demoEveningTime()
        await moveDemoClock(ctx.household_id,time)
        await scheduleChecks(time,ctx.household_id)
      }
      return reply({ processed:await workOnce() })
    }
    let estimate: Awaited<ReturnType<typeof estimateMeal>> = null
    let knownRecipe: { id:string;version_id:string } | undefined
    const goalRequest = operation === 'drafts' ? z.object({ kind:z.literal('goals'),payload:goalsSchema }).safeParse(body) : undefined
    let hermesGoal: z.infer<typeof goalsSchema> | undefined
    if (goalRequest?.success) {
      const ctx = await authorized()
      if (String(ctx.revision) !== request.headers.get('x-context-revision')) throw new HttpError(409,'Die aktive Person hat gewechselt.')
      const payload = goalRequest.data.payload
      const generated = await coachText({
        actor:await actorFromContext(ctx,payload.effective_from,crypto.randomUUID()),feature:'goals',text:payload.objective,context:payload,
      })
      if (generated?.kind === 'goals' && generated.payload.effective_from === payload.effective_from) hermesGoal=generated.payload
    }

    if (operation === 'meal-estimates') {
      const ctx = await authorized()
      if (String(ctx.revision) !== request.headers.get('x-context-revision')) throw new HttpError(409,'Die aktive Person hat gewechselt.')
      const input = estimateInput.parse(body)
      const key = z.string().min(8).max(100).parse(request.headers.get('idempotency-key'))
      knownRecipe=(await activeRecipes(ctx.household_id,ctx.active_profile_id)).find((recipe)=>
        recipe.payload.review.length===0 && recipe.payload.key===input.label.normalize('NFKC').toLowerCase().trim())
      if(!knownRecipe) estimate = await estimateMeal(ctx,input,key)
    }
    return reply(await mutate(request, operation, body, async (tx, ctx) => {
      if (operation === 'onboarding/answers') {
        const input = z.object({ revision: z.number().int().nonnegative(), field: z.enum(['objective','weight','horizon','priorTargets','food','experience','availability','equipment','reminders']), answer: z.string().trim().max(500) }).parse(body)
        const [current] = await tx`SELECT revision FROM onboarding_states WHERE profile_id=${ctx.active_profile_id}`
        if ((current?.revision ?? 0) !== input.revision) throw new HttpError(409, 'Die Antworten wurden inzwischen geändert. Lade das Gespräch neu.')
        const [updated] = await tx`INSERT INTO onboarding_states(profile_id,answers) VALUES (${ctx.active_profile_id},${asJson({ [input.field]: input.answer })}::text::jsonb)
          ON CONFLICT(profile_id) DO UPDATE SET answers=onboarding_states.answers || EXCLUDED.answers,revision=onboarding_states.revision+1 RETURNING answers,revision`
        return updated
      }
      if (operation === 'meals' && request.method === 'POST') return bookMeal(tx,ctx.active_profile_id,mealSchema.parse(body),'manual')
      if (path[0] === 'meals' && path[1] === 'shared' && path.length === 4) {
        const shareId = id.parse(path[2])
        const [share] = await tx`SELECT * FROM meal_shares WHERE id=${shareId} AND profile_id=${ctx.active_profile_id} FOR UPDATE`
        if (!share || share.declined_at) throw new HttpError(404,'Portion nicht gefunden.')
        if (share.confirmed_meal_id) return { id:share.confirmed_meal_id }
        if (path[3] === 'decline') { await tx`UPDATE meal_shares SET declined_at=now() WHERE id=${shareId}`; return { declined:true } }
        if (path[3] !== 'confirm') throw new HttpError(404,'Nicht gefunden.')
        const meal = await bookMeal(tx,ctx.active_profile_id,mealSchema.parse(share.payload),'shared-recipe',share.recipe_version_id)
        await tx`UPDATE meal_shares SET confirmed_meal_id=${meal.id} WHERE id=${shareId}`
        return meal
      }
      if (path[0] === 'meals' && path.length === 2 && ['PATCH','DELETE'].includes(request.method)) {
        const input = z.object({ revision:z.number().int().positive(), meal:mealSchema.optional() }).parse(body)
        if (request.method === 'PATCH' && !input.meal) throw new HttpError(422,'Änderung fehlt.')
        return changeMeal(tx,ctx.active_profile_id,id.parse(path[1]),input.revision,input.meal)
      }
      if (operation === 'recipes/import' && process.env.COACH_MODE === 'demo') return importFixture(tx,ctx)
      if (operation === 'recipes/favorite') {
        const input = z.object({ recipeId:id, favorite:z.boolean() }).parse(body)
        const [recipe] = await tx`SELECT id FROM recipes WHERE id=${input.recipeId} AND household_id=${ctx.household_id}`
        if (!recipe) throw new HttpError(404,'Rezept nicht gefunden.')
        if (input.favorite) await tx`INSERT INTO favorites VALUES (${ctx.active_profile_id},${recipe.id}) ON CONFLICT DO NOTHING`
        else await tx`DELETE FROM favorites WHERE profile_id=${ctx.active_profile_id} AND recipe_id=${recipe.id}`
        return { ok:true }
      }
      if (operation === 'meal-estimates') {
        if (knownRecipe) return { recipeVersion:knownRecipe.version_id }
        if (!estimate) return { fallback:true }
        return propose(tx,ctx,'meal',estimate)
      }
      if (operation === 'drafts') {
        const input = z.discriminatedUnion('kind',[
          z.object({ kind:z.literal('goals'),payload:goalsSchema }),
          z.object({ kind:z.literal('recipe'),payload:recipeInput }),
          z.object({ kind:z.literal('meal'),payload:mealSchema }),
        ]).parse(body)
        if (input.kind === 'recipe') return propose(tx,ctx,'recipe',await recipeDraft(tx,ctx,input.payload))
        if (input.kind === 'meal') return propose(tx,ctx,'meal',input.payload)
        const payload = hermesGoal ?? input.payload
        const draft = await propose(tx,ctx,input.kind,payload)
        return { ...draft, plausibility:variance(payload), previous:await effectiveGoals(tx,ctx.active_profile_id,payload.effective_from) }
      }
      if (path[0] === 'drafts' && path[2] === 'confirm') {
        return accept(tx, ctx, id.parse(path[1]), agreement.parse(body), async ({ kind, payload }) => {
          if (kind === 'meal') return bookMeal(tx,ctx.active_profile_id,mealSchema.parse(payload),'confirmed-estimate')
          if (kind === 'recipe') {
            const shared = z.object({ recipeVersion:id,parties:z.array(z.object({ profileId:id,meal:mealSchema })).min(1).max(2) }).parse(payload)
            const own = []
            for (const part of shared.parties) {
              if (part.profileId === ctx.active_profile_id) own.push(await bookMeal(tx,part.profileId,part.meal,'recipe',shared.recipeVersion))
              else await tx`INSERT INTO meal_shares(profile_id,draft_id,recipe_version_id,payload) VALUES
                (${part.profileId},${path[1]},${shared.recipeVersion},${asJson(part.meal)}::text::jsonb) ON CONFLICT DO NOTHING`
            }
            return { own, shares:shared.parties.length-own.length }
          }
          if (kind !== 'goals') throw new HttpError(422, 'Unbekannter Entwurf.')
          const goal = goalsSchema.parse(payload)
          if (variance(goal).exceeds && !goal.variance_reason) throw new HttpError(422, 'Korrigiere die Makros oder begründe die Abweichung im Entwurf.')
          return saveGoals(tx, ctx.active_profile_id, goal, path[1])
        })
      }
      if (operation === 'habits') {
        const { day, kind, amount } = habit.parse(body)
        const [entry] = await tx`INSERT INTO habit_entries(profile_id,day,kind,amount) VALUES (${ctx.active_profile_id},${day},${kind},${kind === 'water' ? amount : 1}) RETURNING id`
        return entry
      }
      if (path[0] === 'days' && path[2] === 'close') {
        const day = daySchema.parse(path[1])
        if (day > today()) throw new HttpError(422, 'Dieser Tag liegt in der Zukunft.')
        const card = await calculateDay(tx, ctx.active_profile_id, day)
        if (card.uncertain.length) throw new HttpError(422, 'Ergänze die offenen Mengen, bevor du den Tag abschließt.')
        await tx`INSERT INTO day_status VALUES (${ctx.active_profile_id},${day},true) ON CONFLICT (profile_id,day) DO UPDATE SET closed=true`
        return rescore(tx, ctx.active_profile_id, day)
      }
      const result = await featureWrite(tx,ctx,path,request.method,body)
      if (result !== undefined) return result
      throw new HttpError(404, 'Nicht gefunden.')
    }))
  })
}
