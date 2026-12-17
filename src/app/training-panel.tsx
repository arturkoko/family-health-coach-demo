'use client'

import { useEffect, useRef, useState } from 'react'
import { Temporal } from '@js-temporal/polyfill'
import { CalendarDays, Check, Dumbbell } from 'lucide-react'
import type { Profile } from '@/server/context'
import { dayOffset } from '@/domain/time'
import { TrainingCoach } from './training-coach'
import { api, Field, fmt, Message, readNumber, type Send } from './ui'

type Appointment = { id:string;profile_id:string;starts_at:string;ends_at:string;revision:number;status:string;calendar_status:string;uid:string|null;
  conflict:{reason:string;current:{start:string;end:string}|null;planned:{start:string;end:string}}|null;
  people:{id:string;name:string;approval:string;outcome:string|null}[] }
type Training = { appointments:Appointment[];equipment:{ id:string;label:string;loads:number[] }[];plan:{ units:{ day:string;minutes:number;
  exercises:{key:string;label:string;sets:number;min:number;max:number;rest:number;load:number|null;progression:boolean;alternatives:string[]}[] }[] }|null;
  sessions:{id:string;label:string;day:string;completed_at:string|null;sets:{position:number;load:number;reps:number;reserve:number|null}[]}[];
  watch:{connection_id:string;external_id:string;sport:string;starts_at:string}[] }
