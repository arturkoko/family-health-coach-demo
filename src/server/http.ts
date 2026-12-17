import { createHash } from 'node:crypto'
import { z } from 'zod'

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}
export function digest(value: string) { return createHash('sha256').update(value).digest('hex') }
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}
export function asJson(value: unknown) { return JSON.stringify(value) }
export function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })
}
export async function endpoint(work: () => Promise<Response>) {
  try { return await work() }
  catch (error) {
    if (error instanceof HttpError) return reply({ error: error.message }, error.status)
    if (error instanceof z.ZodError) return reply({ error: error.issues[0]?.message ?? 'Ungültige Eingabe.' }, 422)
    if (error instanceof SyntaxError) return reply({ error: 'Ungültige Anfrage.' }, 400)
    console.error('Coach endpoint failed', error instanceof Error ? error.name : 'unknown')
    return reply({ error: 'Das Speichern oder Abrufen ist gerade fehlgeschlagen.' }, 500)
  }
}
export function sameOrigin(request: Request) {
  const origin = request.headers.get('origin')
  const expected = new URL(process.env.BETTER_AUTH_URL || request.url).origin
  const localAlias = origin && /^http:\/\/(localhost|127\.0\.0\.1):3000$/.test(origin) && /^http:\/\/(localhost|127\.0\.0\.1):3000$/.test(expected)
  if (origin && origin !== expected && !localAlias) throw new HttpError(403, 'Diese Anfrage stammt von einer anderen Seite.')
}
