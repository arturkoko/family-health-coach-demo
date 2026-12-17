import { z } from 'zod'
import { localDay } from './time'

const instant = z.string().transform((value, ctx) => {
  const clean = value.replace(' ','T').replace(/ ([+\-]\d{2})(\d{2})$/,'$1:$2').replace(/([+\-]\d{2})(\d{2})$/,'$1:$2')
  const parsed = z.iso.datetime({ offset:true }).safeParse(clean)
  if (parsed.success && Number.isFinite(Date.parse(clean))) return new Date(clean).toISOString()
  ctx.addIssue({ code:'custom',message:'Zeitstempel mit UTC-Offset erforderlich.' })
  return z.NEVER
})
const metric = z.object({
  name:z.string().max(100), units:z.string().max(30),
  data:z.array(z.object({ date:instant,qty:z.number().finite().nonnegative() })).max(1500),
})
const workout = z.object({
  id:z.string().min(1).max(100), name:z.string().min(1).max(100), start:instant,end:instant,duration:z.number().positive().max(172800),
}).refine((value) => value.end > value.start,'Das Workout-Ende muss nach dem Start liegen.')
export const appleExport = z.object({ exportedAt:instant.optional(), data:z.object({
  metrics:z.array(metric).max(20).default([]), workouts:z.array(workout).max(250).default([]),
}) })
export const watchMetrics = { step_count:{ metric:'steps',units:'count' },active_energy:{ metric:'active_energy',units:'kcal' } } as const
export function normalizeApple(input: z.infer<typeof appleExport>, timezone: string) {
  const series = new Map<string,{day:string;metric:string;value:number}>()
  for (const stream of input.data.metrics) {
    if (!Object.hasOwn(watchMetrics,stream.name)) continue
    const accepted = watchMetrics[stream.name as keyof typeof watchMetrics]
    if (stream.units !== accepted.units) throw Error('Unerwartete Einheit für '+stream.name+'.')
    for (const point of stream.data) {
      const day = localDay(point.date,timezone)
      const key = day+':'+accepted.metric
      if (series.has(key) && series.get(key)?.value !== point.qty) throw Error('Mehrere unterschiedliche Tagesaggregate für '+day+'.')
      series.set(key,{day,metric:accepted.metric,value:point.qty})
    }
  }
  return { exportedAt:input.exportedAt ?? null, series:[...series.values()], workouts:input.data.workouts }
}
const scaleMetric = z.enum(['weight_kg','fat_kg','muscle_kg','fat_pct'])
export const withingsExport = z.object({ values:z.array(z.object({
  metric:scaleMetric, value:z.union([z.number().positive().max(500),z.enum(['unknown','unavailable'])]),unit:z.enum(['kg','%']),
  observedAt:instant, measuredAt:instant.optional(), measurementId:z.string().min(1).max(100).optional(),
}).refine((p) => p.metric==='fat_pct' ? p.unit==='%' && (typeof p.value !== 'number' || p.value<=100) : p.unit==='kg',
  'Die Einheit passt nicht zur Messgröße.')).max(32) })
export function measurementKey(point: z.infer<typeof withingsExport>['values'][number]) {
  return point.measuredAt ? point.measurementId ?? point.measuredAt : null
}