const locale = (time:string) => new Date(time).toLocaleString('de-DE',{timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'short'})
const calendarStatus:Record<string,string> = { pending:'Synchronisierung offen',synced:'Im Familienkalender',conflict:'Kalenderkonflikt',canceled:'Kalendereintrag abgesagt' }
const invitation:Record<string,string> = {pending:'Zustimmung offen',approved:'zugestimmt',declined:'abgelehnt'}
const weekdays = ['Mo','Di','Mi','Do','Fr','Sa','So']
export function TrainingPanel({ active,profiles,day,send,close,demo,openAssessment }: { active:Profile;profiles:Profile[];day:string;send:Send;close:()=>void;demo:boolean;openAssessment:()=>void }) {
  const panel = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus({preventScroll:true})
    panel.current?.scrollIntoView({block:'start'})
  },[])
  const [state,setState] = useState<Training>()
  const [error,setError] = useState('')
  const [message,setMessage] = useState('')
  const [busy,setBusy] = useState(false)
  const [moving,setMoving] = useState<Appointment>()
  const [checkCancel,setCheckCancel] = useState<string>()
  const endpoint = 'training?date='+day
  useEffect(()=>{
    let live=true
    void api<Training>(endpoint).then((value)=>{if(live)setState(value)}).catch((cause:Error)=>{if(live)setError(cause.message)})
    return ()=>{live=false}
  },[active.id,endpoint])
  async function work(job:()=>Promise<unknown>,done='Gespeichert.') {
    setBusy(true);setError('');setMessage('')
    try{await job();setState(await api<Training>(endpoint));setMessage(done)}
    catch(reason){setError((reason as Error).message)}finally{setBusy(false)}
  }
  return <section ref={panel} className="card panel training-panel"><div className="section-head"><div><p className="muted compact">Aktive Person · {active.name}</p><h2 ref={heading} tabIndex={-1}>Training</h2></div><button className="ghost" onClick={close}>Schließen</button></div>
    <Message error={error}/>{message && <p className="success" role="status"><Check size={16}/>{message}</p>}
    <div className="training-coach-stack"><TrainingCoach name={active.name} day={day} send={send} openAssessment={openAssessment}
      updated={()=>void api<Training>(endpoint).then(setState).catch((cause:Error)=>setError(cause.message))}/></div>
    <div className="training-grid"><div className="stack">
    <article className="inset"><div className="section-head"><h3>Familienkalender</h3><CalendarDays size={18}/></div>
      <form key={moving?.id ?? 'new'} onSubmit={(event)=>{
        event.preventDefault();const values=new FormData(event.currentTarget)
        void work(async()=>{
          const start=Temporal.PlainDateTime.from(String(values.get('start'))).toZonedDateTime('Europe/Berlin',{disambiguation:'reject'}).toInstant().toString()
          await send(moving?'appointments/'+moving.id+'/move':'appointments',{ start,minutes:Number(values.get('minutes')),
            profiles:moving ? moving.people.map((person)=>person.id) : [active.id,...values.getAll('partner')],...(moving&&{revision:moving.revision}) })
          setMoving(undefined)
        },'Vorschlag gespeichert. Prüfe Zeit und Teilnehmende.')
      }}><div className="fields"><Field label={moving?'Neue Uhrzeit (Berlin)':'Start (Berlin)'}><input type="datetime-local" name="start" required defaultValue={dayOffset(day,1)+'T18:00'}/></Field>
        <Field label="Dauer (Minuten)"><input type="number" name="minutes" min="10" max="180" required defaultValue="45"/></Field></div>
      {!moving && profiles.filter((profile)=>profile.id!==active.id).map((profile)=><label className="check" key={profile.id}><input type="checkbox" name="partner" value={profile.id}/>Gemeinsam mit {profile.name}</label>)}
      <div className="actions"><button className="primary" disabled={busy}>{moving?'Verschiebung prüfen':'Termin vorschlagen'}</button>{moving && <button type="button" className="ghost" onClick={()=>setMoving(undefined)}>Zurück</button>}</div></form>
      {demo && <button className="ghost" disabled={busy} onClick={()=>void work(()=>send('demo/worker',{}),'Simulierter Kalender abgeglichen.')}>Testkalender abgleichen</button>}
      {state?.appointments.map((event)=>{
        const person = event.people.find((member)=>member.id===active.id)
        return <div key={event.id} className="term"><h3>Training · {locale(event.starts_at)}</h3><p className="muted compact">bis {locale(event.ends_at)} · {event.status==='declined'?'Abgelehnt':event.status==='canceled'?'Abgesagt':calendarStatus[event.calendar_status]}</p>
          <p className="muted compact">{event.people.map((member)=>member.name+' ('+(member.outcome??invitation[member.approval])+')').join(' · ')}</p>
          {event.conflict && <p className="notice">{event.conflict.reason} · geplant {locale(event.conflict.planned.start)}{event.conflict.current ? ' · Kalender '+locale(event.conflict.current.start) : ''}</p>}
          <div className="actions">{event.status==='proposed' && person?.approval==='pending' && <>
            <button className="primary" disabled={busy} onClick={()=>void work(()=>send('appointments/'+event.id+'/approve',{revision:event.revision}))}>Für {active.name} bestätigen</button>
            <button className="ghost" disabled={busy} onClick={()=>void work(()=>send('appointments/'+event.id+'/decline',{revision:event.revision}))}>Ablehnen</button></>}
          {person && event.status==='agreed' && ['erledigt','ausgelassen','verschoben'].map((action)=><button key={action} className="ghost" disabled={busy}
            onClick={()=>void work(()=>send('appointments/'+event.id+'/'+action,{revision:event.revision}))}>{action[0].toUpperCase()+action.slice(1)}</button>)}
          {event.profile_id===active.id && ['agreed','proposed'].includes(event.status) && <>
            <button className="ghost" disabled={busy} onClick={()=>setMoving(event)}>Zeit ändern</button>
            <button className="ghost" disabled={busy} onClick={()=>{ if(checkCancel!==event.id){setCheckCancel(event.id);return}
              void work(()=>send('appointments/'+event.id+'/cancel',{revision:event.revision})) }}>{checkCancel===event.id?'Absage bestätigen':'Absagen'}</button></>}</div></div>
      })}
    </article>
    <article className="inset"><h3>Trainingswoche</h3><form onSubmit={(event)=>{
      event.preventDefault();const values=new FormData(event.currentTarget)
      void work(()=>send('training/plan',{day,days:values.getAll('day').map(Number),minutes:Number(values.get('minutes')),restrictions:values.get('notes'),
        exercises:values.getAll('exercise')}),'Trainingswoche gespeichert.')
    }}><div className="actions">{weekdays.map((label,index)=><label key={label} className="check"><input type="checkbox" name="day" value={index} defaultChecked={index===2||index===4}/>{label}</label>)}</div>
      <div className="fields"><Field label="Dauer je Einheit"><input name="minutes" type="number" min="10" max="180" defaultValue="35"/></Field>
        <Field label="Einschränkungen"><input name="notes" maxLength={300}/></Field></div>
      <div className="actions"><label className="check"><input type="checkbox" name="exercise" value="squat"/>Kniebeuge</label>
        <label className="check"><input type="checkbox" name="exercise" value="pushup"/>Liegestütz</label>
        {state?.equipment.some((item)=>item.label==='Kurzhanteln') && <label className="check"><input type="checkbox" name="exercise" value="row"/>Kurzhantelrudern</label>}</div>
      <button className="primary" disabled={busy}>Woche erstellen</button></form>
      {state?.plan?.units.map((unit)=><div className="term" key={unit.day}><strong>{unit.day} · {unit.minutes} min</strong>
        <ul className="entries">{unit.exercises.map((exercise)=><li key={exercise.key}><span>{exercise.label} · {exercise.sets} × {exercise.min}–{exercise.max}<br/>
          <small>{exercise.rest} s Pause · {exercise.load==null?'Last wählen':fmt(exercise.load)+' kg'+(exercise.progression ? ' vorgeschlagen' : '')}{exercise.alternatives.length>0?' · alternativ '+exercise.alternatives.join(', '):''}</small></span></li>)}</ul></div>)}
    </article></div>
    <div className="stack"><article className="inset"><div className="section-head"><h3>Einheiten und Watch</h3><Dumbbell size={17}/></div>
      <form onSubmit={(event)=>{event.preventDefault();const values=new FormData(event.currentTarget)
        void work(()=>send('sessions',{ day,label:values.get('label'), appointmentId:values.get('appointment')||undefined,exerciseKey:values.get('exerciseKey')||undefined }))}}>
        <Field label="Übung oder Einheit"><input name="label" required maxLength={100} placeholder="z. B. Krafttraining"/></Field>
        <Field label="Übung für den Lastverlauf"><select name="exerciseKey"><option value="">Allgemeines Training</option><option value="squat">Kniebeuge</option><option value="pushup">Liegestütz</option>{state?.equipment.some((item)=>item.label==='Kurzhanteln') && <option value="row">Kurzhantelrudern</option>}</select></Field>
        <Field label="Termin zuordnen"><select name="appointment"><option value="">Freies Training</option>{state?.appointments.filter((item)=>item.status==='agreed'&&item.people.some((member)=>member.id===active.id)).map((item)=>
          <option value={item.id} key={item.id}>{locale(item.starts_at)}</option>)}</select></Field><button className="primary" disabled={busy}>Einheit öffnen</button></form>
      {state?.sessions.map((session)=><div className="term" key={session.id}><h3>{session.label}</h3>
        <p className="muted compact">{session.day} · {session.completed_at?'Abgeschlossen':'Offen'}</p>
        <ul className="entries">{session.sets.map((set)=><li key={set.position}>Satz {set.position}<strong>{fmt(set.load)} kg × {set.reps}{set.reserve===null?'':' · '+set.reserve+' Reserve'}</strong></li>)}</ul>
        {!session.completed_at && <><form onSubmit={(event)=>{event.preventDefault();const values=new FormData(event.currentTarget)
          void work(()=>send('sessions/'+session.id+'/sets',{ position:Number(values.get('position')), load:Number(values.get('load')),reps:Number(values.get('reps')),reserve:readNumber(values,'reserve') }))}}>
          <div className="fields"><Field label="Satz"><input name="position" type="number" min="1" defaultValue={(session.sets.at(-1)?.position??0)+1} required/></Field>
            <Field label="Last (kg)"><input name="load" type="number" min="0" step="any" required/></Field><Field label="Wiederholungen"><input name="reps" type="number" min="1" required/></Field>
            <Field label="Reserve (optional)"><input name="reserve" type="number" min="0"/></Field></div><button className="ghost" disabled={busy}>Satz speichern</button></form>
          <button className="primary" disabled={busy||!session.sets.length} onClick={()=>void work(()=>send('sessions/'+session.id+'/finish',{}))}>Einheit abschließen</button></>}
        {session.completed_at && state.watch.filter((item)=>item.starts_at.slice(0,10)===session.day).map((item)=>
          <button key={item.connection_id+item.external_id} className="ghost" disabled={busy}
            onClick={()=>void work(()=>send('sessions/'+session.id+'/link-watch',{connectionId:item.connection_id,externalId:item.external_id}))}>
            {item.sport} · Watch-Aufzeichnung verknüpfen</button>)}</div>)}
    </article>
    <article className="inset"><h3>Geräte im Haushalt</h3><form onSubmit={(event)=>{event.preventDefault();const data=new FormData(event.currentTarget)
      const loads=String(data.get('loads')).split(';').map((item)=>item.trim()).filter(Boolean).map((value)=>Number(value.replace(',','.')))
      void work(()=>send('training/equipment',{label:data.get('label'),space:data.get('space'),height:readNumber(data,'height'),loads}))
    }}><Field label="Gerät"><input name="label" required maxLength={80} placeholder="z. B. Kurzhanteln"/></Field>
      <Field label="Laststufen in kg, mit Semikolon getrennt"><input name="loads" placeholder="5; 7,5; 10"/></Field>
      <div className="fields"><Field label="Platz"><input name="space" maxLength={80}/></Field><Field label="Höhe (cm)"><input name="height" type="number" min="1"/></Field></div>
      <button className="primary" disabled={busy}>Gerät speichern</button></form>
      <ul className="entries">{state?.equipment.map((item)=><li key={item.id}>{item.label}<strong>{item.loads.map(fmt).join(' / ')} {item.loads.length?'kg':''}</strong></li>)}</ul>
    </article></div></div>
  </section>
}
