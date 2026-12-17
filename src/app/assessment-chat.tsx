'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, LoaderCircle, MessagesSquare, Mic, Square } from 'lucide-react'
import { assessmentPrompt, type AssessmentState } from '@/domain/assessment'
import { parseEquipmentMarkdown } from '@/domain/training-coach'
import { metrics, names, unit, type Goals } from '@/domain/nutrition'
import { api, fmt, Message, type Send } from './ui'
import { useVoiceRecording, VoiceRecordingStatus } from './voice-recording'

function GoalValues({ goal }: { goal:Goals }) {
  return <div className="assessment-goals">
    {metrics.map((metric) => <div key={metric}><small>{names[metric]}</small><strong>{fmt(goal[metric])} {unit(metric)}</strong></div>)}
  </div>
}

export function AssessmentChat({ name,slot,send,updated,close,manual,openTraining }: {
  name:string;slot:number;send:Send;updated:()=>void;close:()=>void;manual:()=>void;openTraining:()=>void
}) {
  const [state,setState] = useState<AssessmentState>()
  const [text,setText] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [voiceError,setVoiceError] = useState('')
  const [reload,setReload] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController|null>(null)
  const start = assessmentPrompt(name,slot)
  const voice = useVoiceRecording({
    send,
    recognized:(words) => setText((draft) => [draft.trim(),words].filter(Boolean).join(' ')),
    failed:setVoiceError,
  })
  const voiceBusy = voice.phase !== 'idle'
  const listening = voice.phase === 'recording'
  const ready = !!state?.turns.length && !busy
  const canSend = ready && !voiceBusy && !!text.trim() && text.length <= 1200

  useEffect(() => {
    heading.current?.focus({preventScroll:true})
    heading.current?.scrollIntoView({block:'nearest'})
    return () => pending.current?.abort()
  },[])

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const loaded = await api<AssessmentState>('assessment',{signal:controller.signal})
        if (controller.signal.aborted) return
        setState(loaded)
        if (!loaded.turns.length) {
          const started = await send<AssessmentState>('assessment',{action:'start',revision:loaded.revision},
            {signal:controller.signal,key:'assessment-combined-start-'+loaded.revision})
          if (!controller.signal.aborted) setState(started)
        }
      } catch (reason) { if (!controller.signal.aborted) setError((reason as Error).message) }
    })()
    return () => controller.abort()
  },[send,reload])

  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
  },[state?.revision])

  async function act(action:'turn'|'approve'|'approve-training') {
    if (!state || !ready || voiceBusy || pending.current || (action === 'turn' && !canSend)) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true);setError('');setVoiceError('')
    try {
      const next = await send<AssessmentState>('assessment',{
        action,revision:state.revision,...(action === 'turn' && {message:text.trim()}),
      },{signal:controller.signal})
      if (controller.signal.aborted) return
      if (next.saved?.id !== state.saved?.id || next.trainingSaved !== state.trainingSaved) updated()
      setState(next)
      if (action === 'turn') setText('')
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message)
    } finally {
      pending.current=null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <section className="card panel assessment-panel" aria-labelledby="assessment-title">
    <div className="section-head"><div className="assessment-title"><span className="meal-chat-icon"><MessagesSquare size={20}/></span>
      <div><h2 id="assessment-title" ref={heading} tabIndex={-1}>Eigenes Assessment</h2><p className="muted compact">Ernährung und Training für {name}</p></div>
    </div><button className="ghost" onClick={close}>Schließen</button></div>
    <details className="assessment-prompt"><summary>Startprompt ansehen</summary><p>{start}</p></details>
    <div ref={thread} className="assessment-thread" role="log" aria-label="Assessment-Gespräch">
      {state?.turns.map((turn,index) => <p key={index} className={turn.role === 'user' ? 'meal-user' : 'meal-question'}>{turn.text}</p>)}
    </div>
    {(busy || (!error && !state?.turns.length)) && <p className="meal-progress" role="status"><LoaderCircle size={16}/> {busy ? 'Der Coach arbeitet an deiner Antwort …' : 'Der Coach beginnt das Assessment …'}</p>}
    {state?.proposal && <div className="assessment-proposal">
      <h3>{state.proposal.goal.objective}</h3>
      <p className="muted compact">Gültig ab {state.proposal.goal.effective_from}</p>
      <GoalValues goal={state.proposal.goal}/>
      <button className="primary" disabled={busy || voiceBusy} onClick={() => void act('approve')}>Ziele übernehmen</button>
    </div>}
    {state?.saved && !state.proposal && <div className="assessment-proposal">
      <p className="meal-saved"><Check size={16}/> Im Assessment gespeichert · ab {state.saved.goal.effective_from}</p>
      <GoalValues goal={state.saved.goal}/>
    </div>}
    {state?.trainingProposal && <div className="assessment-proposal">
      <h3>Dein Trainingsplan</h3>
      <p className="muted compact">{state.trainingProposal.daysPerWeek} × pro Woche · {state.trainingProposal.minutes} Min. je Einheit</p>
      <ul className="entries">{state.trainingProposal.exercises.map((entry) => <li key={entry.exercise}>
        <span>{entry.exercise}<br/><small>{entry.region}{entry.equipment ? ' · '+entry.equipment : ''}</small></span>
        <strong>{entry.sets} × {entry.reps}</strong>
      </li>)}</ul>
      <button className="primary" disabled={busy || voiceBusy} onClick={() => void act('approve-training')}>Trainingsplan übernehmen</button>
    </div>}
    {state?.trainingSaved && !state.trainingProposal && <div className="assessment-proposal">
      <p className="meal-saved"><Check size={16}/> Trainingsplan gespeichert</p>
      <button className="ghost" onClick={openTraining}>Zur Satztabelle</button>
    </div>}
    <details className="assessment-prompt">
      <summary>Geräteliste aus Obsidian übernehmen</summary>
      <label>Trainingsgeräte.md <input type="file" accept=".md,text/markdown,text/plain" disabled={busy || voiceBusy}
        onChange={(event) => {
          const file=event.target.files?.[0]
          event.target.value=''
          if (!file || pending.current || voiceBusy) return
          const controller=new AbortController()
          pending.current=controller
          setBusy(true);setError('')
          void (async () => {
            try {
              if (file.size>32_000) throw Error('Die Geräteliste ist zu groß.')
              await send('training/import-equipment',parseEquipmentMarkdown(await file.text()),{signal:controller.signal})
              if (!controller.signal.aborted) setText((draft) => draft || 'Meine Geräteliste ist jetzt hinterlegt.')
            } catch (reason) { if (!controller.signal.aborted) setError((reason as Error).message) }
            finally { pending.current=null; if (!controller.signal.aborted) setBusy(false) }
          })()
        }}/>
      </label>
    </details>
    <form className="assessment-composer" onSubmit={(event) => { event.preventDefault();void act('turn') }}>
      <textarea rows={2} enterKeyHint="send" aria-label="Antwort an deinen Coach" value={text} onChange={(event) => setText(event.target.value)}
        placeholder={state?.saved ? 'Was möchtest du anpassen?' : 'Schreib deinem Coach …'} maxLength={1200} disabled={!ready || voiceBusy}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();event.currentTarget.form?.requestSubmit()
          }
        }}/>
      <button type="button" className="meal-tool" aria-label={listening ? 'Diktat beenden' : 'Antwort diktieren'}
        aria-pressed={listening} disabled={!ready || (voiceBusy && !listening)} onClick={() => {
          setVoiceError('');void voice.toggle()
        }}>{listening ? <Square size={17}/> : <Mic size={19}/>}</button>
      <button className="primary" aria-label="Antwort senden" disabled={!canSend}><ArrowUp size={19}/></button>
    </form>
    <VoiceRecordingStatus {...voice}/>
    {text.length > 1200 && <p className="notice" role="status">Kürze deine Antwort auf höchstens 1.200 Zeichen.</p>}
    <Message error={voiceError}/>
    <Message error={error}/>
    <div className="actions">
      {error && <button className="ghost" disabled={voiceBusy} onClick={() => {setError('');setState(undefined);setReload(reload+1)}}>Gespräch neu laden</button>}
      <button className="ghost" onClick={manual}>Ziele manuell eintragen</button>
    </div>
  </section>
}
