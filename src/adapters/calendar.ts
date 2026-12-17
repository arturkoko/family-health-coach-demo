import type { Tx } from '@/server/db'
import { z } from 'zod'
const eventSchema = z.object({ uid:z.string(), title:z.string(), start:z.string(), end:z.string(), revision:z.union([z.string(),z.number()]) })
export type CalendarEvent = z.infer<typeof eventSchema>
type Times = { start:string;end:string }
export interface Calendar {
  get(uid:string):Promise<CalendarEvent|null>
  find(requestId:string):Promise<CalendarEvent|null>
  busy(times:Times, ignore?:string):Promise<Times[]>
  create(times:Times, requestId:string):Promise<CalendarEvent>
  update(uid:string,times:Times,expected:CalendarEvent):Promise<CalendarEvent>
  cancel(uid:string,expected:CalendarEvent):Promise<void>
}
export function localCalendar(tx:Tx):Calendar {
  async function load(field:'request_id'|'uid', value:string) {
    const [row] = await tx`SELECT uid,title,starts_at,ends_at,revision FROM demo_calendar WHERE ${tx(field)}=${value} AND canceled_at IS NULL`
    return row ? { uid:row.uid,title:row.title,start:row.starts_at.toISOString(),end:row.ends_at.toISOString(),revision:row.revision } : null
  }
  return {
    get:(uid) => load('uid',uid),find:(id) => load('request_id',id),
    async busy(times,ignore) {
      const rows = await tx`SELECT starts_at,ends_at FROM demo_calendar WHERE canceled_at IS NULL
        AND (${ignore ?? null}::text IS NULL OR uid<>${ignore ?? null}) AND starts_at<${times.end} AND ends_at>${times.start}`
      return rows.map((row) => ({ start:row.starts_at.toISOString(),end:row.ends_at.toISOString() }))
    },
    async create(times,requestId) {
      const uid = requestId+'@family-coach.demo'
      await tx`INSERT INTO demo_calendar(uid,request_id,starts_at,ends_at) VALUES (${uid},${requestId},${times.start},${times.end}) ON CONFLICT DO NOTHING`
      const event = await load('uid',uid)
      if (!event) throw Error('Kalenderauftrag wurde nicht zurückgelesen.')
      return event
    },
    async update(uid,times,expected) {
      const [row] = await tx`UPDATE demo_calendar SET starts_at=${times.start},ends_at=${times.end},revision=revision+1
        WHERE uid=${uid} AND revision=${expected.revision}::int AND canceled_at IS NULL RETURNING uid`
      if (!row) throw Error('Kalender wurde inzwischen geändert.')
      const event = await load('uid',uid)
      if (!event) throw Error('Kalenderauftrag wurde nicht zurückgelesen.')
      return event
    },
    async cancel(uid,expected) {
      const [row] = await tx`UPDATE demo_calendar SET canceled_at=now(),revision=revision+1 WHERE uid=${uid}
        AND revision=${expected.revision}::int AND canceled_at IS NULL RETURNING uid`
      if (!row) throw Error('Kalender wurde inzwischen geändert.')
    },
  }
}

export function mcpCalendar(url:string, secret:string, transport=fetch):Calendar {
  const endpoint = new URL(url)
  if (endpoint.protocol!=='https:') throw Error('Kalender-Gateway braucht HTTPS.')
  async function tool(name:string,args:Record<string,unknown>) {
    const response = await transport(endpoint,{ method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:'Bearer '+secret},
      body:JSON.stringify({jsonrpc:'2.0',id:crypto.randomUUID(),method:'tools/call',params:{name,arguments:{...args,calendar:'family'}}}),
    })
    if (!response.ok) throw Error('Kalender-Gateway unerreichbar.')
    const data = await response.json()
    if (data.error || data.result?.isError) throw Error('Kalenderauftrag fehlgeschlagen.')
    return JSON.parse(data.result?.content?.[0]?.text ?? 'null') as unknown
  }
  const parse = (input:unknown) => eventSchema.nullable().parse(input)
  const get = async (uid:string) => parse(await tool('cal_get_event',{uid}))
  return {
    get, find:async (request_id) => parse(await tool('cal_find_request',{request_id})),
    busy:async ({start,end},ignore_uid) => z.array(z.object({start:z.string(),end:z.string()})).parse(await tool('cal_free_busy',{start,end,ignore_uid})),
    async create(times,request_id) {
      const { uid } = z.object({uid:z.string(),already_existed:z.boolean()}).parse(await tool('cal_create_event',{...times,request_id,title:'Training'}))
      const readBack = await get(uid)
      if (!readBack) throw Error('Kalenderauftrag wurde nicht zurückgelesen.')
      return readBack
    },
    async update(uid,times,expected) {
      await tool('cal_update_event',{...times,uid,expected_revision:expected.revision})
      const readBack = await get(uid)
      if (!readBack) throw Error('Kalenderauftrag wurde nicht zurückgelesen.')
      return readBack
    },
    async cancel(uid,expected) { await tool('cal_delete_event',{uid,expected_revision:expected.revision}) },
  }
}
export function calendar(tx:Tx) {
  if (process.env.COACH_MODE==='demo') return localCalendar(tx)
  const { CALENDAR_GATEWAY_URL:url,CALENDAR_GATEWAY_KEY:secret } = process.env
  if (url && secret) return mcpCalendar(url,secret)
  throw Error('Kalender-Gateway ist nicht konfiguriert.')
}
