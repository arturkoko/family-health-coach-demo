import { z } from 'zod'
import { loadEnvConfig } from '@next/env'

async function main() {
  loadEnvConfig(process.cwd(),false)
  const { COACH_MODE,DATABASE_URL,BETTER_AUTH_URL,BETTER_AUTH_SECRET } = process.env
  if (COACH_MODE!=='production' || !DATABASE_URL || !BETTER_AUTH_URL?.startsWith('https:') || !BETTER_AUTH_SECRET) {
    throw Error('Haushaltseinrichtung erfordert die private Produktionskonfiguration.')
  }
  let inputText = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) inputText += chunk
  const input = z.object({ email:z.email(),password:z.string().min(20).max(128) }).parse(JSON.parse(inputText))
  const { sql,authSql } = await import('./db')
  const { createAuth } = await import('./auth')
  try {
    const [existing] = await sql<{id:string}[]>`SELECT id FROM auth_user WHERE email=${input.email}`
    const [other] = await sql`SELECT id FROM auth_user WHERE email<>${input.email} LIMIT 1`
    if (other) throw Error('Ein anderer Produktionshaushalt ist bereits eingerichtet.')
    const user = existing ?? (await createAuth(true).api.signUpEmail({
      body:{ name:'Familienhaushalt',email:input.email,password:input.password },
    })).user
    await sql.begin(async (tx)=>{
      const [house] = await tx`INSERT INTO households (auth_user_id) VALUES (${user.id})
        ON CONFLICT(auth_user_id) DO UPDATE SET auth_user_id=EXCLUDED.auth_user_id RETURNING id`
      await tx`INSERT INTO profiles (household_id,name,slot) VALUES
        (${house.id},'Profil A',1),(${house.id},'Profil B',2) ON CONFLICT (household_id,slot) DO NOTHING`
    })
    console.log('Produktionshaushalt ist eingerichtet.')
  } finally { await Promise.all([sql.end(),authSql.end()]) }
}

main().catch((error:unknown)=>{
  console.error('Die Haushaltseinrichtung ist fehlgeschlagen:',error instanceof Error ? error.name : 'unknown')
  process.exitCode=1
})
