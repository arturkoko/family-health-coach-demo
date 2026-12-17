'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Camera, Check, ImageUp, LoaderCircle, Mic, Square, Utensils } from 'lucide-react'
import type { MealChatInput, MealChatResult } from '@/domain/meal-chat'
import { metrics, names, unit } from '@/domain/nutrition'
import { fmt, Message, type Send } from './ui'
import { useVoiceRecording, VoiceRecordingStatus } from './voice-recording'

type History = MealChatInput['history']
type Entry = Extract<MealChatResult, { status:'booked' }>
async function preparePhoto(file:File) {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) throw Error()
    const scale = Math.min(1,1280 / Math.max(image.naturalWidth,image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1,Math.round(image.naturalWidth*scale))
    canvas.height = Math.max(1,Math.round(image.naturalHeight*scale))
    canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height)
    return canvas.toDataURL('image/jpeg',.78)
  } catch {
    throw Error('Dieses Foto konnte nicht geöffnet werden. Wähle JPEG oder PNG oder beschreibe dein Essen.')
  } finally { URL.revokeObjectURL(url) }
}

export function MealChat({ name,day,send,updated,manual }: {
  name:string; day:string; send:Send; updated:()=>void; manual:(label?:string)=>void
}) {
  const [text,setText] = useState('')
  const [history,setHistory] = useState<History>([])
  const [result,setResult] = useState<Entry>()
  const [error,setError] = useState('')
  const [canRetry,setCanRetry] = useState(false)
  const [busy,setBusy] = useState(false)
  const [cameraMenu,setCameraMenu] = useState(false)
  const [bookedVoice,setBookedVoice] = useState('')
  const [undone,setUndone] = useState(false)
  const camera = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const photo = useRef<string>(undefined)
  const conversation = useRef('')
  const running = useRef(false)
  const retry = useRef<{ input:MealChatInput; key:string; voice:boolean }>(undefined)
  const last = history.at(-1)

  useEffect(() => () => {
    photo.current = undefined
    retry.current = undefined
  },[])

  function clearConversation() {
    conversation.current = ''
    photo.current = undefined
    retry.current = undefined
    setHistory([])
    setCanRetry(false)
    setError('')
  }

  async function submit(message:string, file?:File, voice = false) {
    if (running.current || (!message.trim() && !file && !retry.current?.input.photo)) return
    if (message.trim().length > 600) {
      setError('Kürze dein Diktat auf 600 Zeichen, um es zu senden.')
      return
    }
    running.current = true
    setBusy(true); setError(''); setUndone(false)
    try {
      if (file) {
        clearConversation()
        setResult(undefined)
        photo.current = await preparePhoto(file)
      }
      conversation.current ||= crypto.randomUUID()
      const input = { day,text:message.trim().slice(0,600),photo:photo.current,conversation:conversation.current,history }
      if (file) input.history = []
      const pending = retry.current
      const key = pending && JSON.stringify(pending.input) === JSON.stringify(input) ? pending.key : crypto.randomUUID()
      retry.current = { input,key,voice }
      setCanRetry(true)
      const answer = await send<MealChatResult>('meal-chat',input,{key})
      if (answer.status === 'unavailable') {
        setError('Hermes konnte die Mahlzeit gerade nicht einschätzen.')
        return
      }
      retry.current = undefined
      setCanRetry(false)
      if (answer.status === 'question') {
        setText(''); setBookedVoice('')
        setResult(undefined)
        setHistory([...input.history,{ text:input.text,question:answer.question }])
        return
      }
      clearConversation()
      setText(voice ? input.text : '')
      setBookedVoice(voice ? input.text : '')
      setResult(answer)
      updated()
    } catch (reason) { setError((reason as Error).message) }
    finally { running.current = false; setBusy(false) }
  }

  const voice = useVoiceRecording({
    send,
    recognized:(words) => {
      const meal = [text === bookedVoice ? '' : text,words].filter(Boolean).join(' ')
      setText(meal)
      void submit(meal,undefined,true)
    },
    failed:setError,
  })
  const voiceBusy = voice.phase !== 'idle'
  const listening = voice.phase === 'recording'
  const newText = text === bookedVoice ? '' : text

  async function undo() {
    if (!result || running.current) return
    running.current = true
    setBusy(true); setError('')
    try {
      await send('meals/'+result.id,{revision:result.revision},{method:'DELETE',key:'undo-'+result.id})
      setResult(undefined); setBookedVoice(''); setUndone(true); updated()
    } catch (reason) { setError((reason as Error).message) }
    finally { running.current = false; setBusy(false) }
  }

  return <section className="card meal-chat" aria-labelledby="meal-chat-title">
    <div className="meal-chat-head">
      <span className="meal-chat-icon"><Utensils size={21}/></span>
      <div><h2 id="meal-chat-title">Was hast du gegessen?</h2><p>Ins Tagebuch von {name}</p></div>
    </div>
    {last && <div className="meal-thread" aria-live="polite">
      {history.map((turn,index) => <div key={index}><p className="meal-user">{turn.text || 'Foto zur Analyse'}</p><p className="meal-question">{turn.question}</p></div>)}
      <button className="ghost" disabled={busy || voiceBusy} onClick={() => { clearConversation();setText('');setBookedVoice('') }}>Neues Essen erfassen</button>
    </div>}
    <form className="meal-composer" onSubmit={(event) => { event.preventDefault(); if (!voiceBusy && newText.trim()) void submit(newText) }}>
      <textarea value={text} rows={text.length > 58 ? 3 : 1} enterKeyHint="send"
        onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && text.length <= 600) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }} aria-label={last ? 'Antwort an Hermes' : 'Beschreibe dein Essen'}
        placeholder={last ? 'Antworte auf die Rückfrage …' : 'Z. B. 250 g Skyr mit einer Banane'} maxLength={600} disabled={busy || voiceBusy || history.length > 3}/>
      <button type="button" className="meal-tool" aria-label="Kamera oder Foto" aria-controls="meal-photo-options" aria-expanded={cameraMenu}
        disabled={busy || voiceBusy} onClick={() => setCameraMenu(!cameraMenu)}><Camera size={20}/></button>
      <button type="button" className="meal-tool" aria-label={listening ? 'Diktat beenden' : 'Essen diktieren'} aria-pressed={listening} disabled={busy || (voiceBusy && !listening) || history.length > 3} onClick={() => {
          setError(''); setCameraMenu(false); void voice.toggle()
        }}>
        {listening ? <Square size={17}/> : <Mic size={19}/>}</button>
      <button type="submit" className="meal-tool meal-send" aria-label="Essen senden" disabled={busy || voiceBusy || !newText.trim() || text.length > 600 || history.length > 3}><ArrowUp size={21}/></button>
    </form>
    <input hidden ref={camera} type="file" accept="image/*" capture="environment" aria-label="Kamerafoto"
      onChange={(event) => { const file=event.target.files?.[0]; event.target.value=''; if (file) void submit(newText,file) }}/>
    <input hidden ref={upload} type="file" accept="image/*" aria-label="Foto aus der Mediathek"
      onChange={(event) => { const file=event.target.files?.[0]; event.target.value=''; if (file) void submit(newText,file) }}/>
    <div id="meal-photo-options" className="meal-photo-options" hidden={!cameraMenu || busy || voiceBusy}>
      <p>Das gewählte Foto wird sofort zur Analyse an Hermes gesendet.</p>
      <div className="actions">
        <button className="ghost" onClick={() => { camera.current?.click();setCameraMenu(false) }}><Camera size={18}/> Foto aufnehmen</button>
        <button className="ghost" onClick={() => { upload.current?.click();setCameraMenu(false) }}><ImageUp size={18}/> Foto hochladen</button>
      </div>
    </div>
    {busy && <p className="meal-progress" role="status"><LoaderCircle size={16}/> {result ? 'Tagebuch wird aktualisiert …' : 'Hermes schätzt deine Mahlzeit …'}</p>}
    <VoiceRecordingStatus {...voice}/>
    {history.length > 3 && <p className="muted compact">Ergänze die Mahlzeit manuell, wenn die Portion weiter unklar ist.</p>}
    <Message error={error}/>
    {!busy && !voiceBusy && error && canRetry && <button className="ghost" onClick={() => {
      if (retry.current) void submit(retry.current.input.text,undefined,retry.current.voice)
    }}>Erneut versuchen</button>}
    {undone && <p className="success" role="status"><Check size={16}/> Eintrag rückgängig gemacht.</p>}
    {!busy && !voiceBusy && result && <div className="meal-result">
      <p className="meal-saved" role="status"><Check size={16}/> Für {name} eingetragen</p>
      <h3>{result.label}</h3>
      <div className="meal-nutrients">{metrics.map((metric) => <div key={metric}><small>{names[metric]}</small><strong>{fmt(result.nutrition[metric])} {unit(metric)}</strong></div>)}</div>
      <details><summary>Schätzung und Annahmen</summary>
        <p>{result.notes}</p><p className="muted compact">Energie etwa {fmt(result.lower.energy_kcal)}–{fmt(result.upper.energy_kcal)} kcal</p></details>
      <button className="ghost" onClick={() => void undo()}>Rückgängig</button>
    </div>}
    <button className="meal-other" disabled={busy || voiceBusy} onClick={() => manual((newText || retry.current?.input.text || history[0]?.text)?.slice(0,140))}>Manuell oder per Rezept erfassen</button>
  </section>
}
