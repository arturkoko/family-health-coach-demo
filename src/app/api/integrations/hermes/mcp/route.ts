import { z } from 'zod'
import { mealEstimate, readJobToken } from '@/adapters/hermes'
import { context, type Context } from '@/server/context'
import { sql } from '@/server/db'
import { calculateDay, readDashboard } from '@/server/dashboard'
import { activeRecipes } from '@/server/meals'
import { trainingState } from '@/server/training'
import { asJson, HttpError, reply } from '@/server/http'
import { trainingCoachReply } from '@/domain/training-coach'
import { assessmentReply } from '@/domain/assessment'
import { goalsSchema } from '@/domain/nutrition'

const tools = {
  get_onboarding_state:'Liest Antworten der anfragenden Person.',get_day_summary:'Liest den gebundenen Tag.',
  get_household_comparison:'Liest die Haushaltsbilanzen am gebundenen Tag.',get_evening_state:'Liest den gebundenen Tagescheck.',
  find_recipes:'Liest geprüfte Rezeptportionen.',get_equipment:'Liest bestätigte Geräte.',get_training_history:'Liest das eigene Satzprotokoll.',
  read_meal_input:'Liest Metadaten einer kurzlebigen Mahlzeitanfrage.',
  propose_training_chat:'Prüft die Antwort des profilgebundenen Trainings-Coachs.',
  propose_assessment:'Prüft eine Antwort für das profilgebundene Assessment.',
  propose_goals:'Prüft einen Zielentwurf und übergibt ihn zur App-Vorschau.',
  propose_meal:'Prüft einen Mahlzeitenentwurf und übergibt ihn zur App-Vorschau.',
  propose_training:'Prüft einen Trainingsvorschlag und übergibt ihn zur App-Vorschau.',
  propose_evening_update:'Prüft die Frage im Tagescheck und übergibt sie zur App-Vorschau.',
  get_draft_status:'Liest den Status eines eigenen Entwurfs.',
} as const
const tool = z.enum(Object.keys(tools) as [keyof typeof tools,...(keyof typeof tools)[]])
const proposal = z.object({ payload:z.unknown() })
const payloadSchema = {
  goals:goalsSchema,
  assessment:assessmentReply,
  training_chat:trainingCoachReply,
  meal:mealEstimate,
  training:z.object({suggestion:z.string().min(1).max(300)}),
  evening:z.object({question:z.string().min(1).max(240)}),
}
export async function POST(request:Request) {
  const key = process.env.HERMES_ROUTING_KEY
  if (process.env.COACH_MODE==='demo' || !key || process.env.HERMES_ACTOR_ROUTING!=='verified') return reply({error:'Schnittstelle nicht aktiv.'},404)
  if (request.headers.has('origin') && request.headers.get('origin') !== process.env.BETTER_AUTH_URL) return reply({error:'Origin nicht erlaubt.'},403)
  const ref = request.headers.get('x-coach-job')
  try {
    const job = ref ? readJobToken(ref,key) : null
    if (!job) throw new HttpError(401,'Auftragsreferenz fehlt.')
    if (job.feature === 'transcription') throw new HttpError(403,'Eine Transkription hat keinen Datenzugriff.')
    const { actor } = job
    const ctx = actor.session_id ? await context(actor.session_id) : undefined
    if (!ctx || ctx.active_profile_id!==actor.actor_profile_id || ctx.revision!==actor.context_revision || ctx.household_id!==actor.household_id) {
      throw new HttpError(409,'Gesprächskontext wurde geändert.')
    }
    const input = z.object({ id:z.union([z.string(),z.number(),z.null()]).optional(),method:z.string(),
      params:z.object({name:tool.optional(),arguments:z.record(z.string(),z.unknown()).optional()}).optional() }).parse(await request.json())
    const respond = (result:unknown) => reply({ jsonrpc:'2.0',id:input.id??null,result })
    if (input.method==='initialize') return respond({ protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{ name:'family-health-coach',version:'0.1.0' } })
    if (input.method==='notifications/initialized') return new Response(null,{status:202,headers:{'Cache-Control':'private, no-store'}})
    if (input.method==='tools/list') return respond({tools:Object.entries(tools).map(([name,description])=>({
      name,description,inputSchema:{type:'object',properties:name.startsWith('propose_')?{payload:{type:'object'}}:name==='get_draft_status'?{id:{type:'string'}}:{},
        required:name.startsWith('propose_')?['payload']:name==='get_draft_status'?['id']:[]},
    }))})
    if (input.method!=='tools/call'||!input.params?.name) return reply({jsonrpc:'2.0',id:input.id,error:{code:-32601,message:'Methode nicht verfügbar.'}},400)
    if ((job.feature === 'assessment' && input.params.name !== 'propose_assessment') ||
        (job.feature === 'training_chat' && input.params.name !== 'propose_training_chat')) {
      throw new HttpError(403,'Das Gespräch verwendet ausschließlich den übergebenen Profilkontext.')
    }
    const result = await runTool(input.params.name,input.params.arguments ?? {},ctx,actor.day,job.feature)
    return respond({content:[{type:'text',text:asJson(result)}]})
  } catch (reason) {
    return reply({error:reason instanceof HttpError?reason.message:'Ungültiger Hermes-Auftrag.'},reason instanceof HttpError?reason.status:422)
  }
}
async function runTool(name:keyof typeof tools,args:Record<string,unknown>,ctx:Context,day:string,feature:keyof typeof payloadSchema) {
  switch(name) {
    case 'get_onboarding_state':
      return (await sql`SELECT answers,revision FROM onboarding_states WHERE profile_id=${ctx.active_profile_id}`)[0]??{}
    case 'get_day_summary':return calculateDay(sql,ctx.active_profile_id,day)
    case 'get_household_comparison':return (await readDashboard(ctx,day)).cards
    case 'get_evening_state':return (await sql`SELECT day::text,state,answers FROM evening_sessions WHERE profile_id=${ctx.active_profile_id} AND day=${day}`)[0]??{}
    case 'find_recipes':return (await activeRecipes(ctx.household_id,ctx.active_profile_id)).filter((item)=>item.payload.review.length===0)
    case 'get_equipment':return (await trainingState(ctx,day)).equipment
    case 'get_training_history':return (await trainingState(ctx,day)).sessions
    case 'read_meal_input':return { day, feature, image:'Eine freigegebene Bildreferenz gehört nur zum laufenden Hermes-Aufruf.' }
    case 'get_draft_status':return (await sql`SELECT kind,revision,expires_at,accepted_at FROM coach_drafts
      WHERE id=${z.uuid().parse(args.id)} AND profile_id=${ctx.active_profile_id} AND session_id=${ctx.session_id}`)[0]??{}
    default: {
      const kind = { propose_training_chat:'training_chat',propose_assessment:'assessment',propose_goals:'goals',propose_meal:'meal',propose_training:'training',propose_evening_update:'evening' }[name] as keyof typeof payloadSchema
      if (kind!==feature) throw new HttpError(403,'Entwurf passt nicht zum Auftrag.')
      return { kind,payload:payloadSchema[kind].parse(proposal.parse(args).payload) }
    }
  }
}
