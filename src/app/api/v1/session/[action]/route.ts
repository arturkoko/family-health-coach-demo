import { z } from 'zod'
import { id, lockedContext, startDevice } from '@/server/context'
import { endpoint, HttpError, reply, sameOrigin } from '@/server/http'

type Route = { params: Promise<{ action: string }> }

export function GET(_: Request, { params }: Route) {
  return endpoint(async () => {
    const { action } = await params
    if (action !== 'status') throw new HttpError(404, 'Nicht gefunden.')
    const { profiles, active } = await startDevice()
    const { active_profile_id, default_profile_id, revision } = active
    return reply({ profiles, active:{ active_profile_id,default_profile_id,revision }, demo:process.env.COACH_MODE === 'demo' })
  })
}

export function POST(request: Request, { params }: Route) {
  return endpoint(async () => {
    sameOrigin(request)
    const { action } = await params
    const input = z.object({ profileId: id, revision: z.number().int().positive().optional() }).parse(await request.json())
    if (action !== 'active-profile' && action !== 'device-default') throw new HttpError(404, 'Nicht gefunden.')
    return reply(await lockedContext(async (tx, ctx) => {
      if (input.revision !== ctx.revision) throw new HttpError(409, 'Der Gerätekontext wurde geändert.')
      const [profile] = await tx`SELECT id FROM profiles WHERE household_id = ${ctx.household_id} AND id = ${input.profileId}`
      if (!profile) throw new HttpError(404, 'Profil nicht gefunden.')
      if (action === 'device-default') {
        await tx`UPDATE devices SET default_profile_id = ${profile.id} WHERE id = ${ctx.device_id}`
      } else if (profile.id !== ctx.active_profile_id) {
        await tx`UPDATE session_contexts SET active_profile_id = ${profile.id}, revision = revision + 1 WHERE session_id = ${ctx.session_id}`
      }
      return { ok: true }
    }))
  })
}
