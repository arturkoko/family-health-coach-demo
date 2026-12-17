'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Activity, ArrowDownToLine, ArrowUpRight, CalendarDays, Check, ChevronRight, Droplet, Dumbbell, House, Leaf, MessagesSquare, Moon, Plus, Scale, Settings, TrendingUp, UsersRound } from 'lucide-react'
import { metrics, metricStatus, names, unit, type DayCard } from '@/domain/nutrition'
import type { readDashboard, trends } from '@/server/dashboard'
import { AssessmentChat } from './assessment-chat'
import { MealChat } from './meal-chat'
import { MealPanel } from './meal-panel'
import { SourcePanel } from './source-panel'
import { TrainingPanel } from './training-panel'
import { EveningPanel } from './evening-panel'
import { api, Avatar, Brand, dateLabel, Field, fmt, Interview, Message, NavDate, type Send, type Session } from './ui'

type Data = Awaited<ReturnType<typeof readDashboard>>
type Trend = Awaited<ReturnType<typeof trends>>[number]
type Page = 'today' | 'comparison' | 'history' | 'settings'
type Panel = 'assessment' | 'goals' | 'meal' | 'water' | 'creatine' | 'training' | 'evening'
const nav = [{ key:'today', label:'Heute', Icon:House }, { key:'comparison', label:'Wir zwei', Icon:UsersRound },
  { key:'history', label:'Verlauf', Icon:TrendingUp }, { key:'settings', label:'Einstellungen', Icon:Settings }] as const

function Energy({ card, week }: { card: DayCard; week: Data['cards'][number]['week'] }) {
  const logged = card.total.energy_kcal
  const goal = card.goals?.energy_kcal
  const remainder = goal == null ? null : goal - (logged ?? 0)
  const progress = goal && logged != null ? Math.min(1, logged / goal) : 0
  return <section className="energy card" aria-label="Energiebilanz"><div className="energy-top"><span className="glass"><Activity size={18}/></span><h2>Energiebilanz</h2></div>
    <div className="energy-main"><div><p className="energy-caption">{remainder === null ? 'Energie erfasst' : 'Heute verbleiben'}</p>
      <p className="energy-value">{fmt(remainder === null ? logged : remainder)} <span>kcal</span></p>
      <p className="energy-sub">{fmt(logged)} erfasst <span aria-hidden="true">/</span> {fmt(goal)} Ziel{card.uncertain.includes('energy_kcal') ? ' · unvollständig' : ''}</p>
    </div><div className="ring" aria-label={Math.round(progress*100) + ' Prozent des Energieziels'} role="img">
      <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="51"/><circle cx="60" cy="60" r="51" pathLength="100" strokeDasharray={Math.round(progress*100)+' 100'}/></svg>
      <span>{goal && logged != null ? Math.round(logged/goal*100)+'%' : '—'}</span>
    </div></div>
    <div className="energy-foot"><span><CalendarDays size={16}/> Wochenrest</span><strong>{fmt(week.remaining)} kcal</strong></div>
    <p className="energy-note">{week.targeted} von 7 Zieltagen · {week.open} offen{week.open ? ' · vorläufig' : ''}</p>
  </section>
}

