import { z } from 'zod'
import { assessmentInput, assessmentPrompt, assessmentState, hasCompleteGoals, type AssessmentReply, type AssessmentState } from '@/domain/assessment'
import { variance } from '@/domain/nutrition'
import { actorFromContext, coachText } from '@/server/coach-adapter'
import { authorized, mutate } from '@/server/context'
import { effectiveGoals, saveGoals, today } from '@/server/dashboard'
import { coachingEquipment, readAssessmentTrainingPlan, saveAssessmentTrainingPlan } from '@/server/training-coach'
import { sql, type Tx } from '@/server/db'
import { asJson, canonical, digest, endpoint, HttpError, reply, sameOrigin } from '@/server/http'

async function readState(query:typeof sql|Tx, profileId:string):Promise<AssessmentState> {
  const [stored] = await query<{ assessment:unknown }[]>`SELECT answers->'assessment' AS assessment FROM onboarding_states
    WHERE profile_id=${profileId}`
  const previous = stored?.assessment ? assessmentState.parse(stored.assessment) : null
  return previous?.combined ? previous : { revision:previous?.revision ?? 0,turns:[],facts:{},combined:true }
}

async function storeState(tx:Tx, profileId:string, state:AssessmentState) {
  await tx`INSERT INTO onboarding_states(profile_id,answers) VALUES (${profileId},${asJson({ assessment:state })}::text::jsonb)
    ON CONFLICT(profile_id) DO UPDATE SET answers=onboarding_states.answers||EXCLUDED.answers,revision=onboarding_states.revision+1`
  return state
}

export function GET() {
  return endpoint(async () => {
    const ctx = await authorized()
    return reply(await readState(sql,ctx.active_profile_id))
  })
}

