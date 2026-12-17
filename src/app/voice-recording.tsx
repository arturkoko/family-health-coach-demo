'use client'

import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import { voiceMaxBytes, voiceMaxSeconds, type Transcription } from '@/domain/voice'
import type { Send } from './ui'

type Phase = 'idle'|'permission'|'recording'|'transcribing'
type Take = { abort:AbortController; stream?:MediaStream; recorder?:MediaRecorder; clock?:number }

function release(take:Take|undefined) {
  if (!take) return
  clearInterval(take.clock)
  take.abort.abort()
  const recorder = take.recorder
  if (recorder && recorder.state !== 'inactive') recorder.stop()
  take.stream?.getTracks().forEach((track) => track.stop())
}

export function useVoiceRecording({
  send, recognized, failed,
}: {
  send:Send
  recognized:(text:string)=>void
  failed:(message:string)=>void
}) {
  const active = useRef<Take>(undefined)
  const [phase,setPhase] = useState<Phase>('idle')
  const [seconds,setSeconds] = useState(0)

  useEffect(() => () => {
    const take = active.current
    active.current = undefined
    release(take)
  },[])

  function discard() {
    const take = active.current
    active.current = undefined
    release(take)
    setPhase('idle')
  }

  async function toggle() {
    if (active.current) {
      const recorder = active.current.recorder
      if (recorder?.state === 'recording') recorder.stop()
      return
    }
    const take:Take = { abort:new AbortController() }
    active.current = take
    setPhase('permission')
    setSeconds(0)
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw Error()
      const stream = await navigator.mediaDevices.getUserMedia({ audio:{ channelCount:1, echoCancellation:true } })
      if (active.current !== take) { stream.getTracks().forEach((track) => track.stop()); return }
      take.stream = stream
      const type = ['audio/webm;codecs=opus','audio/mp4;codecs=mp4a.40.2','audio/mp4','audio/ogg;codecs=opus']
        .find((candidate) => MediaRecorder.isTypeSupported(candidate))
      const recorder = new MediaRecorder(stream,{ ...(type && { mimeType:type }), audioBitsPerSecond:64000 })
      take.recorder = recorder
      const chunks:Blob[] = []
      recorder.ondataavailable = ({data}) => { if (data.size) chunks.push(data) }
      recorder.onerror = () => {
        if (active.current !== take) return
        discard()
        failed('Die Aufnahme wurde unterbrochen. Versuche es noch einmal.')
      }
      recorder.onstop = async () => {
        clearInterval(take.clock)
        stream.getTracks().forEach((track) => track.stop())
        if (active.current !== take) return
        setPhase('transcribing')
        try {
          const audio = new Blob(chunks,{ type:recorder.mimeType || chunks[0]?.type })
          if (!audio.size) throw Error('Die Aufnahme enthält keinen Ton.')
          if (audio.size > voiceMaxBytes) throw Error('Die Aufnahme ist zu groß. Diktiere einen kürzeren Abschnitt.')
          const { text } = await send<Transcription>('transcription',audio,{signal:take.abort.signal})
          if (active.current === take) recognized(text)
        } catch (reason) {
          if (active.current === take) failed((reason as Error).message)
        } finally {
          if (active.current === take) { active.current = undefined; setPhase('idle') }
        }
      }
      recorder.start()
      const start = Date.now()
      take.clock = window.setInterval(() => {
        const elapsed = Math.floor((Date.now()-start)/1000)
        setSeconds(elapsed)
        if (elapsed >= voiceMaxSeconds && recorder.state === 'recording') recorder.stop()
      },250)
      setPhase('recording')
    } catch {
      if (active.current === take) {
        discard()
        failed('Das Mikrofon ist nicht verfügbar. Erlaube den Zugriff oder nutze das Diktat deiner Tastatur.')
      }
    }
  }

  return { phase,seconds,toggle,discard }
}

export function VoiceRecordingStatus({ phase,seconds,discard }: ReturnType<typeof useVoiceRecording>) {
  if (phase === 'permission') return <p className="muted compact" role="status">Mikrofon wird geöffnet …</p>
  if (phase === 'transcribing') return <p className="meal-progress" role="status"><LoaderCircle size={16}/> Whisper transkribiert …</p>
  if (phase !== 'recording') return null
  return <div className="voice-recording">
    <span className="record-dot" aria-hidden="true"/>
    <span role="status">Aufnahme läuft</span>
    <span className="record-time" aria-hidden="true">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>
    <span className="record-wave" aria-hidden="true"><i/><i/><i/><i/><i/></span>
    <button type="button" className="meal-tool" aria-label="Aufnahme verwerfen" onClick={discard}><X size={17}/></button>
  </div>
}