function Macros({ card, all = false }: { card: DayCard; all?: boolean }) {
  return <div className="macros">{metrics.filter((metric) => all || metric !== 'energy_kcal').map((metric) => {
    const target = card.goals?.[metric] ?? null
    const range = card.goals?.ranges[metric]
    const amount = card.total[metric]
    const status = metricStatus(amount, range, card.complete, card.uncertain.includes(metric))
    const difference = amount !== null && range?.max != null && amount > range.max ? '+' + fmt(amount-range.max) + ' ' + unit(metric) + ' über Obergrenze'
      : target !== null && amount !== null ? fmt(target-amount) + ' ' + unit(metric) + ' Rest' : ''
    return <div className={'macro '+metric} key={metric}><div className="macro-top"><strong>{names[metric]}</strong>
      <span><b>{fmt(amount)}</b> <span className="muted">/ {fmt(target)} {unit(metric)}</span></span></div>
      <div className="macro-track" role="progressbar" aria-label={names[metric]} aria-valuenow={target && amount != null ? Math.min(100, Math.round(amount / target * 100)) : undefined}>
        <span style={{ width: target && amount != null ? Math.min(100, amount / target * 100)+'%' : '0%' }}/></div>
      <div className="macro-caption"><span className={'status '+(status === 'erreicht' ? 'good' : status === 'über Zielbereich' ? 'over' : status === 'unter Zielbereich' ? 'under' : '')}><i/>{status}</span>
        <span>{difference}{all && range ? ' · Bereich ' + fmt(range.min) + '–' + fmt(range.max) : ''}</span></div></div>
  })}</div>
}

function Week({ data }: { data: Data['cards'][number] }) {
  const max = Math.max(1,...data.days.flatMap((day) => [day.total.energy_kcal ?? 0,day.goals?.energy_kcal ?? 0]))
  return <section className="card panel"><div className="section-head"><div><h2>Diese Woche</h2><p className="muted compact">Energie je Tag</p></div><CalendarDays size={20}/></div>
    <div className="week-plot">{data.days.map((day,index) => <div key={day.day} title={day.day+' · '+fmt(day.total.energy_kcal)+' kcal'}>
      <span className={'column '+(day.day === data.today.day ? 'selected' : '')} style={{'--level': (day.total.energy_kcal ?? 0)/max*100+'%'} as React.CSSProperties}><i/></span>
      <small>{['Mo','Di','Mi','Do','Fr','Sa','So'][index]}</small></div>)}</div>
    <p className="muted compact">{data.week.open} von 7 Tagen offen{data.week.open ? ' · vorläufig' : ''}</p>
  </section>
}

