import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { id, type Context } from './context'
import { sql, type Tx } from './db'
import { asJson, canonical, digest, HttpError } from './http'
import { daySchema, metrics, nutrition, type Nutrition } from '@/domain/nutrition'
import { ingredientSchema, parseRecipes, rankRecipes, scaled, type Recipe } from '@/domain/recipes'
import { calculateDay, rescore, today } from './dashboard'

const title = z.string().trim().min(1).max(140)
const portion = z.number().positive().max(20)
export const mealSchema = z.object({ label:title, day:daySchema, nutrition,
  items:z.array(ingredientSchema).max(40).optional(), source:z.string().max(160).optional(),
  lower:nutrition.optional(), upper:nutrition.optional(), notes:z.string().max(500).optional(),
})
export const recipeInput = z.object({ versionId:id, day:daySchema, portions:z.array(z.object({ profileId:id, servings:portion })).min(1).max(2) })
type Meal = z.infer<typeof mealSchema>
type RecipeRow = { id: string; version_id: string; payload: Recipe; content_hash: string; source: string; favorite: boolean }

export async function activeRecipes(householdId: string, profileId: string) {
  return sql<RecipeRow[]>`SELECT DISTINCT ON (r.id) r.id,v.id AS version_id,v.payload,v.content_hash,r.source,(f.recipe_id IS NOT NULL) AS favorite
    FROM recipes r JOIN recipe_versions v ON v.recipe_id=r.id LEFT JOIN favorites f ON f.recipe_id=r.id AND f.profile_id=${profileId}
    WHERE r.household_id=${householdId} ORDER BY r.id,v.ordinal DESC`
}
export async function previewFixture(ctx: Context) {
  const existing = await activeRecipes(ctx.household_id,ctx.active_profile_id)
  const recipes = parseRecipes(await readFile('tests/fixtures/recipes.md','utf8'))
  return recipes.map((recipe) => ({ ...recipe, changed: !existing.some((entry) => entry.payload.key === recipe.key && entry.content_hash === digest(canonical(recipe))),
    previous: existing.find((entry) => entry.payload.key === recipe.key)?.payload.nutrition }))
}
export async function importFixture(tx: Tx, ctx: Context) {
  const parsed = parseRecipes(await readFile('tests/fixtures/recipes.md','utf8'))
  let created = 0
  for (const recipe of parsed) {
    const [record] = await tx`INSERT INTO recipes(household_id,source,section_key)
      VALUES (${ctx.household_id},'Synthetischer Rezeptordner',${recipe.key}) ON CONFLICT(household_id,source,section_key) DO UPDATE SET section_key=EXCLUDED.section_key RETURNING id`
    const [version] = await tx`INSERT INTO recipe_versions(recipe_id,content_hash,payload) VALUES
      (${record.id},${digest(canonical(recipe))},${asJson(recipe)}::text::jsonb) ON CONFLICT DO NOTHING RETURNING id`
    if (version) {
      created++
      for (const [index,item] of recipe.items.entries()) await tx`INSERT INTO ingredients VALUES (${version.id},${index},${asJson(item)}::text::jsonb)`
    }
  }
  return { created }
}
export async function recipeSuggestions(ctx: Context, date: string) {
  const candidates = await activeRecipes(ctx.household_id,ctx.active_profile_id)
  const card = await calculateDay(sql,ctx.active_profile_id,date)
  const [preferences] = await sql`SELECT answers->>'food' AS food FROM onboarding_states WHERE profile_id=${ctx.active_profile_id}`
  const lines = String(preferences?.food ?? '').split(/[\n,;]/).map((line) => line.trim())
  const exclude = lines.filter((line) => /^ohne\s+/i.test(line)).map((line) => line.replace(/^ohne\s+/i,''))
  const prefer = lines.filter((line) => /^gern\s+/i.test(line)).map((line) => line.replace(/^gern\s+/i,''))
  const rest = Object.fromEntries(metrics.map((key) => [key,card.goals?.[key] == null ? null : card.goals[key]-(card.total[key] ?? 0)])) as Nutrition
  return rankRecipes(candidates,rest,exclude,prefer)
}

