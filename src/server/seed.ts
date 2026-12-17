import { loadEnvConfig } from '@next/env'

async function seed() {
  loadEnvConfig(process.cwd(), true)
  const { COACH_MODE, DATABASE_URL, DEMO_EMAIL, DEMO_PASSWORD } = process.env
  if (COACH_MODE !== 'demo' || !DATABASE_URL || !DEMO_EMAIL?.endsWith('@example.invalid') || !DEMO_PASSWORD) {
    throw new Error('Demo-Seeding braucht COACH_MODE=demo, eine Demo-Datenbank und eine Adresse unter example.invalid.')
  }
  const { createAuth } = await import('./auth')
  const { sql, authSql } = await import('./db')
  try {
    const [existing] = await sql`SELECT id FROM auth_user WHERE email = ${DEMO_EMAIL}`
    const user = existing ?? (await createAuth(true).api.signUpEmail({
      body: { name: 'Demo-Haushalt', email: DEMO_EMAIL, password: DEMO_PASSWORD },
    })).user
    await sql.begin(async (tx) => {
      await tx`INSERT INTO households (auth_user_id) VALUES (${user.id}) ON CONFLICT DO NOTHING`
      const [household] = await tx`SELECT id FROM households WHERE auth_user_id = ${user.id}`
      await tx`INSERT INTO profiles (household_id, name, slot) VALUES (${household.id}, 'Profil A', 1), (${household.id}, 'Profil B', 2)
        ON CONFLICT (household_id, slot) DO NOTHING`
    })
    if (process.env.DEMO_SEED_HISTORY !== 'false') {
      const { seedHistory } = await import('./seed-history')
      await seedHistory(user.id)
    }
    console.log('Synthetischer Haushalt ist bereit.')
  } finally {
    await Promise.all([sql.end(), authSql.end()])
  }
}

seed().catch((error: unknown) => { console.error(error); process.exitCode = 1 })