function History({ info }: { info: Data['cards'][number] }) {
  const [period,setPeriod] = useState('7')
  const [state,setState] = useState<{ points: Trend[]; error: string }>({ points: [], error: '' })
  useEffect(() => {
    let alive = true
    api<Trend[]>('trends?days='+period+'&date='+info.today.day).then((points) => { if (alive) setState({ points, error: '' }) })
      .catch((error: Error) => { if (alive) setState({ points: [], error: error.message }) })
    return () => { alive = false }
  },[period,info.today.day,info.id])
  return <div className="stack"><Week data={info}/><section className="card panel"><div className="section-head"><h2>Körperwerte</h2>
    <div className="segmented" aria-label="Zeitraum">{['7','30','90'].map((value) => <button key={value} aria-pressed={period === value} onClick={() => setPeriod(value)}>{value} Tage</button>)}</div></div>
    <Message error={state.error}/>
    <div className="history-grid">{[['weight_kg','Gewicht','kg'],['fat_kg','Fettmasse','kg'],['muscle_kg','Muskelmasse','kg'],['fat_pct','Fettanteil','%']].map(([key,label,unit]) => {
      const points = state.points.filter((point) => point.metric === key)
      const last = points.at(-1)
      const min = Math.min(...points.flatMap((p) => [p.value,p.average]))-.05
      const max = Math.max(...points.flatMap((p) => [p.value,p.average]))+.05
      const x = (p: Trend) => 12 + (Number(period)-1-Math.round((Date.parse(info.today.day)-Date.parse(p.day))/86400000)) / (Number(period)-1)*276
      const y = (v: number) => 98-(v-min)/(max-min)*80
      return <article className="trend" key={key}><h3>{label}</h3>{last ? <><strong>{fmt(last.value)} {unit}</strong>
        <svg viewBox="0 0 300 110" aria-label={label + ' mit gleitendem Mittel'} role="img">
          <polyline points={points.map((p) => x(p)+','+y(p.average)).join(' ')} className="trend-average"/>
          {points.map((p) => <circle key={p.day} cx={x(p)} cy={y(p.value)} r="3.5"><title>{p.day}: {fmt(p.value)} {unit}</title></circle>)}
        </svg><p className="muted compact">Ø {fmt(last.average)} {unit} · {last.count} Messpunkte in 7 Tagen</p>
        <p className="muted compact">{last.source} · Messung {new Date(last.measured_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'})}</p>
        <p className="muted compact">Letzter Sync · {last.last_success_at ? new Date(last.last_success_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'}) : 'offen'}</p>
      </> : <p className="muted">Keine bestätigte Messung</p>}</article>
    })}</div></section></div>
}

export function Coach() {
  const [session,setSession] = useState<Session | null>()
  const [view,setView] = useState<Page>('today')
  const [day,setDay] = useState('')
  const [viewing,setViewing] = useState<string>()
  const [data,setData] = useState<Data>()
  const [panel,setPanel] = useState<Panel>()
  const [deepLink,setDeepLink] = useState<string>()
  const [mealLabel,setMealLabel] = useState<string>()
  const [editing,setEditing] = useState<Data['meals'][number]>()
  const [error,setError] = useState('')
  const [status,setStatus] = useState('')
  const [busy,setBusy] = useState(false)
  const revision = session?.active?.revision
  const activeId = session?.active?.active_profile_id
  const refreshSession = useCallback(async () => {
    try {
      setSession(await api<Session>('session/status'))
      const target = new URLSearchParams(location.search).get('evening')
      if(target){setDeepLink(target);setPanel('evening')}
    } catch (reason) { setError((reason as Error).message);setSession(null) }
  },[])
  useEffect(() => {
    void api<Session>('session/status').then((value)=>{
      setSession(value)
      const target = new URLSearchParams(location.search).get('evening')
      if(target){setDeepLink(target);setPanel('evening')}
    }).catch((reason:Error) => { setError(reason.message);setSession(null) })
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined)
  },[])
  const refresh = useCallback(async () => {
    if (!activeId) return
    const query = new URLSearchParams()
    if (day) query.set('date',day)
    if (viewing) query.set('profile',viewing)
    setData(await api<Data>('today?'+query))
  },[activeId,day,viewing])
  useEffect(() => {
    let stale = false
    if (activeId) {
      const query = new URLSearchParams({ ...(day && { date: day }), ...(viewing && { profile: viewing }) })
      void api<Data>('today?'+query).then((value) => { if (!stale) setData(value) })
        .catch((reason: Error) => { if (!stale) setError(reason.message) })
    }
    return () => { stale = true }
  },[activeId,day,viewing])
  const send: Send = useCallback(async <T,>(path: string, input: unknown, options?: { method?: string; key?: string; signal?:AbortSignal }) => {
    const audio = input instanceof Blob
    return api<T>(path, { method: options?.method ?? 'POST', signal:options?.signal, headers: { 'Content-Type':audio ? input.type : 'application/json',
      ...(revision ? { 'X-Context-Revision': String(revision), 'Idempotency-Key': options?.key ?? crypto.randomUUID() } : {}) },
    body: audio ? input : JSON.stringify(input) })
  },[revision])
  async function perform(work: () => Promise<unknown>, message = '') {
    setBusy(true); setError(''); setStatus('')
    try { await work(); setStatus(message) } catch (reason) { setError((reason as Error).message) } finally { setBusy(false) }
  }
  function select(profileId: string, operation: string, keepPanel = false) {
    void perform(async () => {
      await send('session/'+operation,{ profileId, revision })
      if (operation !== 'device-default' && profileId !== activeId) { setData(undefined); if(!keepPanel)setPanel(undefined); setViewing(undefined) }
      await refreshSession()
    })
  }
  function open(next: Panel) { setDeepLink(undefined); setEditing(undefined); setMealLabel(undefined); setPanel(next); setViewing(undefined); setView('today'); setError(''); setStatus('') }
  function openAssessment() { setPanel('assessment');setViewing(undefined);setView('settings');setError('');setStatus('') }
  function navigate(next: Page) { setView(next); setPanel(undefined); setViewing(undefined); setError(''); setStatus('') }
  useEffect(() => {
    if (panel === 'goals') document.getElementById('manual-goals')?.scrollIntoView({block:'start'})
  },[panel,view,data])
  function closePanel() { setPanel(undefined); void refresh().catch((reason: Error) => setError(reason.message)) }
  if (session === undefined) return <div className="welcome"><Brand/><p role="status">Haushalt wird geladen …</p></div>
  if (!session) return <div className="welcome"><Brand/><Message error={error}/>
    <button className="ghost" onClick={() => void refreshSession()}>Erneut laden</button></div>
  const active = session.profiles.find((profile) => profile.id === activeId)!
  const own = data?.cards.find((profile) => profile.id === data.viewId)
  const partner = data?.cards.find((profile) => profile.id !== activeId)
  const displayDay = data?.day ?? day
  return <div className="shell"><header className="header"><div className="header-inner"><Brand/>
    <nav className="desktop-nav" aria-label="Hauptnavigation">{nav.map(({ key,label,Icon }) => <button key={key} aria-current={view === key ? 'page' : undefined} onClick={() => navigate(key)}><Icon size={17}/>{label}</button>)}</nav>
    <div className="profile-picker" aria-label="Aktive Person">{session.profiles.map((profile) =>
      <button key={profile.id} type="button" aria-pressed={activeId === profile.id} disabled={busy}
        onClick={() => select(profile.id,'active-profile')}><Avatar {...profile} small/>{profile.name}</button>)}</div>
  </div></header>
  <main className="main"><div className="hero-heading"><div><div className="date-line">{displayDay && dateLabel(displayDay)}{session.demo && <span className="demo-tag">Demo</span>}</div>
    <h1>{view === 'today' ? (viewing && own ? 'Tagesbilanz von '+own.name : 'Hallo, '+active.name) : nav.find((item) => item.key === view)?.label}</h1>
    {view === 'today' && viewing && <p className="intro">Aktive Buchungsperson bleibt {active.name}.</p>}</div>
    {view !== 'settings' && displayDay && <NavDate day={displayDay} change={(date) => { setDay(date); setPanel(undefined) }}/>}</div>
    <Message error={error}/>{status && <p className="success" role="status"><Check size={17}/>{status}</p>}
    {own && data && view === 'today' && <>
      {viewing && <button className="ghost back" onClick={() => setViewing(undefined)}>Zurück zu meinem Tag</button>}
      {!viewing && <MealChat key={active.id+':'+data.day} name={active.name} day={data.day} send={send}
        updated={() => void refresh().catch((reason:Error) => setError(reason.message))}
        manual={(label) => { open('meal');setMealLabel(label) }}/>}
      {panel === 'goals' && <div className="assessment-anchor" id="manual-goals"><Interview key={activeId} person={active.name} day={data.day} send={send} close={closePanel}/></div>}
      {panel === 'meal' && <MealPanel key={activeId+(editing?.id ?? '')} active={active} profiles={session.profiles} day={data.day} send={send} close={closePanel} entry={editing} initialLabel={mealLabel} demo={session.demo}/>}
      {panel === 'training' && <TrainingPanel key={'training:'+active.id+':'+data.day} active={active} profiles={session.profiles} day={data.day} send={send} close={closePanel} demo={session.demo} openAssessment={openAssessment}/>}
      {panel === 'evening' && <EveningPanel active={active} assigned={session.active.default_profile_id===active.id} send={send} close={closePanel} initial={deepLink} chooseProfile={(id,eveningId)=>{setDeepLink(eveningId);select(id,'active-profile',true)}}/>}
      {(panel === 'water' || panel === 'creatine') && <section className="card panel"><div className="section-head"><h2>{panel === 'water' ? 'Wasser erfassen' : 'Kreatin abhaken'}</h2><button className="ghost" onClick={closePanel}>Schließen</button></div>
        <form onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault(); const amount = Number(new FormData(event.currentTarget).get('amount') ?? 1)
          void perform(async () => { await send('habits',{ day: data.day, kind: panel, amount }); closePanel() },'Gespeichert für '+active.name+'.')
        }}>{panel === 'water' ? <Field label="Menge (ml)"><input name="amount" type="number" min="1" max="3000" defaultValue="250" required/></Field>
        : <p>Für {active.name} als erledigt speichern.</p>}<button className="primary" disabled={busy}>Für {active.name} speichern</button></form></section>}
      {!viewing && <div className="quick" aria-label="Schnellaktionen">
        {[{ key:'water', label:'Wasser', Icon:Droplet },{ key:'creatine', label:'Kreatin', Icon:Leaf },{ key:'training', label:'Training', Icon:Dumbbell }].map(({ key,label,Icon }) =>
          <button key={key} onClick={() => open(key as Panel)}><span><Icon size={19}/></span>{label}</button>)}</div>}
      <div className="dashboard"><div className="stack"><Energy card={own.today} week={own.week}/>
        <section className="card panel"><div className="section-head"><h2>Makros</h2>{!viewing && <button className="ghost" onClick={openAssessment}>{own.today.goals ? 'Ziele bearbeiten' : 'Ziele festlegen'}<ChevronRight size={15}/></button>}</div>
          {own.today.goals && <p className="muted compact dashboard-objective">{own.today.goals.objective}</p>}
          <Macros card={own.today}/></section>
        <section className="card panel"><div className="section-head"><div><h2>Tagebuch</h2><p className="muted compact">{own.today.complete ? 'Tag abgeschlossen' : 'Erfassung offen'}</p></div>{!viewing && <button className="ghost" onClick={() => open('meal')}><Plus size={16}/> Mahlzeit</button>}</div>
          {data.meals.length ? <ul className="entries">{data.meals.map((entry) => <li key={entry.id}><span>{entry.label}</span><strong>{fmt(entry.payload.nutrition.energy_kcal)} kcal</strong>{!viewing && <button className="ghost" onClick={() => { open('meal'); setEditing(entry); window.scrollTo(0,0) }}>Bearbeiten</button>}</li>)}</ul> : <p className="muted">Für diesen Tag ist noch keine Mahlzeit erfasst.</p>}
          <div className="habit-row"><span><Droplet size={17}/> {fmt(data.habits.water)} ml Wasser</span><span><Leaf size={17}/> {data.habits.creatine ? 'Kreatin erledigt' : 'Kreatin offen'}</span></div>
          {!viewing && !own.today.complete && <button className="ghost" disabled={busy} onClick={() => void perform(async () => { await send('days/'+data.day+'/close',{}); await refresh() },'Tag abgeschlossen.')}>Tag abschließen</button>}
        </section></div>
        <div className="stack">{partner && <section className="card partner panel"><div className="section-head"><h2>Wir zwei</h2><button className="icon-btn partner-link" aria-label="Familienvergleich öffnen" onClick={() => navigate('comparison')}><ArrowUpRight size={19}/></button></div>
          <div className="partner-person"><Avatar {...partner}/><div><h3>{partner.name}</h3><span className="muted">{partner.today.complete ? 'Tag abgeschlossen' : 'Erfassung offen'}</span></div></div>
          <div className="partner-values"><div><strong>{fmt(partner.today.total.energy_kcal)}</strong><small>kcal erfasst</small></div><div><strong>{fmt(partner.today.total.protein_g)}</strong><small>g Protein</small></div></div>
          <button className="ghost" onClick={() => { setPanel(undefined); setViewing(partner.id) }}>Tagesbilanz ansehen <ChevronRight size={16}/></button></section>}
          <section className="card panel"><div className="section-head"><h2>Tagescheck</h2><Moon size={19}/></div>
            <button className="ghost" onClick={()=>open('evening')}>Tagescheck und Erinnerungen <ChevronRight size={16}/></button></section>
          <Week data={own}/>
          <section className="card panel"><div className="section-head"><h2>Datenquellen</h2><Scale size={19}/></div>
            {data.activity && <p>{fmt(data.activity.steps)} Schritte · {fmt(data.activity.active_energy)} kcal Aktivität</p>}
            {data.sources.length ? data.sources.map((source,index) => <p key={index} className="muted source"><DownloadIcon/> {source.source==='apple'?'Apple Watch':'Withings'} · {source.last_success_at ? new Date(source.last_success_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'}) : 'wartet auf Sync'}</p>)
              : <p className="muted">Noch keine verbundenen Datenquellen.</p>}</section>
        </div></div>
    </>}
    {data && view === 'comparison' && <div className="compare-grid">{data.cards.map((profile) => <section key={profile.id} className="card panel">
      <div className="section-head"><div className="partner-person"><Avatar {...profile}/><div><h2>{profile.name}</h2><p className="muted compact">{profile.today.complete ? 'Tag abgeschlossen' : 'Erfassung offen'}</p></div></div></div>
      <Macros all card={profile.today}/>
      <h3 className="section-gap">Training</h3>{profile.today.trainings.length ? <ul className="entries">{profile.today.trainings.map((item) => <li key={item.id}>{item.label}<strong>{item.status}</strong></li>)}</ul> : <p className="muted">Kein Training geplant</p>}
      <div className="challenge"><h3>Wochen-Challenge</h3><strong>{profile.week.eligible ? Math.round(profile.week.achieved/profile.week.eligible*100)+' %' : 'Noch offen'}</strong>
        <p>{profile.week.achieved} von {profile.week.eligible} bewertbaren Zielen · {profile.week.open} offene Tage · {profile.week.openTrainings} offene Termine</p>
        <p>{profile.week.open || profile.week.openTrainings ? 'Vorläufig' : 'Abgeschlossen'}</p></div>
      <p className="muted compact">Revision {profile.today.revision} · berechnet {new Date(profile.today.calculatedAt).toLocaleString('de-DE',{timeZone:'Europe/Berlin'})}</p>
      <button className="ghost" onClick={() => { setViewing(profile.id); setView('today') }}>Tagesdetails <ChevronRight size={16}/></button>
    </section>)}</div>}
    {own && view === 'history' && <History key={own.id} info={own}/>}
    {view === 'settings' && <div className="stack">
      {panel === 'assessment' ? <AssessmentChat key={'assessment-'+active.id} name={active.name} slot={active.slot} send={send}
        updated={() => void refresh().catch((reason:Error) => setError(reason.message))}
        close={() => setPanel(undefined)} manual={() => open('goals')} openTraining={() => open('training')}/>
      : <section className="card panel assessment-entry"><div><h2>Eigenes Assessment</h2>
        <p className="muted compact">Besprich Ernährung und Training und vereinbare deine persönlichen Ziele und deinen Trainingsplan.</p></div>
        <button className="primary" onClick={openAssessment}><MessagesSquare size={17}/> {own?.today.goals ? 'Ziele besprechen' : 'Assessment öffnen'}</button>
      </section>}
      <section className="card panel"><div className="section-head"><h2>Dieses Gerät</h2><Settings size={19}/></div>
      <Field label="Person für Tageschecks"><select value={session.active.default_profile_id} disabled={busy} onChange={(event) => select(event.target.value,'device-default')}>
        {session.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></Field>
      <button className="ghost" onClick={() => open('evening')}><Moon size={17}/> Tagescheck</button>
    </section><SourcePanel key={active.id} active={active.id} day={displayDay||'2027-01-05'} send={send}/></div>}
  </main>
  <nav className="mobile-nav" aria-label="Mobile Navigation">{nav.map(({ key,label,Icon }) => <button key={key} aria-current={view === key ? 'page' : undefined}
    onClick={() => navigate(key)}><Icon size={21}/>{key === 'settings' ? 'Mehr' : label}</button>)}</nav></div>
}
function DownloadIcon() { return <ArrowDownToLine size={15}/> }
