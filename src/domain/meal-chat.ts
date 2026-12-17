import { z } from 'zod'
import type { Nutrition } from './nutrition'

export const mealChatInput = z.object({
  day:z.iso.date(),
  text:z.string().trim().max(600),
  photo:z.string().max(1_500_000).optional(),
  conversation:z.uuid(),
  history:z.array(z.object({ text:z.string().max(600),question:z.string().min(1).max(200) })).max(3),
}).refine(({ text,photo }) => !!(text || photo), 'Beschreibe dein Essen oder wähle ein Foto.')

export type MealChatInput = z.infer<typeof mealChatInput>
export type MealChatResult =
  | { status:'question'; question:string }
  | { status:'booked'; id:string; revision:number; label:string; nutrition:Nutrition; lower:Nutrition; upper:Nutrition; notes:string }
  | { status:'unavailable' }
