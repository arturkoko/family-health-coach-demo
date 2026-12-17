import { loadEnvConfig } from '@next/env'

async function main() {
  loadEnvConfig(process.cwd(),true)
  const { workerCycle } = await import('./run')
  const { sql,authSql } = await import('../server/db')
  let running = false
  let task = Promise.resolve()
  const tick = () => {
    if (running) return
    running = true
    task = workerCycle().then(() => undefined).catch((error:unknown) => {
      console.error('Coach-Worker: Durchlauf fehlgeschlagen',error instanceof Error ? error.name : 'unknown')
    }).finally(() => { running=false })
  }
  if (process.argv.includes('--once')) { tick(); await task; await Promise.all([sql.end(),authSql.end()]); return }
  console.log('Coach-Worker bereit.')
  const interval = setInterval(tick,10_000)
  tick()
  const stop = async () => { clearInterval(interval); await task; await Promise.all([sql.end(),authSql.end()]) }
  process.once('SIGINT',()=>void stop())
  process.once('SIGTERM',()=>void stop())
}

main().catch((error:unknown)=>{ console.error(error); process.exitCode=1 })
