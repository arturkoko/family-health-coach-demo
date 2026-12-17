import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { describe, it, expect } from 'vitest'

const database = process.env.DATABASE_URL
describe.skipIf(!database)('Health-Migration mit PostgreSQL', () => {
  async function inSchema(check: (conn: ReturnType<typeof postgres>, migration: string, schema: string) => Promise<void>) {
    const conn = postgres(database!,{ max:1, onnotice:() => {} })
    const schema = 'test_'+randomUUID().replaceAll('-','')
    try {
      await conn`CREATE SCHEMA ${conn(schema)}`
      await conn`SET search_path TO ${conn(schema)},public`
      await conn.unsafe(await readFile('db/migrations/0000_legacy_fixture.sql','utf8')).simple()
      const migration = await readFile('db/migrations/0001_household.sql','utf8')
      await check(conn,migration,schema)
    } finally { await conn`DROP SCHEMA IF EXISTS ${conn(schema)} CASCADE`; await conn.end() }
  }
  it('übernimmt einen leeren Sync-Start ohne erfolgreiche Synchronisierung', async () => {
    await inSchema(async (conn,migration,schema) => {
      await conn.begin((tx) => tx.unsafe(migration).simple())
      expect(await conn`SELECT * FROM health_sync_status`).toHaveLength(0)
      const keys = await conn`SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema=${schema}
        AND table_name='workouts' AND constraint_type='PRIMARY KEY'`
      expect(keys).toHaveLength(1)
    })
  })
  it('stoppt bei unerwarteten Daten und erhält das alte Schema samt Daten', async () => {
    await inSchema(async (conn,migration) => {
      await conn`INSERT INTO health_daily_rollups (day,steps) VALUES ('2027-01-01',42)`
      await expect(conn.begin((tx) => tx.unsafe(migration).simple())).rejects.toThrow('explicit, verified profile assignment')
      expect(await conn`SELECT steps::int AS steps FROM health_daily_rollups`).toEqual([{ steps:42 }])
      expect(await conn`SELECT singleton FROM health_sync_status`).toEqual([{ singleton:true }])
    })
  })
})
