'use client'

import { exerciseIdentity, trainingRegions, type LoggedSet, type SavedTrainingPlan, type TrainingHistory } from '@/domain/training-coach'

type Update = (path:string, body:unknown) => void

function ExerciseRows({name,sets,target,reps,day,locked,write}: {
  name:string;sets:LoggedSet[];target:number;reps?:number;day:string;locked:boolean;write:Update
}) {
  const count = Math.max(target,sets.length)
  const rows = Array.from({length:count},(_,index) => sets[index])
  const formKey = sets.map(({sessionId,position,load,reps,reserve}) => [sessionId,position,load,reps,reserve].join(':')).join('|')
  return <form key={formKey} className="training-table-form" aria-label={'Sätze für '+name} onSubmit={(event) => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const edits = []
    const additions = []
    let firstBlank: number|undefined
    for (const [index,row] of rows.entries()) {
      const rawReps = String(fields.get('reps-'+index) ?? '').trim()
      const rawLoad = String(fields.get('load-'+index) ?? '').trim()
      if (!row && !rawReps && !rawLoad) { firstBlank ??= index;continue }
      if (!rawReps || !rawLoad || firstBlank!==undefined) {
        const input = event.currentTarget.elements.namedItem((firstBlank!==undefined || !rawReps ? 'reps-' : 'load-')+(firstBlank ?? index)) as HTMLInputElement
        input.setCustomValidity(firstBlank!==undefined ? 'Fülle zuerst die vorherige Satzzeile aus.' : 'Trage Wiederholungen und Last für diesen Satz ein.')
        input.reportValidity()
        return
      }
      const values = {load:Number(rawLoad.replace(',','.')),reps:Number(rawReps),reserve:row?.reserve ?? null}
      if (!row) additions.push(values)
      else if (values.load!==row.load || values.reps!==row.reps) {
        edits.push({sessionId:row.sessionId,position:row.position,previous:{load:row.load,reps:row.reps,reserve:row.reserve},values})
      }
    }
    if (edits.length || additions.length) write('training/edit-sets',{day,exercise:name,edits,additions,count:sets.length})
  }} onInput={(event) => {
    for (const field of event.currentTarget.querySelectorAll('input:invalid')) (field as HTMLInputElement).setCustomValidity('')
  }}>
    <table className="training-table">
      <thead><tr><th scope="col">Satz</th><th scope="col">Wdh.</th><th scope="col">kg</th></tr></thead>
      <tbody>{rows.map((row,index) => <tr key={row ? row.sessionId+':'+row.position : index}>
        <th scope="row">{index+1}</th>
        <td><input aria-label={name+' Satz '+(index+1)+' Wiederholungen'} name={'reps-'+index}
          type="number" min="1" max="500" required={!!row} defaultValue={row?.reps} placeholder={reps !== undefined ? String(reps) : undefined} disabled={locked}/></td>
        <td><input aria-label={name+' Satz '+(index+1)+' Last in kg'} name={'load-'+index}
          inputMode="decimal" pattern="[0-9]+([.,][0-9]+)?" required={!!row} defaultValue={row ? String(row.load).replace('.',',') : undefined} disabled={locked}/></td>
      </tr>)}</tbody>
    </table>
    <button className="primary" disabled={locked}>Sätze speichern</button>
  </form>
}

export function TrainingSetTable({plan,history,day,locked,updated,openAssessment}: {
  plan:SavedTrainingPlan|null;history:TrainingHistory[];day:string;locked:boolean;updated:Update;openAssessment:()=>void
}) {
  const logged = new Map(history.filter((entry) => entry.day===day).map((entry) => [exerciseIdentity(entry.exercise),entry]))
  const planned = new Set(plan?.plan.exercises.map(({exercise}) => exerciseIdentity(exercise)))
  const extra = [...logged].filter(([key]) => !planned.has(key))
  return <article className="inset training-set-table" aria-labelledby="training-table-title">
    <div><h3 id="training-table-title">Mein Trainingsplan</h3>
      {plan ? <p className="muted compact">{plan.plan.daysPerWeek} × pro Woche · {plan.plan.minutes} Min. je Einheit</p>
        : <button className="ghost" type="button" onClick={openAssessment}>Assessment für Ernährung und Training öffnen</button>}
    </div>
    {!!(plan || extra.length) && <p className="muted compact">Bei Kurzhanteln gilt kg pro Hantel, beim Seilzug die Anzeige am Gerät. Für Übungen ohne Zusatzlast trage 0 kg ein.</p>}
    {plan && trainingRegions.map((region) => {
      const exercises = plan.plan.exercises.filter((entry) => entry.region===region)
      if (!exercises.length) return null
      return <section key={region}><h4>{region}</h4>
        {exercises.map((entry) => <div key={entry.exercise} className="training-table-exercise">
          <h5>{entry.exercise}</h5>
          <p className="muted compact">Ziel {entry.sets} × {entry.reps}{entry.equipment ? ' · '+entry.equipment : ''}</p>
          <form className="training-table-count" key={plan.revision} onSubmit={(event) => {
            event.preventDefault()
            const data=new FormData(event.currentTarget)
            updated('training/plan/set-count',{revision:plan.revision,exercise:entry.exercise,sets:Number(data.get('sets'))})
          }}>
            <label>Soll-Sätze <input name="sets" aria-label={'Soll-Sätze für '+entry.exercise} type="number" min="1" max="6"
              defaultValue={entry.sets} required disabled={locked}/></label>
            <button type="submit" className="ghost" disabled={locked}>Satzzahl ändern</button>
          </form>
          <ExerciseRows name={entry.exercise} sets={logged.get(exerciseIdentity(entry.exercise))?.sets ?? []}
            target={entry.sets} reps={entry.reps} day={day} locked={locked} write={updated}/>
        </div>)}
      </section>
    })}
    {!!extra.length && <section><h4>{plan ? 'Weitere Übungen dieses Tages' : 'Sätze dieses Tages'}</h4>
      {extra.map(([key,entry]) => <div key={key} className="training-table-exercise"><h5>{entry.exercise}</h5>
        <ExerciseRows name={entry.exercise} sets={entry.sets} target={entry.sets.length} day={day} locked={locked} write={updated}/>
      </div>)}
    </section>}
  </article>
}