export async function touchMealDay(tx: Tx, profileId: string, day: string) {
  await tx`UPDATE day_status SET closed=false WHERE profile_id=${profileId} AND day=${day} AND closed`
  await rescore(tx,profileId,day)
}
export async function bookMeal(tx: Tx, profileId: string, meal: Meal, origin: string, recipeVersion?: string) {
  if (meal.day > today()) throw new HttpError(422,'Mahlzeiten können für heutige oder frühere Tage erfasst werden.')
  const [row] = await tx`INSERT INTO meals (profile_id,day,label,payload) VALUES
    (${profileId},${meal.day},${meal.label},${asJson({ ...meal, origin, recipeVersion })}::text::jsonb) RETURNING id,revision`
  for (const [position,item] of (meal.items ?? []).entries()) {
    await tx`INSERT INTO meal_items VALUES (${row.id},${position},${asJson(item)}::text::jsonb)`
  }
  await touchMealDay(tx,profileId,meal.day)
  return row
}
export async function changeMeal(tx: Tx, profileId: string, mealId: string, revision: number, change?: Meal) {
  const [previous] = await tx`SELECT day::text,payload,revision FROM meals
    WHERE id=${mealId} AND profile_id=${profileId} AND canceled_at IS NULL FOR UPDATE`
  if (!previous) throw new HttpError(404,'Mahlzeit nicht gefunden.')
  if (revision !== previous.revision) throw new HttpError(409,'Diese Mahlzeit wurde inzwischen geändert.')
  if (change) {
    if (change.day > today()) throw new HttpError(422,'Mahlzeiten können für heutige oder frühere Tage erfasst werden.')
    await tx`UPDATE meals SET day=${change.day},label=${change.label},payload=${asJson({ ...previous.payload, ...change })}::text::jsonb,
      revision=revision+1 WHERE id=${mealId}`
  } else {
    await tx`UPDATE meals SET canceled_at=now(),revision=revision+1 WHERE id=${mealId}`
  }
  await touchMealDay(tx,profileId,previous.day)
  if (change && change.day !== previous.day) await touchMealDay(tx,profileId,change.day)
  return { id:mealId, revision:revision+1 }
}
export async function recipeDraft(tx: Tx, ctx: Context, input: z.infer<typeof recipeInput>) {
  const [recipe] = await tx<{ payload: Recipe }[]>`SELECT v.payload FROM recipe_versions v JOIN recipes r ON r.id=v.recipe_id
    WHERE r.household_id=${ctx.household_id} AND v.id=${input.versionId}`
  if (!recipe || recipe.payload.review.length) throw new HttpError(422,'Wähle ein Rezept mit geprüften Mengen.')
  if (new Set(input.portions.map((part) => part.profileId)).size !== input.portions.length) throw new HttpError(422,'Wähle jede Person einmal.')
  const parties = []
  for (const part of input.portions) {
    const [target] = await tx`SELECT name FROM profiles WHERE household_id=${ctx.household_id} AND id=${part.profileId}`
    if (!target) throw new HttpError(404,'Profil nicht gefunden.')
    const meal = { label:recipe.payload.title, day:input.day, nutrition:scaled(recipe.payload.nutrition,part.servings), source:'Rezeptkatalog',
      items:recipe.payload.items.filter((item) => !item.optional).map((item) => ({ ...item,
        amount:item.amount === null ? null : item.amount*part.servings/recipe.payload.portions!,
        nutrition:scaled(item.nutrition,part.servings/recipe.payload.portions!),
      })) }
    parties.push({ profileId:part.profileId, name:target.name, servings:part.servings, meal })
  }
  return { recipeVersion:input.versionId, parties }
}
