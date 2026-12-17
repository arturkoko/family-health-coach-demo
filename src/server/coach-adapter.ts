import sharp from 'sharp'
import { z } from 'zod'
import { coachGateway, type Actor, type CoachRequest } from '@/adapters/hermes'
import { sql } from './db'
import type { Context } from './context'
import { digest, HttpError } from './http'

export const estimateInput = z.object({
  day:z.iso.date(), label:z.string().trim().min(1).max(140),
  image:z.string().max(1_500_000).optional(), consent:z.boolean().default(false), conversation:z.uuid().optional(),
})
export async function normalizePhoto(photo: string) {
  if (!/^data:image\/(?:jpeg|png|webp|heic|heif);base64,[A-Za-z0-9+/=]+$/.test(photo)) throw new HttpError(422,'Dieses Bildformat ist nicht verfügbar.')
  try {
    return await sharp(Buffer.from(photo.split(',')[1],'base64'),{ limitInputPixels:18_000_000 })
      .rotate().resize({ width:1280,height:1280,fit:'inside',withoutEnlargement:true }).jpeg({quality:79}).toBuffer()
  } catch { throw new HttpError(422,'Das Bild konnte nicht gelesen werden. Nutze JPEG, PNG oder Text.') }
}

export async function estimateMeal(ctx: Context, input: z.infer<typeof estimateInput>, requestKey: string) {
  if (input.image && !input.consent) throw new HttpError(403,'Bestätige die einmalige Bildfreigabe.')
  const image = input.image && await normalizePhoto(input.image) || undefined
  const actor = await actorFromContext(ctx,input.day,input.conversation ?? digest(ctx.session_id+':'+ctx.revision+':'+requestKey))
  const response = await coachGateway().invoke({ actor, feature:'meal',text:input.label,image })
  if (!response || response.kind !== 'meal') return null
  return { label:input.label, day:input.day, nutrition:response.payload.nutrition,
    lower:response.payload.lower,upper:response.payload.upper,notes:response.payload.assumption, question:response.payload.question }
}
export async function actorFromContext(ctx: Context, day: string, conversation: string): Promise<Actor> {
  const [profile] = await sql<{ slot:number }[]>`SELECT slot FROM profiles WHERE household_id=${ctx.household_id} AND id=${ctx.active_profile_id}`
  if (!profile) throw new HttpError(403,'Wer ist gerade aktiv: Profil A oder Profil B?')
  return { actor_profile_id:ctx.active_profile_id,household_id:ctx.household_id,
    conversation_id:conversation,context_revision:ctx.revision,day,slot:profile.slot,session_id:ctx.session_id }
}
export async function coachText(request: CoachRequest) { return coachGateway().invoke(request) }
