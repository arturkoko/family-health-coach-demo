'use client'

import { useState, type ReactNode } from 'react'
import { Activity, ArrowLeft, ChevronRight } from 'lucide-react'
import { dayOffset } from '@/domain/time'
import { gramTargets, metrics, names, unit, type Goals, type Nutrition } from '@/domain/nutrition'
import type { Context, Profile } from '@/server/context'

export const fmt = (n: number | null | undefined) => n == null ? '—' : new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(n)
export const dateLabel = (day: string) => new Date(day + 'T12:00:00Z').toLocaleDateString('de-DE', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'Europe/Berlin' })
export type Session = { profiles: Profile[]; active: Pick<Context,'active_profile_id'|'default_profile_id'|'revision'>; demo: boolean }
export type Send = <T>(path: string, data: unknown, options?: { method?: string; key?: string; signal?: AbortSignal }) => Promise<T>
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api/v1/' + path, { ...init, cache: 'no-store' })
  const data = await response.json()
  if (!response.ok) throw Error(data.error ?? 'Die Anfrage ist fehlgeschlagen.')
  return data as T
}
export function Brand() { return <div className="brand"><span className="brand-icon"><Activity size={21}/></span><span>Family Health Coach</span></div> }
export function Avatar({ name, slot, small = false }: { name: string; slot: number; small?: boolean }) {
  return <span aria-hidden="true" className={'avatar a' + slot + (small ? ' small' : '')}>{name[0]}</span>
}
export function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="field">{label}{children}</label> }
export function NutrientInputs({ values, prefix = '', required = false }: { values?: Nutrition; prefix?: string; required?: boolean }) {
  return <div className="fields">{metrics.map((metric) => <Field key={metric} label={names[metric] + ' (' + unit(metric) + ')'}>
    <input name={prefix + metric} type="number" step="any" min="0" max="100000" required={required} defaultValue={values?.[metric] ?? ''}/>
  </Field>)}</div>
}
export function readNumber(data: FormData, key: string) {
  const value = data.get(key)
  return value == null || value === '' ? null : Number(value)
}
export function readNutrition(data: FormData, prefix = '') {
  return Object.fromEntries(metrics.map((key) => [key, readNumber(data, prefix + key)])) as Nutrition
}
export function NavDate({ day, change }: { day: string; change: (day: string) => void }) {
  return <div className="date-nav"><button type="button" className="icon-btn" aria-label="Vorheriger Tag" onClick={() => change(dayOffset(day,-1))}><ArrowLeft size={17}/></button>
    <input type="date" aria-label="Tag auswählen" value={day} onChange={(e) => { if (e.target.value) change(e.target.value) }}/>
    <button type="button" className="icon-btn" aria-label="Nächster Tag" onClick={() => change(dayOffset(day,1))}><ChevronRight size={17}/></button></div>
}
export function Message({ error }: { error: string }) { return error ? <p className="error" role="alert">{error}</p> : null }
const questions = [
  ['objective','Was möchtest du erreichen?'], ['weight','Hast du ein Zielgewicht in kg?'],
  ['horizon','Welchen Zeithorizont stellst du dir vor?'], ['priorTargets','Welche Tagesziele nutzt du bisher?'],
  ['food','Was isst du gern und was möchtest du ausschließen?'], ['experience','Wie trainierst du bisher?'],
  ['availability','Wann hast du Zeit für Training?'], ['equipment','Welche Trainingsgeräte stehen zur Verfügung?'],
  ['reminders','Woran möchtest du erinnert werden?'],
] as const
type Draft = { draft_id: string; revision: number; payload_hash: string; payload: Goals; plausibility: { derived: number | null; exceeds: boolean }; previous?: { payload: Goals } }
export function Interview({ person, day, send, close }: { person: string; day: string; send: Send; close: () => void }) {
  const [state,setState] = useState<{ answers: Record<string,string>; revision: number }>()
  const [previous,setPrevious] = useState<Goals>()
  const [step,setStep] = useState<number>()
  const [draft,setDraft] = useState<Draft>()
  const [editValues,setEditValues] = useState<Goals>()
  const [mode,setMode] = useState('gram')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [loading,setLoading] = useState(false)
  async function start(skip: boolean) {
    setLoading(true); setError('')
    try {
      const loaded = await api<{ state: NonNullable<typeof state>; previous?: { payload: Goals } }>('onboarding?date=' + day)
      const next = questions.findIndex(([key]) => !(key in loaded.state.answers))
      setState(loaded.state); setPrevious(loaded.previous?.payload); setStep(skip || next === -1 ? questions.length : next)
    } catch (reason) { setError((reason as Error).message) } finally { setLoading(false) }
  }
  async function run(work: () => Promise<void>) {
    setBusy(true); setError('')
    try { await work() } catch (reason) { setError((reason as Error).message) } finally { setBusy(false) }
  }
  const current = step === undefined ? undefined : questions[step]
  const suggested = editValues ?? previous
  const under = draft?.plausibility.exceeds && !draft.payload.variance_reason
  return <section className="card panel"><div className="section-head"><div><p className="muted compact">Aktive Person · {person}</p><h2>Zielgespräch</h2></div><button className="ghost" onClick={close}>Schließen</button></div>
    {step === undefined ? <div className="actions"><button className="primary" disabled={loading} onClick={() => void start(false)}>Gespräch starten oder fortsetzen</button><button className="ghost" disabled={loading} onClick={() => void start(true)}>Ziele direkt eingeben</button></div>
    : current && state ? <form key={current[0]} onSubmit={(event) => {
      event.preventDefault(); const value = new FormData(event.currentTarget).get('answer')
      void run(async () => { const updated = await send<NonNullable<typeof state>>('onboarding/answers', { field: current[0], answer: value, revision: state.revision }); setState(updated); setStep(step+1) })
    }}><p className="muted">Frage {step+1} von {questions.length}</p><Field label={current[1]}><input name="answer" defaultValue={state.answers[current[0]] ?? ''} maxLength={500}/></Field>
      <div className="actions"><button className="ghost" type="button" disabled={step === 0 || busy} onClick={() => setStep(step-1)}>Zurück</button><button className="primary" disabled={busy}>Weiter</button></div></form>
    : draft ? <div className="stack"><h3>Zielvorschau ab {draft.payload.effective_from}</h3>
      <div className="compare-values">{metrics.map((metric) => <p key={metric}>{names[metric]} <strong>{fmt(draft.previous?.payload[metric])} → {fmt(draft.payload[metric])} {unit(metric)}</strong><small>{fmt(draft.payload.ranges[metric]?.min)} bis {fmt(draft.payload.ranges[metric]?.max)} {unit(metric)}</small></p>)}</div>
      <p>Makro-Summe · <strong>{fmt(draft.plausibility.derived)} kcal</strong></p>
      {draft.plausibility.exceeds && <p className="notice">Die Makro-Summe weicht um mehr als 5 % vom Energieziel ab. {draft.payload.variance_reason || 'Korrigiere die Werte oder begründe die Abweichung.'}</p>}
      <div className="actions"><button className="ghost" onClick={() => { setEditValues(draft.payload); setDraft(undefined) }}>Bearbeiten</button><button className="primary" disabled={busy || !!under} onClick={() => void run(async () => {
        await send('drafts/' + draft.draft_id + '/confirm', { revision: draft.revision, payload_hash: draft.payload_hash }, { key: draft.draft_id }); close()
      })}>Ziele übernehmen</button></div></div>
    : <form onSubmit={(event) => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      void run(async () => {
        const nutrition = readNutrition(data)
        if (mode === 'percent') {
          if (nutrition.energy_kcal === null) throw Error('Für Prozentziele brauchst du ein Energieziel.')
          const values = gramTargets(nutrition.energy_kcal, ['p','c','f'].map((key) => Number(data.get(key))) as [number,number,number])
          ;[nutrition.protein_g, nutrition.carbs_g, nutrition.fat_g] = values
        }
        const ranges = Object.fromEntries(metrics.map((metric) => {
          const min = readNumber(data, 'min_' + metric), max = readNumber(data, 'max_' + metric)
          const target = nutrition[metric]
          return [metric, min === null && max === null && target !== null ? { min: target, max: metric === 'protein_g' ? null : target } : { min, max }]
        }))
        setDraft(await send<Draft>('drafts', { kind: 'goals', payload: { ...nutrition, ranges,
          objective: data.get('objective'), effective_from: data.get('day'), weight_target_kg: readNumber(data,'weight'), variance_reason: data.get('reason') } }))
      })
    }}><div className="fields"><Field label="Hauptziel"><input name="objective" required defaultValue={state?.answers.objective || suggested?.objective || ''}/></Field>
      <Field label="Gültig ab"><input name="day" type="date" required defaultValue={suggested?.effective_from ?? day}/></Field>
      <Field label="Zielgewicht (kg, optional)"><input name="weight" type="number" min="1" max="500" step="any" defaultValue={state?.answers.weight || suggested?.weight_target_kg || ''}/></Field>
      <Field label="Makros eingeben als"><select value={mode} onChange={(event) => setMode(event.target.value)}><option value="gram">Gramm</option><option value="percent">Prozent der Energie</option></select></Field></div>
      {mode === 'gram' ? <NutrientInputs values={suggested}/> : <div className="fields"><Field label="Energie (kcal)"><input name="energy_kcal" type="number" min="1" step="any" required defaultValue={suggested?.energy_kcal ?? ''}/></Field>
        {[['p','Protein'],['c','Kohlenhydrate'],['f','Fett']].map(([key,label]) => <Field key={key} label={label+' (%)'}><input name={key} type="number" min="0" max="100" step="any" required/></Field>)}</div>}
      <details open={!!editValues}><summary>Zielbereiche und Abweichung bearbeiten</summary>
        <div className="fields">{metrics.flatMap((metric) => (['min','max'] as const).map((edge) => <Field key={edge+metric} label={names[metric] + (edge === 'min' ? ' mindestens' : ' höchstens')}><input name={edge+'_'+metric} type="number" min="0" step="any" defaultValue={suggested?.ranges[metric]?.[edge] ?? ''}/></Field>))}</div>
        <Field label="Begründung für Abweichung (optional)"><input name="reason" maxLength={300} defaultValue={editValues?.variance_reason}/></Field></details>
      <div className="actions"><button className="ghost" type="button" onClick={() => setStep(0)}>Antworten bearbeiten</button><button className="primary" disabled={busy}>Ziele prüfen</button></div></form>}
    <Message error={error}/>
  </section>
}
