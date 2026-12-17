import { describe, it, expect } from 'vitest'
import { type DayCard, type Goals, macroEnergy, metricStatus, score, weekSummary, totals, variance } from '../src/domain/nutrition'
import { localDay, weekDays } from '../src/domain/time'

const goal: Goals = {
  energy_kcal:2000,protein_g:150,carbs_g:215,fat_g:60,
  effective_from:'2027-01-04', objective:'Gewicht halten', weight_target_kg:null,
  ranges:{ energy_kcal:{min:1900,max:2100},protein_g:{min:150,max:null},carbs_g:{min:200,max:230},fat_g:{min:55,max:65} },
}
describe('synthetische Soll/Ist-Abnahme', () => {
  it('rechnet Makros und Tagesreste anhand bestätigter Werte', () => {
    expect(macroEnergy(goal)).toBe(2000)
    expect(variance(goal).exceeds).toBe(false)
    const actual = { energy_kcal:1350,protein_g:95,carbs_g:130,fat_g:50 }
    expect(Object.keys(actual).map((key) => goal[key as keyof typeof actual]! - actual[key as keyof typeof actual])).toEqual([650,55,85,10])
    expect(totals([]).energy_kcal).toBeNull()
  })
  it('summiert wechselnde Tagesziele und lässt offene Tage sichtbar', () => {
    const days: DayCard[] = weekDays(goal.effective_from).map((day,index) => ({
      day, profileId:'test',version:'test',goals:goal,total:{ energy_kcal:[2000,2000,1350][index] ?? null,protein_g:null,carbs_g:null,fat_g:null },
      uncertain:[], complete:false,mealCount:0,trainings:[],score:{ achieved:0,eligible:0,openTrainings:0 },revision:1,calculatedAt:'',
    }))
    expect(weekSummary(days)).toMatchObject({ remaining:8650, open:7 })
    for (const day of days.slice(3)) day.goals = { ...goal, energy_kcal:2100 }
    expect(weekSummary(days)).toMatchObject({ budget:14400, remaining:9050 })
  })
  it('wertet relative Zielbereiche und das bestätigte Training', () => {
    const actual = { energy_kcal:2000,protein_g:151,carbs_g:215,fat_g:74 }
    expect(metricStatus(actual.fat_g,goal.ranges.fat_g,true)).toBe('über Zielbereich')
    expect(actual.fat_g-goal.ranges.fat_g!.max!).toBe(9)
    expect(score(goal,actual,true,[{ id:'t',label:'Training',due:true,status:'ausgelassen' }])).toMatchObject({ achieved:3, eligible:5 })
    expect(score(goal,actual,true,[{ id:'t',label:'Training',due:true,status:'erledigt' }])).toMatchObject({ achieved:4, eligible:5 })
    expect(score(goal,actual,false,[]).eligible).toBe(0)
  })
  it('verwendet Berliner Kalendertage über die Zeitumstellung hinweg', () => {
    expect(localDay('2027-03-28T22:30:00Z')).toBe('2027-03-29')
    expect(localDay('2027-10-31T22:30:00Z')).toBe('2027-10-31')
    expect(weekDays('2027-03-28')).toEqual(['2027-03-22','2027-03-23','2027-03-24','2027-03-25','2027-03-26','2027-03-27','2027-03-28'])
  })
})
