import { z } from 'zod'
import { metrics, missing, nutrition, totals, type Nutrition } from './nutrition'

export const ingredientSchema = z.object({
  name:z.string().min(1).max(120), amount:z.number().positive().nullable(), unit:z.string().max(20),
  preparation:z.enum(['roh','gegart','offen']), optional:z.boolean(), source:z.string().max(160).nullable(), nutrition,
})
export type Ingredient = z.infer<typeof ingredientSchema>
const food = (energy_kcal: number, protein_g: number, carbs_g: number, fat_g: number) => ({ energy_kcal,protein_g,carbs_g,fat_g })
export const demoFoods = {
  haferflocken:food(370,13,59,7), skyr:food(64,11,4,0.2), beeren:food(50,1,10,0.5),
  linsen:food(116,9,20,0.4), reis:food(130,2.7,28,0.3), paprika:food(31,1,6,0.3),
  tofu:food(145,16,2,8), olivenöl:food(884,0,0,100), kichererbsen:food(164,8.9,27.4,2.6),
} as const
const source = 'Synthetische Produktwerte · Demo'
export function scaled(nutrition: Nutrition, factor: number) {
  return Object.fromEntries(metrics.map((metric) => [metric, nutrition[metric] === null ? null : nutrition[metric]*factor])) as Nutrition
}
export function normalizeIngredient(name: string, rawAmount: string, unit: string, note: string): Ingredient {
  const cleaned = name.replace(/\s*\(optional\)\s*/ig,'').trim()
  const key = cleaned.toLowerCase() as keyof typeof demoFoods
  const factor = { g:1, kg:1000, mg:.001 }[unit.toLowerCase()]
  const number = Number(rawAmount.replace(',','.'))
  const amount = number > 0 && Number.isFinite(number) ? number : null
  const accepted = amount !== null && factor && Object.hasOwn(demoFoods,key)
  return { name:cleaned, amount, unit, optional:/optional/i.test(name+' '+note),
    preparation:/gegart/i.test(note) ? 'gegart' : /\broh\b/i.test(note) ? 'roh' : 'offen',
    source:accepted ? source : null, nutrition:accepted ? scaled(demoFoods[key],amount*factor/100) : missing }
}
export type Recipe = { key: string; title: string; portions: number | null; items: Ingredient[]; nutrition: Nutrition; review: string[] }
export function parseRecipes(markdown: string): Recipe[] {
  return markdown.replace(/\r/g,'').split(/^#{1,2}\s+/m).slice(1).flatMap((section) => {
    const [title,...lines] = section.trim().split('\n')
    const match = lines.join('\n').match(/(?:Portionen\s*[:=]\s*(\d+)|(\d+)\s+Portion(?:en)?\b)/i)
    const portionNumber = Number(match?.[1] ?? match?.[2])
    const portions = portionNumber > 0 ? portionNumber : null
    const items: Ingredient[] = []
    for (const line of lines) {
      if (line.trim().startsWith('|')) {
        const [name,amount,unit,note] = line.trim().slice(1,-1).split('|').map((field) => field.trim())
        if (!name || /^zutat|^[-: ]+$|^portion/i.test(name) || !amount) continue
        if (!unit) {
          const value = amount.match(/^([\d.,]+)\s*(\S+)/)
          items.push(normalizeIngredient(name,value?.[1] ?? '',value?.[2] ?? 'offen',note ?? ''))
        } else items.push(normalizeIngredient(name,amount,unit,note ?? ''))
      } else {
        const item = line.match(/^\s*[-*]\s+(?:(\d+(?:[.,]\d+)?)\s+([^\s]+)\s+)?(.+)$/)
        if (item) items.push(normalizeIngredient(item[3],item[1] ?? '',item[2] ?? 'offen',item[3]))
      }
    }
    if (!title || !items.length) return []
    const included = items.filter((item) => !item.optional)
    const review = [...(!portions ? ['Portionszahl fehlt'] : []),...items.filter((item) => !item.source).map((item) => 'Menge oder Nährwerte prüfen: '+item.name)]
    const batch = totals(included.map((item) => item.nutrition))
    for (const metric of metrics) if (included.some((item) => item.nutrition[metric] === null)) batch[metric] = null
    return [{ key:title.normalize('NFKC').toLowerCase().trim(),title,portions,items,review,nutrition:portions ? scaled(batch,1/portions) : missing }]
  })
}

export function rankRecipes<T extends { payload: Recipe; id: string }>(recipes: T[], remaining: Nutrition, exclude: string[], prefer: string[]) {
  return recipes.filter(({ payload }) => payload.review.length === 0 &&
    !payload.items.some((item) => exclude.some((word) => item.name.toLowerCase().includes(word.toLowerCase()))))
    .flatMap((recipe) => [.5,1,1.5,2].map((portions) => {
      const proposed = scaled(recipe.payload.nutrition,portions)
      const distance = metrics.reduce((sum,key) => {
        if (remaining[key] == null || proposed[key] == null) return sum
        return sum + Math.abs(remaining[key]-proposed[key])/Math.max(remaining[key],key === 'energy_kcal' ? 100 : 10)
      },0)
      const preferred = prefer.some((word) => recipe.payload.title.toLowerCase().includes(word.toLowerCase())
        || recipe.payload.items.some((item) => item.name.toLowerCase().includes(word.toLowerCase())))
      return { recipe, portions, nutrition:proposed, score:distance-(preferred ? .2 : 0), reason: 'Abgleich mit offener Energie und Makros'+(preferred ? ' · entspricht einer Vorliebe' : '') }
    })).sort((a,b) => a.score-b.score).filter((entry,index,ordered) => ordered.findIndex((other) => other.recipe.id === entry.recipe.id) === index).slice(0,3)
}
