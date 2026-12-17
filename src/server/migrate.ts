import { loadEnvConfig } from '@next/env'
import { migrate } from 'drizzle-orm/postgres-js/migrator'

async function main() {
  loadEnvConfig(process.cwd(), true)
  if (process.env.COACH_MODE !== 'demo' || !process.env.DATABASE_URL) {
    throw new Error('Diese Migrationen benötigen eine konfigurierte synthetische Demo-Datenbank.')
  }
  const { db, sql, authSql } = await import('./db')
  try {
    await migrate(db, { migrationsFolder: 'db/migrations' })
  } finally {
    await Promise.all([sql.end(), authSql.end()])
  }
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1 })
