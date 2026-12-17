'use client'

import { useEffect, useState } from 'react'
import { Bell, Check, Moon } from 'lucide-react'
import type { DayCard } from '@/domain/nutrition'
import { reminderNames,type Rule } from '@/domain/evening'
import type { Profile } from '@/server/context'
import { api, Field, fmt, Message, NutrientInputs, readNutrition, type Send } from './ui'

type Notice = { evenings:{ id:string;day:string;state:string;delivery:string }[]; rules:{ kind:Rule['kind'];config:Rule }[];
  tasks:{ id:string;kind:Rule['kind'];due_at:string;state:string }[]; eveningAt:string;push:boolean;vapid:string|null;demo:boolean }
type Evening = { id:string;day:string;state:string;revision:number;answers:Record<string,string>;card:DayCard;step:{key:string;question:string};sync:string|null } |
  { switch_to:string;name:string;day:string }
const allDays = [1,2,3,4,5,6,7]
const initialRule = (kind:Rule['kind']):Rule=>({kind,enabled:false,weekdays:allDays,start:'18:00',end:'21:00',restStart:'22:00',restEnd:'07:00',dailyLimit:1,channel:'in-app'})
function applicationKey(value:string) {
  const fixed=value.replaceAll('-','+').replaceAll('_','/')
  return Uint8Array.from(atob(fixed.padEnd(Math.ceil(fixed.length/4)*4,'=')),(char)=>char.charCodeAt(0))
}
export function EveningPanel({ active,assigned,send,close,chooseProfile,initial }: { active:Profile;assigned:boolean;send:Send;close:()=>void;
  chooseProfile:(id:string,eveningId?:string)=>void;initial?:string }) {
  const [notices,setNotices] = useState<Notice>()
  const [sessionId,setSessionId] = useState(initial)
  const [evening,setEvening] = useState<Evening>()
  const [error,setError] = useState('')
  const [message,setMessage] = useState('')
  const [busy,setBusy] = useState(false)
  const [supplement,setSupplement] = useState(false)
  const [snooze,setSnooze] = useState(false)
  const [ruleKind,setRuleKind] = useState<Rule['kind']>('water')
  const rule = notices?.rules.find((item)=>item.kind===ruleKind)?.config ?? initialRule(ruleKind)
  useEffect(()=>{
    let live=true
    void Promise.all([api<Notice>('notifications'),sessionId ? api<Evening>('evenings/'+sessionId) : undefined])
      .then(([list,opened])=>{if(live){setNotices(list);setEvening(opened)}}).catch((cause:Error)=>{if(live)setError(cause.message)})
    return ()=>{live=false}
  },[active.id,sessionId])
  async function run(work:()=>Promise<unknown>,done='Gespeichert.') {
    setError('');setMessage('');setBusy(true)
    try{
      await work()
      setNotices(await api<Notice>('notifications'))
      if(sessionId)setEvening(await api<Evening>('evenings/'+sessionId))
      setMessage(done)
    } catch (reason) { setError((reason as Error).message) } finally { setBusy(false) }
  }
  async function togglePush() {
    if (!notices?.vapid || !('PushManager' in window) || !('Notification' in window)) throw Error('Push steht auf diesem Gerät nicht zur Verfügung. Der Tagescheck bleibt in der App.')
    const registration = await navigator.serviceWorker.ready
    if (notices.push) {
      await (await registration.pushManager.getSubscription())?.unsubscribe()
      await send('push/subscriptions',{}, {method:'DELETE'})
      return
    }
    const permission = await Notification.requestPermission()
    if (permission!=='granted') throw Error('Die Benachrichtigung wurde nicht freigegeben. Der Tagescheck bleibt in der App.')
    const sub = (await registration.pushManager.getSubscription()) ?? await registration.pushManager.subscribe({ userVisibleOnly:true,applicationServerKey:applicationKey(notices.vapid) })
    await send('push/subscriptions',sub.toJSON())
  }
  return <section className="card panel"><div className="section-head"><div><p className="muted compact">Aktive Person · {active.name}</p><h2>Tagescheck und Erinnerungen</h2></div><button className="ghost" onClick={close}>Schließen</button></div>
    <Message error={error}/>{message && <p className="success" role="status"><Check size={16}/>{message}</p>}
    <div className="training-grid"><div className="stack"><article className="inset">
      <div className="section-head"><h3>Abendgespräch</h3><Moon size={18}/></div>
      {notices?.demo && <button className="ghost" disabled={busy} onClick={()=>void run(()=>send('demo/worker',{evening:true}),'Testuhr auf 20:31 Uhr gestellt.')}>Testabend starten</button>}
      {evening && 'switch_to' in evening ? <div className="notice"><p>Dieser Check gehört zu {evening.name}.</p>
        <button className="primary" onClick={()=>chooseProfile(evening.switch_to,sessionId)}>Zu {evening.name} wechseln</button></div>
      : evening && 'step' in evening ? <div className="stack"><h3>Tagescheck · {evening.day}</h3>
        <p className="muted compact">Letzter Import · {evening.sync?new Date(evening.sync).toLocaleString('de-DE',{timeZone:'Europe/Berlin'}):'offen'}</p>
        {evening.state==='done' ? <p className="success"><Check size={17}/> Tagescheck abgeschlossen.</p> : <>
          {evening.card.complete && <p>Du hast {fmt(evening.card.total.energy_kcal)} kcal und {fmt(evening.card.total.protein_g)} g Protein erfasst.</p>}
          {evening.step.key==='review' ? <form onSubmit={(event)=>{
            event.preventDefault();const data=new FormData(event.currentTarget)
            const label=String(data.get('meal')||'')
            const training=String(data.get('training')||'')
            void run(()=>send('evenings/'+evening.id+'/confirm',{revision:evening.revision,close:data.has('complete'),
              ...(label&&{meal:{label,day:evening.day,nutrition:readNutrition(data)}}),
              ...(['erledigt','ausgelassen','verschoben'].includes(training)&&{training})}),'Tagescheck abgeschlossen.')
          }}><h3>{evening.step.question}</h3>
            {Object.entries(evening.answers).map(([field,text])=><p className="muted" key={field}>{text}</p>)}
            {evening.card.trainings.filter((item)=>item.status==='Bestätigung offen').length===1 && <Field label="Training bestätigen"><select name="training" defaultValue={evening.answers.training}>
              <option value="">Offen lassen</option><option value="erledigt">Erledigt</option><option value="verschoben">Verschoben</option><option value="ausgelassen">Ausgelassen</option></select></Field>}
            <label className="check"><input type="checkbox" checked={supplement} onChange={(event)=>setSupplement(event.target.checked)}/> Mahlzeit nachtragen</label>
            {supplement && <><Field label="Mahlzeit"><input name="meal" required maxLength={140}/></Field><NutrientInputs/></>}
            <label className="check"><input type="checkbox" name="complete"/> Erfassung vollständig, Tag abschließen</label>
            <button className="primary" disabled={busy}>Tagescheck bestätigen</button></form>
          : <form key={evening.step.key} onSubmit={(event)=>{event.preventDefault();const data=new FormData(event.currentTarget)
            const answer=data.get('answer')
            void run(()=>send('evenings/'+evening.id+'/answers',{answerId:crypto.randomUUID(),revision:evening.revision,step:evening.step.key,text:answer}))
          }}><Field label={evening.step.question}><textarea name="answer" required maxLength={500} placeholder="Antwort eingeben oder diktieren" rows={2}/></Field>
            <div className="actions"><button className="primary" disabled={busy}>Antwort speichern</button>
              {(evening.step.key==='meal'?['nichts weiter','weiß ich nicht','später']:evening.step.key==='training'?['erledigt','verschoben','ausgelassen','weiß ich nicht','später']:['später']).map((text)=>
                <button key={text} className="ghost" type="button" disabled={busy} onClick={()=>{
                  if(text==='später'){setSessionId(undefined);return}
                  void run(()=>send('evenings/'+evening.id+'/answers',{answerId:crypto.randomUUID(),revision:evening.revision,step:evening.step.key,text}))
                }}>{text}</button>)}</div></form>}
        </>}
        <button className="ghost" onClick={()=>setSessionId(undefined)}>Zur Liste</button></div>
      : <ul className="entries">{notices?.evenings.length ? notices.evenings.map((item)=><li key={item.id}><span>{item.day} · {item.state==='done'?'Abgeschlossen':'Bereit'}</span>
        <button className="ghost" onClick={()=>setSessionId(item.id)}>Tagescheck öffnen</button></li>) : <li className="muted">Es gibt noch keinen fälligen Tagescheck.</li>}</ul>}
    </article><article className="inset"><div className="section-head"><h3>Offene Erinnerungen</h3><Bell size={18}/></div>
      <ul className="entries">{notices?.tasks.length?notices.tasks.map((task)=><li key={task.id}><span>{reminderNames[task.kind]}<br/><small>{new Date(task.due_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'})}</small></span>
        <div className="actions"><button className="ghost" disabled={busy} onClick={()=>void run(()=>send('reminders/'+task.id+'/done',{}))}>Erledigt</button>
          <button className="ghost" disabled={busy} onClick={()=>void run(()=>send('reminders/'+task.id+'/snooze',{minutes:15}))}>15 min später</button></div></li>)
        : <li className="muted">Keine offenen Erinnerungen.</li>}</ul>
    </article></div>
    <article className="inset"><h3>Benachrichtigungen</h3><form key={notices?.eveningAt} onSubmit={(event)=>{
      event.preventDefault();const values=new FormData(event.currentTarget)
      void run(()=>send('settings/evening',{time:values.get('time')}))
    }}><Field label={'Tagescheck für '+active.name}><input type="time" name="time" defaultValue={notices?.eveningAt??'20:30'} required/></Field>
      <button className="ghost" disabled={busy}>Uhrzeit speichern</button></form>
      <p className="muted compact">{assigned?'Dieses Gerät ist für die aktive Person zugeordnet.':'Dieses Gerät ist für eine andere Person zugeordnet.'}</p>
      <button className="ghost" disabled={busy||!notices?.vapid} onClick={()=>void run(togglePush)}>{notices?.push?'Web Push deaktivieren':'Web Push auf diesem Gerät aktivieren'}</button>
      {!notices?.vapid && <p className="muted compact">Diese Umgebung zeigt Benachrichtigungen in der App.</p>}
      <form key={active.id+ruleKind+JSON.stringify(rule)} onSubmit={(event)=>{
        event.preventDefault();const values=new FormData(event.currentTarget)
        void run(()=>send('reminders/'+ruleKind,{kind:ruleKind,enabled:values.has('enabled'),weekdays:values.getAll('weekdays').map(Number),
          start:values.get('start'),end:values.get('end'),restStart:values.get('restStart'),restEnd:values.get('restEnd'),
          dailyLimit:Number(values.get('limit')),channel:values.get('channel')},{method:'PUT'}))
      }}><Field label="Erinnerung"><select value={ruleKind} onChange={(event)=>{setRuleKind(event.target.value as Rule['kind']);setSnooze(false)}}>
        {Object.entries(reminderNames).map(([kind,label])=><option key={kind} value={kind}>{label}</option>)}</select></Field>
        <label className="check"><input type="checkbox" name="enabled" defaultChecked={rule.enabled}/> Erinnerung aktivieren</label>
        <div className="actions">{['Mo','Di','Mi','Do','Fr','Sa','So'].map((label,index)=><label className="check" key={label}>
          <input name="weekdays" type="checkbox" value={index+1} defaultChecked={rule.weekdays.includes(index+1)}/>{label}</label>)}</div>
        <div className="fields"><Field label="Zeitfenster ab"><input type="time" name="start" defaultValue={rule.start} required/></Field><Field label="Zeitfenster bis"><input type="time" name="end" defaultValue={rule.end} required/></Field>
          <Field label="Ruhe ab"><input type="time" name="restStart" defaultValue={rule.restStart} required/></Field><Field label="Ruhe bis"><input type="time" name="restEnd" defaultValue={rule.restEnd} required/></Field></div>
        <label className="check"><input type="checkbox" defaultChecked={rule.dailyLimit>1} onChange={(event)=>setSnooze(event.target.checked)}/> Schlummern erlauben</label>
        <div className="fields"><Field label="Tageslimit"><input name="limit" type="number" min="1" max="3" defaultValue={snooze?2:rule.dailyLimit} key={String(snooze)} required/></Field>
          <Field label="Kanal"><select name="channel" defaultValue={rule.channel}><option value="in-app">In der App</option><option value="push">Web Push</option></select></Field></div>
        <button className="primary" disabled={busy}>Erinnerung speichern</button></form>
    </article></div>
  </section>
}
