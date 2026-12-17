import { z } from 'zod'
import { daySchema } from '@/domain/nutrition'
import { exerciseIdentity, suggestTrainingLoad, trainingBookingQuestion, trainingInput, type TrainingCoachState } from '@/domain/training-coach'
import { actorFromContext, coachText } from '@/server/coach-adapter'
import { authorized, mutate } from '@/server/context'
import { today } from '@/server/dashboard'
import { sql } from '@/server/db'
import { canonical, digest, endpoint, HttpError, reply, sameOrigin } from '@/server/http'
import { appendTrainingSets, coachingAssessmentFacts, coachingEquipment, exerciseHistory, readAssessmentTrainingPlan, readCoachState, saveCoachState } from '@/server/training-coach'

export function GET(request:Request) {
  return endpoint(async () => {
    const ctx = await authorized()
    const query = new URL(request.url).searchParams
    const day = daySchema.parse(query.get('date') ?? today())
    const days = Number(z.enum(['30','90','365']).parse(query.get('days') ?? '90'))
    const [state,equipment,history,plan] = await Promise.all([
      readCoachState(sql,ctx.active_profile_id),coachingEquipment(sql,ctx.household_id),exerciseHistory(sql,ctx.active_profile_id,day,days),readAssessmentTrainingPlan(sql,ctx.active_profile_id),
    ])
    return reply({state,equipment,history,plan})
  })
}