function approves(message:string) {
  return /^(?:ja[ ,]+)?(?:bitte )?(?:so )?(?:(?:die |meine )?ziele? )?(?:übernehmen|speichern|eintragen)(?: bitte)?[.!]?$/iu.test(message)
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
    const input = assessmentInput.parse(JSON.parse(raw))
    const [existing] = await sql<{ hash:string; result:AssessmentState }[]>`SELECT hash,result FROM idempotency
      WHERE profile_id=${ctx.active_profile_id} AND operation='assessment' AND key=${key}`
    if (existing) {
      if (existing.hash !== digest(canonical(input))) throw new HttpError(409,'Diese Anfrage wurde mit anderen Angaben bereits ausgeführt.')
      return reply(existing.result)
    }

    const current = await readState(sql,ctx.active_profile_id)
    if (current.revision !== input.revision) throw new HttpError(409,'Das Assessment wurde inzwischen geändert. Lade das Gespräch neu.')
    if (input.action === 'start' && current.turns.length) return reply(current)
    const message = input.action === 'turn' ? input.message : ''
    const approvesTraining = input.action === 'approve-training' || (!!current.trainingProposal &&
      /^(?:ja[ ,]+)?(?:bitte )?(?:den |meinen )?trainingsplan (?:übernehmen|speichern)(?: bitte)?[.!]?$/iu.test(message))
    const approved = input.action === 'approve' || (!!current.proposal && approves(message) && !current.trainingProposal)
    const day = today()
    const previous = await effectiveGoals(sql,ctx.active_profile_id,day)
    const [existingPlan,equipment] = await Promise.all([
      readAssessmentTrainingPlan(sql,ctx.active_profile_id),coachingEquipment(sql,ctx.household_id),
    ])
    let answer:AssessmentReply|undefined
    if (!approved && !approvesTraining) {
      const [profile] = await sql<{ name:string;slot:number }[]>`SELECT name,slot FROM profiles WHERE id=${ctx.active_profile_id}`
      const opening = assessmentPrompt(profile.name,profile.slot)
      const turn = await coachText({
        actor:await actorFromContext(ctx,day,crypto.randomUUID()),feature:'assessment',text:message || opening,
        context:{ profile:profile.name,day,current:current.saved ? previous?.payload ?? null : null,facts:current.facts,
          history:current.turns.slice(-12),pending:current.proposal?.goal ?? null,turn:message,
          equipment,trainingPlan:current.trainingSaved ? existingPlan?.plan ?? null : null,
          pendingTrainingPlan:current.trainingProposal ?? null },
      })
      if (turn?.kind !== 'assessment') throw new HttpError(503,'Hermes ist gerade nicht erreichbar. Deine bisherigen Antworten sind gespeichert.')
      answer = turn.payload
    }

    return reply(await mutate(request,'assessment',input,async (tx,active) => {
      const profileId = active.active_profile_id
      const state = await readState(tx,profileId)
      if (state.revision !== input.revision) throw new HttpError(409,'Das Assessment wurde inzwischen geändert. Lade das Gespräch neu.')
      const turns = [...state.turns]
      if (message) turns.push({ role:'user',text:message })
      if (approvesTraining) {
        const plan = state.trainingProposal
        if (!plan) throw new HttpError(409,'Es gibt gerade keinen offenen Trainingsplan.')
        const live = await readAssessmentTrainingPlan(tx,profileId)
        if ((live?.revision ?? null) !== state.trainingBaseline) throw new HttpError(409,'Dein Trainingsplan wurde geändert. Bitte den Coach um einen aktualisierten Vorschlag.')
        const inventory = await coachingEquipment(tx,active.household_id)
        if (plan.exercises.some(({equipment:label}) => label && !inventory.some(({label:device}) => device===label))) {
          throw new HttpError(409,'Die Geräteliste hat sich geändert. Bitte den Coach um einen aktualisierten Trainingsplan.')
        }
        const {revision} = await saveAssessmentTrainingPlan(tx,profileId,plan)
        if (!message) turns.push({role:'user',text:'Trainingsplan übernehmen'})
        turns.push({role:'coach',text:'Dein Plan ist gespeichert. Die Satztabelle findest du unter Training.'})
        if (!state.saved && !state.proposal && !state.facts.food) {
          turns.push({role:'coach',text:'Wie sieht ein typischer Essenstag bei dir aus?'})
        }
        return storeState(tx,profileId,{...state,revision:state.revision+1,turns:turns.slice(-24),
          trainingProposal:undefined,trainingBaseline:undefined,trainingSaved:revision})
      }
      if (approved) {
        const proposal = state.proposal
        if (!proposal) throw new HttpError(409,'Es gibt gerade keinen offenen Zielvorschlag.')
        if (proposal.goal.effective_from < today()) throw new HttpError(409,'Das Startdatum ist abgelaufen. Bitte den Coach um ein neues Startdatum.')
        const existingGoal = await effectiveGoals(tx,profileId,proposal.goal.effective_from)
        if ((existingGoal?.id ?? null) !== proposal.baseline) throw new HttpError(409,'Deine Ziele haben sich geändert. Bitte den Coach um einen aktualisierten Vorschlag.')
        const { id } = await saveGoals(tx,profileId,proposal.goal)
        if (!message) turns.push({ role:'user',text:'Ziele übernehmen' })
        turns.push({ role:'coach',text:'Deine Ziele sind gespeichert und erscheinen ab dem Startdatum im Dashboard.' })
        if (!state.trainingSaved && !state.trainingProposal && !state.facts.trainingGoal) {
          turns.push({role:'coach',text:'Was möchtest du mit deinem Krafttraining erreichen?'})
        }
        return storeState(tx,profileId,{ ...state, revision:state.revision+1, turns:turns.slice(-24),
          proposal:undefined, saved:{id,goal:proposal.goal} })
      }
      const result = answer!
      const facts = {...state.facts,...result.facts}
      let proposal = result.goals===null ? undefined : state.proposal
      let trainingProposal = result.trainingPlan===null ? undefined : state.trainingProposal
      let trainingBaseline = trainingProposal ? state.trainingBaseline : undefined
      let replyText = result.message
      const goal = result.goals
      if (goal) {
        if (!state.saved && (!facts.objective || !facts.food || !(facts.intake || facts.body))) {
          proposal = undefined
          replyText = !facts.objective ? 'Was möchtest du bei deiner Ernährung erreichen?'
            : !facts.food ? 'Wie sieht ein typischer Essenstag bei dir aus?' : 'Was weißt du über deine bisherige Energiezufuhr?'
        } else if (goal.effective_from < day || !hasCompleteGoals(goal) || variance(goal).exceeds) {
          proposal = undefined
          replyText = 'Der Vorschlag ist noch nicht stimmig. Bitte mich um einen aktualisierten Vorschlag mit Startdatum, kcal und allen drei Makros.'
        } else {
          const fresh = await effectiveGoals(tx,profileId,day)
          if (fresh?.id !== previous?.id) throw new HttpError(409,'Deine Ziele haben sich geändert. Lade das Gespräch neu.')
          const baseline = goal.effective_from === day ? fresh : await effectiveGoals(tx,profileId,goal.effective_from)
          proposal = { goal,baseline:baseline?.id ?? null }
        }
      }
      if (result.trainingPlan) {
        const plan = result.trainingPlan
        const missing = ([
          ['trainingGoal','Was möchtest du mit deinem Krafttraining erreichen?'],
          ['trainingSchedule','Wie oft und wie lange kannst du pro Woche trainieren?'],
          ['trainingExperience','Welche Erfahrung hast du bisher mit Krafttraining?'],
          ['trainingLimits','Gibt es Beschwerden oder Einschränkungen, die wir bei der Übungsauswahl berücksichtigen sollen?'],
          ['trainingPreferences','Welche Geräte oder Übungen möchtest du gern nutzen?'],
        ] as const).find(([key]) => !facts[key])
        const unavailable = plan.exercises.find(({equipment:label}) => label && !equipment.some(({label:device}) => device===label))
        const freshPlan = await readAssessmentTrainingPlan(tx,profileId)
        if (freshPlan?.revision !== existingPlan?.revision) throw new HttpError(409,'Dein Trainingsplan wurde geändert. Lade das Gespräch neu.')
        if (missing || unavailable) {
          trainingProposal = undefined
          trainingBaseline = undefined
          if (!goal || proposal) replyText = missing?.[1] ?? (!equipment.length
            ? 'Kannst du deine Geräteliste aus Obsidian hier übernehmen?'
            : 'Welches Gerät aus deiner bestätigten Liste möchtest du für diese Bewegung verwenden?')
        } else {
          trainingProposal = plan
          trainingBaseline = freshPlan?.revision ?? null
        }
      }
      turns.push({ role:'coach',text:replyText })
      return storeState(tx,profileId,{ ...state, revision:state.revision+1, turns:turns.slice(-24),
        facts,proposal,trainingProposal,trainingBaseline })
    }))
  })
}
