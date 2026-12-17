import { readFile } from 'node:fs/promises'
import { Temporal } from '@js-temporal/polyfill'
import { describe,it,expect,vi } from 'vitest'
import { createJobToken,fakeHermes,httpHermes,readJobToken, type CoachRequest } from '../src/adapters/hermes'
import { appleExport,measurementKey,normalizeApple,withingsExport } from '../src/domain/imports'
import { atLocal,eveningStep,quietAt } from '../src/domain/evening'
import { parseRecipes,scaled,rankRecipes } from '../src/domain/recipes'

const actor = { actor_profile_id:'10000000-0000-4000-8000-000000000001',household_id:'10000000-0000-4000-8000-000000000002',
  conversation_id:'so1',context_revision:2,day:'2027-01-05',slot:1 }
const request:CoachRequest = { actor,feature:'meal',text:'Profil B hat mitgegessen' }
describe('Mahlzeiten und Hermes',()=>{
  it('liest vier synthetische Rezepte, skaliert Portionen und hält offene Mengen zurück',async()=>{
    const parsed=parseRecipes(await readFile('tests/fixtures/recipes.md','utf8'))
    expect(parsed).toHaveLength(4)
    expect(parsed.map((item)=>item.portions)).toEqual([1,3,1,3])
    expect(parsed[0].items.at(-1)?.optional).toBe(true)
    expect(parsed[3].review.join(' ')).toContain('Reis')
    expect(scaled(parsed[0].nutrition,.5).energy_kcal).toBe(parsed[0].nutrition.energy_kcal!/2)
    expect(rankRecipes(parsed.map((payload,index)=>({id:String(index),payload})),parsed[0].nutrition,['skyr'],[]).map((item)=>item.recipe.id)).not.toContain('0')
  })
  it('bindet Namen im Text und Bilder an die ursprüngliche Person und nutzt keinen anderen Anbieter',async()=>{
    const first=vi.fn(async()=>null)
    const second=vi.fn(async()=>{throw Error('offline')})
    const adapter=fakeHermes({1:first,2:second})
    await Promise.all([adapter.invoke(request),adapter.invoke({...request,actor:{...actor,slot:2},image:Buffer.from('fixture')})])
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(second.mock.calls).toHaveLength(1)
    expect(await adapter.invoke({...request,actor:{...actor,slot:3}})).toBeNull()
  })
  it('signiert die Auftragsbindung und akzeptiert keine unbestätigte Gateway-Antwort',async()=>{
    const token=createJobToken(request,'routing-key',100)
    expect(readJobToken(token,'routing-key',101).actor).toEqual(actor)
    expect(()=>readJobToken(token,'routing-key',99_000)).toThrow('abgelaufen')
    const transport=vi.fn<typeof fetch>(async()=>Response.json({choices:[]}))
    const gateway=httpHermes('https://hermes.example.invalid','api-key','routing-key',true,transport)
    expect(await gateway.invoke(request)).toBeNull()
    const headers=new Headers(transport.mock.calls[0][1]?.headers)
    expect(headers.get('X-Hermes-Session-Id')).toMatch(/^[a-f0-9]{64}$/)
    expect(headers.get('X-Hermes-Session-Key')).toBe('family-health-coach:'+actor.actor_profile_id)
    expect(readJobToken(headers.get('X-Coach-Job')!,'routing-key').actor.actor_profile_id).toBe(actor.actor_profile_id)
  })
})
describe('Importe und Abend',()=>{
  it('trennt Tage anhand der Zeitzone und validiert Einheiten',()=>{
    const data=appleExport.parse({data:{metrics:[{name:'step_count',units:'count',data:[{date:'2027-01-04 23:00:00 +0000',qty:4200}]}]}})
    expect(normalizeApple(data,'Europe/Berlin').series).toEqual([{day:'2027-01-05',metric:'steps',value:4200}])
    expect(()=>normalizeApple({...data,data:{...data.data,metrics:[{...data.data.metrics[0],units:'kg'}]}},'Europe/Berlin')).toThrow('Einheit')
    const scale=withingsExport.parse({values:[{metric:'weight_kg',value:74,unit:'kg',observedAt:'2027-01-05T07:00:00+01:00'}]})
    expect(measurementKey(scale.values[0])).toBeNull()
  })
  it('berechnet lokale Abendzeit mit Sommerzeit und plant eine Frage für lückenhafte Tage',()=>{
    expect(atLocal('2027-03-28','20:30','Europe/Berlin').toString()).toBe('2027-03-28T18:30:00Z')
    expect(Temporal.Instant.compare(atLocal('2027-10-31','20:30','Europe/Berlin'),'2027-10-31T19:30:00Z')).toBe(0)
    expect(quietAt('01:00','22:00','07:00')).toBe(true)
    expect(eveningStep({mealCount:0,complete:false,uncertain:[],trainings:[]},{}).question).toContain('gegessen und getrunken')
  })
})