export function POST(request:Request) {
  return endpoint(async () => {
    sameOrigin(request)
    const ctx = await authorized()
    if (String(ctx.revision) !== request.headers.get('x-context-revision')) throw new HttpError(409,'Die aktive Person hat gewechselt.')
    const key = z.string().min(8).max(100).parse(request.headers.get('idempotency-key'))
    if (Number(request.headers.get('content-length')) > 10_000) throw new HttpError(413,'Die Nachricht ist zu groß.')
    const raw = await request.text()
    if (raw.length > 10_000) throw new HttpError(413,'Die Nachricht ist zu groß.')
    const input = trainingInput.parse(JSON.parse(raw))
    const [cached] = await sql<{hash:string;result:TrainingCoachState}[]>`SELECT hash,result FROM idempotency
      WHERE profile_id=${ctx.active_profile_id} AND operation='training-coach' AND key=${key}`
    if (cached) {
      if (cached.hash !== digest(canonical(input))) throw new HttpError(409,'Diese Anfrage enthält inzwischen andere Daten.')
      return reply(cached.result)
    }
    const current = await readCoachState(sql,ctx.active_profile_id)
    if (current.revision !== input.revision) throw new HttpError(409,'Das Trainingsgespräch wurde inzwischen geändert. Lade es neu.')
    const [equipment,history,savedPlan,assessment] = input.action === 'turn' ? await Promise.all([
      coachingEquipment(sql,ctx.household_id),exerciseHistory(sql,ctx.active_profile_id,input.day,365),
      readAssessmentTrainingPlan(sql,ctx.active_profile_id),coachingAssessmentFacts(sql,ctx.active_profile_id),
    ]) : [[],[],null,undefined] as const
    const plan = savedPlan?.plan
    const clarification = current.clarification?.day === input.day ? current.clarification : undefined
    const check = clarification?.loadCheck
    const explicitLoad = input.action === 'turn' && check
      ? /^(?:es (?:waren|war) |genau |tatsächlich )?(\d+(?:[,.]\d+)?)\s*(?:kg|kilo)(?:\s+(?:pro|je) (?:hantel|kurzhantel|seite))?[.!]?$/iu.exec(input.message)
      : null
    const measured = explicitLoad ? Number(explicitLoad[1].replace(',','.')) : null
    const resolved = check && measured!==null && (measured===check.load || measured===check.suggested)
      ? check.sets.map((set) => exerciseIdentity(set.exercise)===exerciseIdentity(check.exercise) && set.load===check.load
        ? {...set,load:measured} : set)
      : undefined
    const answer = input.action === 'turn' && !resolved ? await coachText({
      actor:await actorFromContext(ctx,input.day,crypto.randomUUID()),feature:'training_chat',text:input.message,
      context:{ preferences:current.preferences, history:current.turns.slice(-12), equipment,plan,assessment,clarification,
        sets:history.slice(0,40).map(({exercise,day,sets}) => ({exercise,day,sets:sets.map(({load,reps,reserve}) => ({load,reps,reserve}))})),
        day:input.day },
    }) : undefined
    if (input.action === 'turn' && !resolved && answer?.kind !== 'training_chat') {
      throw new HttpError(503,'Der Trainings-Coach ist gerade nicht erreichbar. Du kannst deine Sätze direkt erfassen.')
    }

    return reply(await mutate(request,'training-coach',input,async (tx,active) => {
      const state = await readCoachState(tx,active.active_profile_id)
      if (state.revision !== input.revision) throw new HttpError(409,'Das Trainingsgespräch wurde inzwischen geändert. Lade es neu.')
      const turns = [...state.turns]
      if (input.action === 'discard') return saveCoachState(tx,active.active_profile_id,{...state,revision:state.revision+1,pending:undefined,lastLogged:0})
      if (input.action === 'confirm') {
        if (!state.pending || state.pending.day !== input.day) throw new HttpError(409,'Öffne den Tag des vorgeschlagenen Satzprotokolls.')
        const {count} = await appendTrainingSets(tx,active,state.pending.day,state.pending.sets)
        turns.push({role:'coach',text:count === 1 ? 'Ein Satz ist gespeichert.' : `${count} Sätze sind gespeichert.`})
        return saveCoachState(tx,active.active_profile_id,{ ...state, revision:state.revision+1, turns:turns.slice(-24),pending:undefined,lastLogged:count })
      }
      const livePlan = await readAssessmentTrainingPlan(tx,active.active_profile_id)
      if (livePlan?.revision !== savedPlan?.revision) throw new HttpError(409,'Dein Trainingsplan wurde geändert. Lade das Training erneut.')
      const payload = answer?.kind === 'training_chat' ? answer.payload : undefined
      let question = trainingBookingQuestion(payload)
      let nextClarification:TrainingCoachState['clarification']
      const proposed = payload?.performed?.map((set) => {
        const planned=plan?.exercises.find((item) => exerciseIdentity(item.exercise)===exerciseIdentity(set.exercise))
        return {...set,exercise:planned?.exercise ?? set.exercise,equipment:planned?.equipment ?? set.equipment}
      })
      const performed = resolved ?? proposed?.map(({exercise,load,reps,reserve}) => ({exercise,load,reps,reserve}))
      if (!question && proposed) {
        const mismatches = proposed.flatMap((set) => {
          const device = equipment.find((item) => item.label===set.equipment)
          return device?.loads.length && set.load>0 && !device.loads.includes(set.load) ? [{set,device}] : []
        })
        const first = mismatches[0]
        if (first && performed) {
          const {set,device} = first
          const suggested = device.loads.reduce((best,value) => Math.abs(value-set.load)<Math.abs(best-set.load) ? value : best)
          const oneLoad = mismatches.every((item) => item.set.load===set.load &&
            exerciseIdentity(item.set.exercise)===exerciseIdentity(set.exercise))
          const kg = (load:number) => load.toLocaleString('de-DE',{maximumFractionDigits:3})+' kg'
          question = oneLoad
            ? `Meinst du bei „${set.exercise}“ ${kg(set.load)} oder die eingetragene Laststufe ${kg(suggested)}? Antworte mit dem tatsächlichen Gewicht in kg.`
            : 'Mehrere genannte Gewichte weichen von der Geräteliste ab. Kannst du die tatsächlichen Gewichte für die Übungen einzeln angeben?'
          if (oneLoad) nextClarification = {day:input.day,message:input.message,question,
            loadCheck:{sets:performed,exercise:set.exercise,load:set.load,suggested}}
        }
      }
      if (question && !nextClarification) nextClarification = {day:input.day,
        message:clarification ? `${clarification.message} ${input.message}`.slice(-1200) : input.message,question}
      const count = !question && performed ? (await appendTrainingSets(tx,active,input.day,performed)).count : 0
      const message = question ?? (count ? count===1 ? 'Ein Satz ist gespeichert.' : `${count} Sätze sind gespeichert.` : payload?.message)
      if (!message) throw new HttpError(503,'Der Trainings-Coach ist gerade nicht erreichbar.')
      turns.push({role:'user',text:input.message},{role:'coach',text:message})
      return saveCoachState(tx,active.active_profile_id,{
        ...state, revision:state.revision+1, turns:turns.slice(-24), preferences:{...state.preferences,...payload?.preferences},
        clarification:nextClarification,lastLogged:count,
        recommendation:payload?.recommendation ? suggestTrainingLoad(payload.recommendation,equipment,history,input.day) : state.recommendation,
      })
    }))
  })
}
