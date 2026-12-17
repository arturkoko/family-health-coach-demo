import { calendarJob } from '@/server/training'
import { processImport } from '@/server/imports'
import { eveningJob, reminderJob, scheduleChecks } from '@/server/evenings'
import { runJobs } from '@/server/outbox'

export function workOnce() {
  return runJobs({ calendar:calendarJob,import:processImport,evening:eveningJob,reminder:reminderJob })
}
export async function workerCycle() { await scheduleChecks(); return workOnce() }
