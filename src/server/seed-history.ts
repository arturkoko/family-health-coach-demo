import { sql } from './db'
import { asJson } from './http'
import { rescore, saveGoals } from './dashboard'
import type { Goals, Nutrition } from '@/domain/nutrition'
import { dayOffset } from '@/domain/time'

export async function seedHistory(userId: string) {
  await sql.begin(async (tx) => {
    const people = await tx<{ id: string; slot: number }[]>`SELECT p.id,p.slot FROM profiles p JOIN households h ON h.id=p.household_id
      WHERE h.auth_user_id=${userId} ORDER BY p.id FOR UPDATE OF p`
    for (const profile of people) {
      const [previous] = await tx`SELECT id FROM goal_versions WHERE profile_id=${profile.id} LIMIT 1`
      if (previous) continue
      const first = profile.slot === 1
      const values = first ? [2000,150,215,60] : [1800,120,195,60]
      const goal: Goals = { effective_from:'2027-01-04', objective:'Gewicht halten', weight_target_kg:null,
        energy_kcal:values[0], protein_g:values[1], carbs_g:values[2], fat_g:values[3], ranges:{
          energy_kcal:{ min:values[0]-100, max:values[0]+100 }, protein_g:{ min:values[1], max:null },
          carbs_g:{ min:values[2]-15, max:values[2]+15 }, fat_g:{ min:55,max:65 },
        } }
      await saveGoals(tx,profile.id,goal)
      const consumed: Array<[string,string,Nutrition]> = first ? [
        ['2027-01-04','Tagesprotokoll · Montag',{ energy_kcal:1930, protein_g:153, carbs_g:203, fat_g:56 }],
        ['2027-01-05','Skyr mit Hafer und Beeren',{ energy_kcal:430, protein_g:35, carbs_g:48, fat_g:12 }],
        ['2027-01-05','Ofengemüse mit Reis',{ energy_kcal:920, protein_g:60, carbs_g:82, fat_g:38 }],
      ] : [
        ['2027-01-04','Tagesprotokoll · Montag',{ energy_kcal:1760, protein_g:124, carbs_g:185, fat_g:68 }],
        ['2027-01-05','Joghurt und Apfel',{ energy_kcal:340, protein_g:23, carbs_g:42, fat_g:12 }],
        ['2027-01-05','Linsenbowl mit Gemüse',{ energy_kcal:780, protein_g:55, carbs_g:80, fat_g:32 }],
      ]
      for (const [day,label,nutrition] of consumed) await tx`INSERT INTO meals (profile_id,day,label,payload)
        VALUES (${profile.id},${day},${label},${asJson({ nutrition, origin:'synthetic' })}::text::jsonb)`
      await tx`INSERT INTO day_status VALUES (${profile.id},'2027-01-04',true) ON CONFLICT DO NOTHING`
      await tx`INSERT INTO habit_entries (profile_id,day,kind,amount) VALUES (${profile.id},'2027-01-05','water',${first ? 750 : 650})`
      const [source] = await tx`INSERT INTO connections (profile_id,source,external_identity,token_hash)
        VALUES (${profile.id},'withings-ha',${'synthetic-'+profile.id},${'unusable-'+profile.id}) RETURNING id`
      await tx`INSERT INTO health_sync_status (connection_id,profile_id,last_success_at,data_through)
        VALUES (${source.id},${profile.id},'2027-01-05T07:40:00+01:00','2027-01-05')`
      for (let index=0; index<7; index++) {
        const measured = dayOffset('2027-01-05',-index)+'T07:30:00+01:00'
        await tx`INSERT INTO weigh_ins (profile_id,connection_id,measurement_id,metric,value,measured_at,observed_at) VALUES
          (${profile.id},${source.id},${'demo-'+index},'weight_kg',${(first ? 81.1 : 64.3)+index*.08},${measured},${measured}),
          (${profile.id},${source.id},${'demo-'+index},'fat_kg',${(first ? 15.3 : 15.9)+index*.05},${measured},${measured}),
          (${profile.id},${source.id},${'demo-'+index},'muscle_kg',${(first ? 36.2 : 27.1)-index*.03},${measured},${measured})`
      }
      await rescore(tx,profile.id,'2027-01-04')
      await rescore(tx,profile.id,'2027-01-05')
    }
  })
}
