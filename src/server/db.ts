import postgres, { type TransactionSql } from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'

const globalDb = globalThis as typeof globalThis & { coachSql?: ReturnType<typeof postgres>; coachAuthSql?: ReturnType<typeof postgres> }

if (process.env.COACH_MODE === 'production' && !process.env.DATABASE_URL) throw Error('DATABASE_URL is required in production.')
const url = process.env.DATABASE_URL || 'postgresql://coach:coach@127.0.0.1:55432/health_data'
export const sql = globalDb.coachSql ?? postgres(url, { max: 8 })
export const authSql = globalDb.coachAuthSql ?? postgres(url, { max: 3 })
if (process.env.NODE_ENV !== 'production') { globalDb.coachSql = sql; globalDb.coachAuthSql = authSql }
// Drizzle installs its own SQL date and JSON serializers on its client.
export const db = drizzle(authSql)
export type Tx = TransactionSql
