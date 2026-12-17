import { randomBytes } from 'node:crypto'
import { cookies, headers } from 'next/headers'
import { z } from 'zod'
import { sql, type Tx } from './db'
import { asJson, canonical, digest, HttpError } from './http'

const deviceCookie = 'coach_device'
export const id = z.uuid()
export type Profile = { id: string; name: string; slot: number; timezone: string }
export type Context = {
  session_id: string; household_id: string; device_id: string; active_profile_id: string; revision: number; default_profile_id: string
}

export function tailnetPreflight(requestHeaders: Pick<Headers, 'get' | 'has'>) {
  if (process.env.COACH_MODE === 'demo') return
  const url = process.env.BETTER_AUTH_URL
  if (process.env.COACH_MODE !== 'production' || !url?.startsWith('https:') ||
      requestHeaders.get('host') !== new URL(url).host ||
      !requestHeaders.get('tailscale-user-login') || requestHeaders.has('tailscale-funnel-request')) {
    throw new HttpError(403, 'Öffne den Family Health Coach über die private Tailscale-Adresse.')
  }
}

async function tailnetDevice() {
  tailnetPreflight(await headers())
  const token = (await cookies()).get(deviceCookie)?.value
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined
  const [device] = await sql<{ id:string; household_id:string; default_profile_id:string }[]>`SELECT id,household_id,default_profile_id
    FROM devices WHERE token_hash=${digest(token)} AND revoked_at IS NULL`
  return device
}

function deviceSession(deviceId: string) { return 'tailnet:' + deviceId }

export async function context(sessionId: string): Promise<Context | undefined> {
  const [record] = await sql<Context[]>`SELECT c.*, d.default_profile_id FROM session_contexts c
    JOIN devices d ON d.id = c.device_id AND d.revoked_at IS NULL
    JOIN auth_session a ON a.id = c.session_id AND a.expires_at > now() WHERE c.session_id = ${sessionId}`
  return record
}

export async function startDevice() {
  const known = await tailnetDevice()
  const houses = await sql<{ id:string; auth_user_id:string }[]>`SELECT id,auth_user_id FROM households LIMIT 2`
  if (houses.length !== 1) throw new HttpError(503, 'Der Haushalt ist gerade nicht verfügbar.')
  const [house] = houses
  const profiles = await sql<Profile[]>`SELECT id,name,slot,timezone FROM profiles WHERE household_id=${house.id} ORDER BY slot`
  if (!profiles[0]) throw new HttpError(503, 'Es wurden noch keine Haushaltsprofile eingerichtet.')
  const existing = known?.household_id === house.id ? known : undefined
  const current = existing && await context(deviceSession(existing.id))
  if (current) return { profiles, active:current }
  const token = randomBytes(32).toString('base64url')
  const sessionId = await sql.begin(async (tx) => {
    const device = existing ?? (await tx`INSERT INTO devices (household_id,token_hash,default_profile_id)
      VALUES (${house.id},${digest(token)},${profiles[0].id}) RETURNING id,default_profile_id`)[0]
    const sessionId = deviceSession(device.id)
    await tx`INSERT INTO auth_session(id,token,user_id,expires_at)
      VALUES (${sessionId},${randomBytes(32).toString('base64url')},${house.auth_user_id},now()+interval '365 days')
      ON CONFLICT(id) DO UPDATE SET expires_at=EXCLUDED.expires_at`
    await tx`INSERT INTO session_contexts(session_id,household_id,device_id,active_profile_id)
      VALUES (${sessionId},${house.id},${device.id},${device.default_profile_id}) ON CONFLICT DO NOTHING`
    return sessionId
  })
  if (!existing) (await cookies()).set(deviceCookie, token, { httpOnly:true, sameSite:'strict',
    secure:process.env.BETTER_AUTH_URL?.startsWith('https:') ?? false, path:'/', maxAge:60*60*24*365 })
  const active = await context(sessionId)
  if (!active) throw new HttpError(409, 'Lade den Gerätekontext erneut.')
  return { profiles, active }
}

async function authorizedSession() {
  const device = await tailnetDevice()
  if (!device) throw new HttpError(401, 'Öffne zuerst die Startseite, um das Gerät zuzuordnen.')
  return deviceSession(device.id)
}

export async function authorized() {
  const ctx = await context(await authorizedSession())
  if (!ctx) throw new HttpError(401, 'Lade die Startseite, um den Gerätekontext zu erneuern.')
  return ctx
}

export async function lockedContext<T>(work: (tx: Tx, ctx: Context) => Promise<T>) {
  const sessionId = await authorizedSession()
  return sql.begin(async (tx) => {
    const [ctx] = await tx<Context[]>`SELECT c.*,d.default_profile_id FROM session_contexts c
      JOIN devices d ON d.id=c.device_id AND d.revoked_at IS NULL
      JOIN auth_session a ON a.id=c.session_id AND a.expires_at>now()
      WHERE c.session_id=${sessionId} FOR UPDATE OF c,d`
    if (!ctx) throw new HttpError(401, 'Lade die Startseite, um den Gerätekontext zu erneuern.')
    return work(tx,ctx)
  })
}

export async function mutate<T>(request: Request, operation: string, body: unknown, work: (tx: Tx, ctx: Context) => Promise<T>) {
  const revision = z.coerce.number().int().positive().parse(request.headers.get('x-context-revision'))
  const key = z.string().min(8).max(100).parse(request.headers.get('idempotency-key'))
  return lockedContext(async (tx, ctx) => {
    if (ctx.revision !== revision) throw new HttpError(409, 'Die aktive Person hat gewechselt. Öffne den Vorgang erneut.')
    await tx`SELECT id FROM households WHERE id = ${ctx.household_id} FOR UPDATE`
    await tx`SELECT id FROM profiles WHERE household_id = ${ctx.household_id} ORDER BY id FOR UPDATE`
    const hash = digest(canonical(body))
    const [previous] = await tx`SELECT hash, result FROM idempotency
      WHERE profile_id = ${ctx.active_profile_id} AND operation = ${operation} AND key = ${key}`
    if (previous) {
      if (previous.hash !== hash) throw new HttpError(409, 'Diese Anfrage wurde mit anderen Angaben bereits ausgeführt.')
      return previous.result as T
    }
    const result = await work(tx, ctx)
    await tx`INSERT INTO idempotency (profile_id, operation, key, hash, result)
      VALUES (${ctx.active_profile_id}, ${operation}, ${key}, ${hash}, ${asJson(result)}::text::jsonb)`
    return result
  })
}
