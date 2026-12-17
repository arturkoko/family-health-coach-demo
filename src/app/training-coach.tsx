'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, Dumbbell, LoaderCircle, MessagesSquare, Mic, Square, TrendingUp } from 'lucide-react'
import { exerciseIdentity, parseEquipmentMarkdown, type ExerciseHistory, type SavedTrainingPlan, type TrainingCoachState, type TrainingHistory } from '@/domain/training-coach'
import { api, Field, fmt, Message, readNumber, type Send } from './ui'
import { TrainingSetTable } from './training-set-table'
import { useVoiceRecording, VoiceRecordingStatus } from './voice-recording'

type Snapshot = {state:TrainingCoachState;equipment:{label:string;loads:number[]}[];history:TrainingHistory[];plan:SavedTrainingPlan|null}
type SetFields = {exercise:string;load:string;reps:string;reserve:string}
const emptySet = {exercise:'',load:'',reps:'',reserve:''}
const displayDay = (day:string) => day.split('-').reverse().join('.')

function Progress({history, span, setSpan, locked}: {history:ExerciseHistory[];span:string;setSpan:(span:string)=>void;locked:boolean}) {
  const [picked,setPicked] = useState('')
  const exercises = new Map(history.map((entry) => [exerciseIdentity(entry.exercise),entry.exercise]))
  const active = exercises.has(picked) ? picked : exercises.keys().next().value
  const days = history.filter((entry) => exerciseIdentity(entry.exercise) === active).reverse()
  const points = days.map((entry) => {
    const load = Math.max(...entry.sets.map((set) => set.load))
    return { ...entry, load,reps:Math.max(...entry.sets.filter((set) => set.load===load).map((set) => set.reps)) }
  })
  const ceiling = Math.max(1,...points.map((point) => point.load))
  const first = points[0], last = points.at(-1)
  const difference = last && first && last !== first ? last.load === first.load ?
    `${last.reps > first.reps ? '+' : ''}${last.reps-first.reps} Wdh. bei gleicher Höchstlast` :
    `${last.load > first.load ? '+' : ''}${fmt(last.load-first.load)} kg Höchstlast` : undefined
  return <article className="inset training-progress" aria-labelledby="training-progress-title">
    <div className="section-head"><h3 id="training-progress-title">Trainingsverlauf</h3><TrendingUp size={18}/></div>
    <div className="fields">
      <Field label="Übung im Verlauf"><select value={active ?? ''} disabled={!exercises.size} onChange={(event) => setPicked(event.target.value)}>
        {!exercises.size && <option value="">Noch keine Übung</option>}
        {[...exercises].map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </select></Field>
      <Field label="Zeitraum"><select value={span} disabled={locked} onChange={(event) => setSpan(event.target.value)}><option value="30">30 Tage</option><option value="90">90 Tage</option><option value="365">365 Tage</option></select></Field>
    </div>
    {last ? <>
      <p className="training-summary"><strong>{fmt(last.load)} kg × {last.reps}</strong> zuletzt{difference && <span>{difference}</span>}</p>
      <p className="muted compact">Höchste Last pro Tag und beste Wiederholungszahl mit dieser Last.</p>
      <ol className="training-bars" aria-label="Höchstlast im Zeitverlauf">{points.map((point) => <li key={point.day}>
        <span>{displayDay(point.day)}</span><span className="training-bar" aria-hidden="true"><i style={{width:Math.max(3,point.load/ceiling*100)+'%'}}/></span>
        <strong>{fmt(point.load)} kg × {point.reps}</strong>
      </li>)}</ol>
      <details><summary>Alle protokollierten Sätze</summary>
        {[...days].reverse().map((entry) => <p key={entry.day} className="muted compact">{displayDay(entry.day)} · {entry.sets.map((set) => `${fmt(set.load)} kg × ${set.reps}${set.reserve===null?'':` (${set.reserve} Reserve)`}`).join(' / ')}</p>)}
      </details>
    </> : <p className="muted">Sobald du einen Satz speicherst, erscheint er hier.</p>}
  </article>
}

export function TrainingCoach({name,day,send,updated,openAssessment}: {name:string;day:string;send:Send;updated:()=>void;openAssessment:()=>void}) {
  const [snapshot,setSnapshot] = useState<Snapshot>()
  const [span,setSpan] = useState('90')
  const [text,setText] = useState('')
  const [fields,setFields] = useState<SetFields>(emptySet)
  const [error,setError] = useState('')
  const [status,setStatus] = useState('')
  const [busy,setBusy] = useState(false)
  const pending = useRef<AbortController|null>(null)
  const submitted = useRef<{revision:number;message:string;key:string}|null>(null)
  const thread = useRef<HTMLDivElement>(null)
  const endpoint = 'training-coach?date='+day+'&days='+span

  useEffect(() => {
    const abort = new AbortController()
    void api<Snapshot>(endpoint,{signal:abort.signal}).then(setSnapshot).catch((reason:Error) => {
      if (!abort.signal.aborted) setError(reason.message)
    })
    return () => abort.abort()
  },[endpoint])
  useEffect(() => () => pending.current?.abort(),[])
  useEffect(() => { if (thread.current) thread.current.scrollTop = thread.current.scrollHeight },[snapshot?.state.revision])

  const voice = useVoiceRecording({
    send, recognized:(words) => setText((draft) => [draft.trim(),words].filter(Boolean).join(' ')), failed:setError,
  })
  const listening = voice.phase === 'recording'
  const voiceBusy = voice.phase !== 'idle'
  const locked = busy || voiceBusy
  const state = snapshot?.state
  const refresh = useCallback((signal?:AbortSignal) => api<Snapshot>(endpoint,{signal}),[endpoint])

  async function run(work:(signal:AbortSignal)=>Promise<void>) {
    if (pending.current || voiceBusy) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true);setError('');setStatus('')
    try { await work(controller.signal) }
    catch (reason) { if (!controller.signal.aborted) setError((reason as Error).message) }
    finally { pending.current = null; if (!controller.signal.aborted) setBusy(false) }
  }

  function sendTurn() {
    if (!state || locked || !text.trim() || text.length>1200) return
    void run(async (signal) => {
      const message = text.trim()
      if (submitted.current?.message!==message || submitted.current.revision!==state.revision) {
        submitted.current = {revision:state.revision,message,key:crypto.randomUUID()}
      }
      const next = await send<TrainingCoachState>('training-coach',{ day, action:'turn',revision:state.revision,message },
        {signal,key:submitted.current.key})
      if (signal.aborted) return
      setSnapshot((previous) => previous && {...previous,state:next});setText('')
      submitted.current = null
      if (next.lastLogged) {
        updated()
        setStatus(next.lastLogged===1 ? 'Satz im Trainingsverlauf gespeichert.' : `${next.lastLogged} Sätze im Trainingsverlauf gespeichert.`)
        const refreshed = await refresh(signal)
        if (!signal.aborted) setSnapshot(refreshed)
      }
    })
  }

  function decideSets(action:'confirm'|'discard') {
    if (!state?.pending || (action === 'confirm' && state.pending.day!==day)) return
    void run(async (signal) => {
      await send('training-coach',{day,action,revision:state.revision},{signal})
      const next = await refresh(signal)
      if (signal.aborted) return
      setSnapshot(next)
      if (action === 'confirm') {updated();setStatus('Sätze im Trainingsverlauf gespeichert.')}
    })
  }

  return <>
    <article className="inset training-chat" aria-labelledby="training-chat-title">
      <div className="section-head"><div className="assessment-title"><span className="meal-chat-icon"><MessagesSquare size={19}/></span>
        <div><h3 id="training-chat-title">Trainings-Coach</h3><p className="muted compact">Training für {name}</p></div></div></div>
      <div className="assessment-thread training-thread" ref={thread} role="log" aria-label="Trainingsgespräch">
        {!state?.turns.length && <p className="meal-question">Du kannst mir absolvierte Sätze diktieren oder nach Tipps zu deinem Training fragen.</p>}
        {state?.turns.map((turn,index) => <p key={index} className={turn.role==='user'?'meal-user':'meal-question'}>{turn.text}</p>)}
      </div>
      <form className="assessment-composer" onSubmit={(event) => {event.preventDefault();sendTurn()}}>
        <textarea rows={2} enterKeyHint="send" aria-label="Nachricht an den Trainings-Coach" value={text}
          placeholder="Satz oder Frage" maxLength={1200} disabled={locked}
          onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
            if (event.key==='Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {event.preventDefault();sendTurn()}
          }}/>
        <button type="button" className="meal-tool" aria-label={listening?'Diktat beenden':'Training diktieren'} aria-pressed={listening}
          disabled={!state || busy || (voiceBusy && !listening)} onClick={() => {setError('');void voice.toggle()}}>{listening?<Square size={17}/>:<Mic size={19}/>}</button>
        <button className="primary" aria-label="Trainingsnachricht senden" disabled={!state || locked || !text.trim() || text.length>1200}><ArrowUp size={19}/></button>
      </form>
      <VoiceRecordingStatus {...voice}/>
      {text.length>1200 && <p className="notice">Kürze deine Nachricht auf höchstens 1.200 Zeichen.</p>}
      {status && <p className="success" role="status"><Check size={16}/>{status}</p>}
      {busy && <p className="meal-progress" role="status"><LoaderCircle size={16}/> Wird verarbeitet …</p>}
      <Message error={error}/>
    </article>
    {snapshot && <TrainingSetTable plan={snapshot.plan} history={snapshot.history} day={day} locked={locked} openAssessment={openAssessment}
      updated={(path,body) => {void run(async (signal) => {
        await send(path,body,{signal})
        const next=await refresh(signal)
        if (signal.aborted) return
        setSnapshot(next);updated();setStatus('Änderungen gespeichert.')
      })}}/>}
    <article className="inset training-sets" aria-labelledby="training-sets-title">
      <div className="section-head"><div><h3 id="training-sets-title">Satz erfassen</h3><p className="muted compact">{displayDay(day)}</p></div><Dumbbell size={19}/></div>
      {state?.recommendation && <div className="training-suggestion">
        <h4>{state.recommendation.exercise}</h4>
        <p>{state.recommendation.sets} Sätze × {state.recommendation.reps} Wdh.
          {state.recommendation.load === null ? ' · Last mit einem leichten Testsatz bestimmen' : ` · ${fmt(state.recommendation.load)} kg`}
          {state.recommendation.load !== null && state.recommendation.last !== null && state.recommendation.load > state.recommendation.last ?
            ` (+${fmt(state.recommendation.load-state.recommendation.last)} kg zur letzten Last, bei sicherer Technik)` : ''}</p>
        <button className="ghost" disabled={locked} onClick={() => setFields({...emptySet,exercise:state.recommendation!.exercise,
          load:state.recommendation!.load?.toString() ?? ''})}>Übung ins Formular übernehmen</button>
      </div>}
      {state?.pending && <div className="training-suggestion"><h4>Sätze aus dem Chat · {displayDay(state.pending.day)}</h4>
        <ul className="entries">{state.pending.sets.map((set,index) => <li key={index}><span>{set.exercise}</span><strong>{fmt(set.load)} kg × {set.reps}</strong></li>)}</ul>
        <div className="actions">
          <button className="primary" disabled={locked || state.pending.day!==day} onClick={() => decideSets('confirm')}>Chat-Sätze speichern</button>
          <button className="ghost" disabled={locked} onClick={() => decideSets('discard')}>Entwurf verwerfen</button>
        </div>
      </div>}
      <form className="training-set-form" onSubmit={(event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        void run(async (signal) => {
          await send('training/log-sets',{day,sets:[{exercise:fields.exercise,load:Number(fields.load.replace(',','.')),reps:Number(fields.reps),reserve:readNumber(data,'reserve')}]},{signal})
          const next = await refresh(signal)
          if (signal.aborted) return
          setSnapshot(next);setFields((previous) => ({...previous,reps:'',reserve:''}));updated();setStatus('Satz im Trainingsverlauf gespeichert.')
        })
      }}>
        <Field label="Übung"><input list="training-known-exercises" value={fields.exercise} onChange={(event) => setFields({...fields,exercise:event.target.value})} required maxLength={100}/></Field>
        <datalist id="training-known-exercises">{[...new Set([...(snapshot?.plan?.plan.exercises ?? []),...(snapshot?.history ?? [])].map((entry) => entry.exercise))].map((label) => <option key={label} value={label}/>)}</datalist>
        <div className="fields training-set-fields">
          <Field label="Last (kg)"><input inputMode="decimal" pattern="[0-9]+([.,][0-9]+)?" value={fields.load} onChange={(event) => setFields({...fields,load:event.target.value})} required/></Field>
          <Field label="Wiederholungen"><input type="number" min="1" max="500" value={fields.reps} onChange={(event) => setFields({...fields,reps:event.target.value})} required/></Field>
          <Field label="Reserve (optional)"><input type="number" name="reserve" min="0" max="50" value={fields.reserve} onChange={(event) => setFields({...fields,reserve:event.target.value})}/></Field>
          <button className="primary" disabled={locked}>Satz speichern</button>
        </div>
        <p className="muted compact">Bei Kurzhanteln kg pro Hantel, beim Seilzug die Anzeige am Gerät.</p>
      </form>
    </article>
    <Progress history={snapshot?.history ?? []} span={span} setSpan={setSpan} locked={locked}/>
    <details className="inset training-inventory"><summary>Geräteliste aus Obsidian</summary>
      <p className="muted compact">Wähle deine Markdown-Datei mit den Geräten und Laststufen aus.</p>
      <Field label="Markdown-Datei übernehmen"><input type="file" accept=".md,text/markdown,text/plain" disabled={locked} onChange={(event) => {
        const file=event.target.files?.[0];event.target.value=''
        if (!file) return
        void run(async (signal) => {
          if (file.size>32_000) throw Error('Die Geräteliste ist zu groß.')
          await send('training/import-equipment',parseEquipmentMarkdown(await file.text()),{signal})
          const next=await refresh(signal)
          if (!signal.aborted) {setSnapshot(next);updated();setStatus('Geräteliste übernommen.')}
        })
      }}/></Field>
      <ul className="entries">{snapshot?.equipment.map((item) => <li key={item.label}>{item.label}<strong>{item.loads.map(fmt).join(' / ')} {item.loads.length?'kg':''}</strong></li>)}</ul>
    </details>
  </>
}
