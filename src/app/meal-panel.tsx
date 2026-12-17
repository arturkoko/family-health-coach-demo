'use client'

import { useEffect, useState } from 'react'
import { Check, Heart, Utensils } from 'lucide-react'
import { type Nutrition } from '@/domain/nutrition'
import type { Recipe } from '@/domain/recipes'
import type { Profile } from '@/server/context'
import { api, Field, fmt, Message, NutrientInputs, readNutrition, type Send } from './ui'

type Entry = { id:string; label:string; revision:number; payload:{ nutrition:Nutrition } }
type Meal = { label:string; day:string; nutrition:Nutrition }
type Party = { profileId:string; name:string; servings:number; meal:Meal }
type Draft = { draft_id:string; revision:number; payload_hash:string; payload:{ parties:Party[] } }
type Listed = { id:string; version_id:string; payload:Recipe; favorite:boolean }
type Shared = { id:string; payload:Meal }
type Suggestion = { recipe:Listed; portions:number; reason:string }
type Preview = Recipe & { changed:boolean; previous?:Nutrition }

export function MealPanel({ active, profiles, day, send, close, entry, initialLabel, demo }: { active:Profile; profiles:Profile[]; day:string; send:Send; close:()=>void; entry?:Entry; initialLabel?:string; demo:boolean }) {
  const [mode,setMode] = useState<'manual'|'recipes'>('manual')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [status,setStatus] = useState('')
  const [draft,setDraft] = useState<Draft>()
  const [catalog,setCatalog] = useState<Listed[]>([])
  const [shared,setShared] = useState<Shared[]>([])
  const [suggestions,setSuggestions] = useState<Suggestion[]>([])
  const [preview,setPreview] = useState<Preview[]>()
  const [chosen,setChosen] = useState<{ id:string; servings:number }>()
  const [cancel,setCancel] = useState(false)
  useEffect(() => { void api<Shared[]>('meals/shared').then(setShared).catch(() => undefined) },[active.id])
  async function run(work:()=>Promise<void>) {
    setError(''); setStatus(''); setBusy(true)
    try { await work() } catch (reason) { setError((reason as Error).message) } finally { setBusy(false) }
  }
  async function recipes() {
    const [available, ranked] = await Promise.all([api<Listed[]>('recipes'), api<Suggestion[]>('recipes/suggestions?date='+day)])
    setCatalog(available); setSuggestions(ranked)
  }
  function changeMode(next:typeof mode) {
    setDraft(undefined); setError(''); setMode(next)
    if (next === 'recipes') void run(recipes)
  }
  return <section className="card panel"><div className="section-head"><div><p className="muted compact">Aktive Person · {active.name}</p>
    <h2>{entry ? 'Mahlzeit bearbeiten' : 'Essen erfassen'}</h2></div><button className="ghost" onClick={close}>Schließen</button></div>
    {!entry && shared.map((share) => <div className="notice" key={share.id}><strong>Geteilte Portion für {active.name} · {share.payload.label}</strong>
      <p>{share.payload.day} · {fmt(share.payload.nutrition.energy_kcal)} kcal · {fmt(share.payload.nutrition.protein_g)} g Protein</p>
      <div className="actions"><button className="primary" disabled={busy} onClick={() => void run(async () => { await send('meals/shared/'+share.id+'/confirm',{}); close() })}>Portion übernehmen</button>
        <button className="ghost" disabled={busy} onClick={() => void run(async () => { await send('meals/shared/'+share.id+'/decline',{}); setShared(shared.filter((item) => item.id !== share.id)) })}>Ablehnen</button></div></div>)}
    {!entry && <div className="segmented meal-tabs">{([['manual','Manuell'],['recipes','Rezepte']] as const).map(([key,label]) =>
      <button key={key} aria-pressed={mode===key} onClick={() => changeMode(key)}>{label}</button>)}</div>}
    {draft ? <div className="stack"><h3>Portionen prüfen</h3>
      {draft.payload.parties.map((part) => <div className="notice" key={part.profileId}><strong>{part.name} · {fmt(part.servings)} Portion(en)</strong>
        <p>{part.meal.label} · {fmt(part.meal.nutrition.energy_kcal)} kcal · {fmt(part.meal.nutrition.protein_g)} g Protein</p></div>)}
      <p className="muted">Jede Person bestätigt ihre Portion im eigenen Profil.</p>
      <div className="actions"><button className="ghost" onClick={() => setDraft(undefined)}>Bearbeiten</button><button className="primary" disabled={busy} onClick={() => void run(async () => {
        await send('drafts/'+draft.draft_id+'/confirm',{ revision:draft.revision,payload_hash:draft.payload_hash },{key:draft.draft_id}); close()
      })}>Eigene Portion übernehmen und teilen</button></div></div>
    : mode === 'manual' ? <>
      <form onSubmit={(event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const meal = { label:String(data.get('label')), day, nutrition:readNutrition(data) }
        void run(async () => {
          if (entry) await send('meals/'+entry.id,{ revision:entry.revision,meal },{method:'PATCH'})
          else await send('meals',meal)
          close()
        })
      }}><Field label="Mahlzeit"><input name="label" placeholder="z. B. Mittagessen" required maxLength={140} defaultValue={entry?.label ?? initialLabel}/></Field>
        <NutrientInputs values={entry?.payload.nutrition}/>
        <p className="muted compact">Du kannst per iOS-Tastatur diktieren. Leere Mengen bleiben offen.</p>
        <button className="primary" disabled={busy}>{'Für '+active.name+' speichern'}</button>
      </form>{entry && <div className="actions section-gap">{cancel ? <button className="ghost" disabled={busy} onClick={() => void run(async () => { await send('meals/'+entry.id,{ revision:entry.revision },{method:'DELETE'}); close() })}>Storno bestätigen</button>
        : <button className="ghost" onClick={() => setCancel(true)}>Mahlzeit stornieren</button>}</div>}</>
    : <div className="stack">
      <div className="actions">{demo && <button className="ghost" disabled={busy} onClick={() => void run(async () => { setPreview(await api<Preview[]>('recipes/import')) })}>Demo-Rezepte prüfen</button>}
        {preview && <button className="primary" disabled={busy} onClick={() => void run(async () => { const result = await send<{created:number}>('recipes/import',{}); setPreview(undefined); setStatus(result.created+' Rezeptversionen importiert.'); await recipes() })}>Geprüfte Vorschau importieren</button>}</div>
      {preview && <ul className="entries">{preview.map((recipe) => <li key={recipe.key}><span>{recipe.title}<br/><small>{recipe.review.join(' · ') || (recipe.changed ? 'Neue Version' : 'Bereits importiert')}{recipe.previous && ' · vorher '+fmt(recipe.previous.energy_kcal)+' kcal'}</small></span><strong>{fmt(recipe.nutrition.energy_kcal)} kcal</strong></li>)}</ul>}
      {suggestions.length > 0 && <div><h3>Passend zur Tagesbilanz</h3><ul className="entries">{suggestions.map((item) =>
        <li key={item.recipe.id}><span>{item.recipe.payload.title}<br/><small>{item.reason}</small></span>
          <button className="ghost" onClick={() => setChosen({id:item.recipe.version_id,servings:item.portions})}>{fmt(item.portions)} Portion(en)</button></li>)}</ul></div>}
      <h3>Rezeptkatalog</h3>
      {catalog.length ? <ul className="entries">{[...catalog].sort((a,b) => Number(b.favorite)-Number(a.favorite)).map((item) => <li key={item.id}>
        <span><strong>{item.payload.title}</strong><br/><small>{item.payload.review.join(' · ') || fmt(item.payload.nutrition.energy_kcal)+' kcal je Portion'}</small></span>
        <div className="actions"><button className="icon-btn" aria-label={'Favorit '+item.payload.title} aria-pressed={item.favorite} disabled={busy} onClick={() => void run(async () => {
          await send('recipes/favorite',{ recipeId:item.id,favorite:!item.favorite }); await recipes()
        })}><Heart size={17} fill={item.favorite?'currentColor':'none'}/></button><button className="ghost" disabled={!!item.payload.review.length}
          onClick={() => setChosen({id:item.version_id,servings:1})}>Wählen</button></div></li>)}</ul> : <p className="muted">Der Rezeptkatalog ist leer.</p>}
      {chosen && <form key={chosen.id+chosen.servings} onSubmit={(event) => {
        event.preventDefault(); const data = new FormData(event.currentTarget)
        void run(async () => {
          const portions = profiles.map((profile) => ({profileId:profile.id,servings:Number(data.get(profile.id))})).filter((part) => part.servings>0)
          setDraft(await send<Draft>('drafts',{kind:'recipe',payload:{versionId:chosen.id,day,portions}}))
        })
      }}><h3>Portionsgrößen · {catalog.find((item) => item.version_id === chosen.id)?.payload.title}</h3>
        <div className="fields">{profiles.map((profile) => <Field key={profile.id} label={'Portionen für '+profile.name}>
          <input type="number" step=".25" min="0" max="20" name={profile.id} defaultValue={profile.id===active.id ? chosen.servings : 0} required/></Field>)}</div>
        <button className="primary" disabled={busy}><Utensils size={16}/> Portionen prüfen</button></form>}
    </div>}
    <Message error={error}/>{status && <p role="status" className="success"><Check size={16}/>{status}</p>}
  </section>
}
