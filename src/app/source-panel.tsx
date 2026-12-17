'use client'

import { useEffect,useState } from 'react'
import { api, Field, fmt, Message, type Send } from './ui'
import { localDay } from '@/domain/time'

type Source = { id:string;profile_id:string;name:string;source:string;external_identity:string;revoked_at:string|null;last_success_at:string|null;
  data_through:string|null;last_error:string|null; conflicts:number;observations:{metric:string;value:number;observed_at:string}[] }
const sourceNames:Record<string,string> = { apple:'Apple Watch', 'withings-ha':'Withings via Home Assistant' }
export function SourcePanel({ active,day,send }: { active:string;day:string;send:Send }) {
  const [items,setItems] = useState<Source[]>([])
  const [token,setToken] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [confirming,setConfirming] = useState<string>()
  useEffect(()=>{
    let live=true
    void api<Source[]>('connections').then((rows)=>{ if(live) setItems(rows) }).catch((reason:Error)=>{ if(live) setError(reason.message) })
    return ()=>{live=false}
  },[active])
  async function run(work:()=>Promise<void>) {
    setBusy(true);setError('');setToken('')
    try { await work();setItems(await api<Source[]>('connections')) }
    catch (reason) { setError((reason as Error).message) } finally { setBusy(false) }
  }
  return <section className="card panel"><div className="section-head"><h2>Datenquellen verbinden</h2></div>
    <p className="muted">Die Verbindung nutzt die aktive Person. Waagenwerte ohne Messzeit erscheinen als letzter beobachteter Stand.</p>
    <form onSubmit={(event)=>{
      event.preventDefault(); const data=new FormData(event.currentTarget)
      void run(async()=>{ const connection=await send<{token:string}>('connections',{ source:data.get('source'),identity:data.get('identity') });setToken(connection.token) })
    }}><div className="fields"><Field label="Quelle"><select name="source"><option value="apple">Apple Watch</option><option value="withings-ha">Withings via Home Assistant</option></select></Field>
      <Field label="Externe Kennung"><input name="identity" required minLength={2} maxLength={100} placeholder="z. B. demo-watch-profile-a"/></Field></div>
      <button className="primary" disabled={busy}>Importzugang erstellen</button></form>
    {token && <div className="notice"><strong>Gerätetoken · einmalig sichtbar</strong><input aria-label="Gerätetoken" value={token} readOnly onFocus={(event)=>event.currentTarget.select()}/></div>}
    <ul className="entries">{items.map((item)=><li className="source-list" key={item.id}><div>
      <strong>{sourceNames[item.source]} · {item.name}</strong><p className="muted compact">{item.external_identity} · {item.revoked_at?'widerrufen':item.last_success_at
        ? 'Letzter Import '+new Date(item.last_success_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'}) : 'Wartet auf Import'}</p>
      {item.data_through && <p className="muted compact">Daten bis {item.data_through}</p>}
      {item.last_error && <p className="notice">{item.last_error} · {item.conflicts} Konflikte</p>}
      {item.observations.map((value)=><p key={value.metric} className="muted compact">{({weight_kg:'Gewicht',fat_kg:'Fettmasse',muscle_kg:'Muskelmasse',fat_pct:'Fettanteil'} as Record<string,string>)[value.metric]}
        {' · '+fmt(value.value)+(value.metric.endsWith('kg')?' kg':' %')} · gesehen {new Date(value.observed_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'})}</p>)}
      {!item.revoked_at && item.profile_id===active && item.observations.length>0 && <form onSubmit={(event)=>{
        event.preventDefault();const fields=new FormData(event.currentTarget)
        void run(async()=>{ await send('connections/'+item.id+'/confirm-observation',{ day:fields.get('day'),metrics:fields.getAll('metric') }) })
      }}><Field label="Messtag bestätigen"><input type="date" name="day" defaultValue={item.observations[0] ? localDay(item.observations[0].observed_at) : day}/></Field>
        {item.observations.map((point)=><label className="check" key={point.metric}><input type="checkbox" name="metric" value={point.metric}/>{point.metric}</label>)}
        <button className="ghost" disabled={busy}>Gewählte Messwerte übernehmen</button></form>}
    </div>{!item.revoked_at && item.profile_id===active && <button className="ghost" disabled={busy} onClick={()=>{
      if(confirming!==item.id){setConfirming(item.id);return}
      void run(async()=>{await send('connections/'+item.id+'/revoke',{});setConfirming(undefined)})
    }}>{confirming===item.id?'Widerruf bestätigen':'Widerrufen'}</button>}</li>)}</ul><Message error={error}/>
  </section>
}
