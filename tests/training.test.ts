import { parseEquipmentMarkdown, suggestTrainingLoad, trainingBookingQuestion, trainingCoachReply } from '../src/domain/training-coach'
import { randomUUID } from 'node:crypto'
import { afterAll,describe,expect,it } from 'vitest'
import type { Calendar,CalendarEvent } from '../src/adapters/calendar'
import { nextLoad } from '../src/domain/training'

it('bietet nur nach zwei vollständigen Einheiten die nächste vorhandene Laststufe an',()=>{
  const ready = Array.from({length:3},()=>({load:12,reps:12,reserve:2}))
  expect(nextLoad([ready,ready],[5,18,14,12],3,12)).toBe(14)
  expect(nextLoad([ready,ready.slice(0,2)],[18],3,12)).toBeNull()
  expect(nextLoad([ready,ready.map((set)=>({...set,reserve:null}))],[18],3,12)).toBeNull()
  expect(nextLoad([ready,ready],[5,12],3,12)).toBeNull()
})

describe.skipIf(!process.env.DATABASE_URL)('Kalenderabgleich mit getrennter Test-Collection',()=>{
  afterAll(async()=>{
    const {sql,authSql}=await import('../src/server/db')
    await Promise.all([sql.end(),authSql.end()])
  })
  it('liest nach Timeout die vorhandene UID zurück, erkennt externe Änderungen und verwirft veraltete Aufträge',async()=>{
    const {sql}=await import('../src/server/db')
    const {calendarJob}=await import('../src/server/training')
    const [person]=await sql`SELECT id,household_id FROM profiles ORDER BY slot LIMIT 1`
    const id=randomUUID()
    const requestId='coach-'+id
    const saved=new Map<string,CalendarEvent>()
    let writes=0
    const adapter:Calendar={
      get:async (uid)=>[...saved.values()].find((event)=>event.uid===uid)??null,
      find:async (request)=>saved.get(request)??null,
      busy:async()=>[],
      async create(times,key) {
        writes++
        saved.set(key,{...times,title:'Training',uid:'only-one-'+id,revision:1})
        throw Error('Timeout nach erfolgreichem Schreiben')
      },
      async update(uid,times,previous) {
        writes++
        const event={...times,uid,title:'Training',revision:Number(previous.revision)+1}
        saved.set(requestId,event)
        return event
      },
      async cancel() { saved.delete(requestId) },
    }
    const job={id:randomUUID(),profile_id:person.id,purpose:'calendar',payload:{id,revision:1},lease_token:randomUUID(),attempts:1}
    try {
      await sql`INSERT INTO appointments(id,household_id,profile_id,starts_at,ends_at,status) VALUES
        (${id},${person.household_id},${person.id},'2027-01-06T15:00:00Z','2027-01-06T15:45:00Z','agreed')`
      await sql`INSERT INTO calendar_links(appointment_id,request_id) VALUES (${id},${requestId})`
      await expect(sql.begin((tx)=>calendarJob(tx,job,()=>adapter))).rejects.toThrow('Timeout')
      await sql.begin((tx)=>calendarJob(tx,job,()=>adapter))
      expect(writes).toBe(1)
      expect((await sql`SELECT uid,status FROM calendar_links WHERE appointment_id=${id}`)[0]).toEqual({uid:'only-one-'+id,status:'synced'})
      await sql`UPDATE appointments SET starts_at='2027-01-06T17:00:00Z',ends_at='2027-01-06T17:45:00Z',revision=2 WHERE id=${id}`
      await sql.begin((tx)=>calendarJob(tx,job,()=>adapter))
      expect(writes).toBe(1)
      await sql.begin((tx)=>calendarJob(tx,{...job,payload:{id,revision:2}},()=>adapter))
      expect(saved.get(requestId)?.start).toBe('2027-01-06T17:00:00.000Z')
      const previous=saved.get(requestId)!
      saved.set(requestId,{...previous,title:'Extern geändert',revision:3})
      await sql`UPDATE appointments SET status='canceled',revision=3 WHERE id=${id}`
      await sql.begin((tx)=>calendarJob(tx,{...job,payload:{id,revision:3}},()=>adapter))
      expect(saved.get(requestId)?.title).toBe('Extern geändert')
      expect((await sql`SELECT status FROM calendar_links WHERE appointment_id=${id}`)[0].status).toBe('conflict')
    } finally {
      await sql`DELETE FROM calendar_links WHERE appointment_id=${id}`
      await sql`DELETE FROM appointments WHERE id=${id}`
    }
  })
})


it('uses only named equipment and two earlier comparable training days for an increase', () => {
  const equipment = parseEquipmentMarkdown('<!-- - Beispiel | 20 -->\n- Seilzug | 10; 11; 12,5')
  const proposal = { exercise:'Rudern',equipment:'Seilzug',sets:2,reps:12 }
  const sets = [{load:10,reps:12,reserve:2},{load:10,reps:12,reserve:1}]
  const history = [{day:'2027-01-04',exercise:'Rudern',sets},{day:'2027-01-03',exercise:'Rudern',sets}]
  expect(equipment).toEqual([{label:'Seilzug',loads:[10,11,12.5]}])
  expect(suggestTrainingLoad(proposal,equipment,history,'2027-01-05')).toMatchObject({last:10,load:11})
  expect(suggestTrainingLoad(proposal,equipment,history,'2027-01-04')).toMatchObject({last:10,load:10})
  expect(suggestTrainingLoad(proposal,[{label:'Seilzug',loads:[12.5]}],history,'2027-01-05')).toMatchObject({last:10,load:10})
  expect(suggestTrainingLoad({...proposal,equipment:'nicht bestätigt'},equipment,history,'2027-01-05')).toMatchObject({equipment:null,last:10,load:10})
})

it('normalizes lists of verified preferences without erasing unmentioned answers', () => {
  const reply=trainingCoachReply.parse({message:'Synthetische Antwort',preferences:{focus:null,methods:['Seilzug','Kurzhanteln']}})
  expect(reply.preferences).toEqual({methods:'Seilzug, Kurzhanteln'})
})


it('bucht eindeutige Teilsätze auch bei einer Coaching-Frage und wartet bei widersprüchlichen Buchungsdaten', () => {
  const reported=trainingCoachReply.parse({
    message:'Zwei Sätze Rudern.',
    performed:[{exercise:'Rudern',load:10,reps:9},{exercise:'Rudern',load:10,reps:9}],
    question:'Möchtest du einen dritten Satz machen?',
  })
  expect(trainingBookingQuestion(reported)).toBeUndefined()
  expect(trainingBookingQuestion({...reported,question:'Waren es 10 oder 12 kg?',clarificationReason:'load'})).toBe('Waren es 10 oder 12 kg?')
  expect(trainingBookingQuestion({...reported,performed:null,question:'Welche Übung meinst du?'})).toBe('Welche Übung meinst du?')
})
