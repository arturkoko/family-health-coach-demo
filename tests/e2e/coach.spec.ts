import { expect, test, type Page } from '@playwright/test'

async function openCoach(page: Page, name: string) {
  await page.goto('/')
  await expect(page.getByRole('heading',{ name:'Hallo, Profil A' })).toBeVisible()
  await expect(page.getByLabel('Passwort')).toHaveCount(0)
  if (name !== 'Profil A') await page.getByRole('button',{name,exact:true}).click()
  await expect(page.getByRole('heading',{ name:'Hallo, '+name })).toBeVisible()
  await expect(page.getByRole('heading',{ name:'Makros' })).toBeVisible()
  if (name !== 'Profil A') {
    const { active } = await page.request.get('/api/v1/session/status').then((r) => r.json())
    expect((await page.request.post('/api/v1/session/device-default',{
      data:{ profileId:active.active_profile_id,revision:active.revision },
    })).ok()).toBeTruthy()
  }
}
test('zwei Geräte, private Antworten und genau eine Aktivierung pro Entwurf', async ({ browser, baseURL }, testInfo) => {
  const options = { ...testInfo.project.use, baseURL }
  const first = await browser.newContext(options)
  const second = await browser.newContext(options)
  const profileA = await first.newPage()
  const profileB = await second.newPage()
  await Promise.all([openCoach(profileA,'Profil A'),openCoach(profileB,'Profil B')])
  const status = await profileA.request.get('/api/v1/session/status')
  const snapshot = await status.json()
  expect((await profileA.request.get('/api/v1/today')).headers()['cache-control']).toContain('no-store')
  const anonymous = await browser.newContext({ baseURL })
  expect((await anonymous.request.get('/api/v1/today')).status()).toBe(401)
  await anonymous.close()
  const revision = String(snapshot.active.revision)
  const create = await profileA.request.post('/api/v1/drafts', { headers: { 'X-Context-Revision':revision,'Idempotency-Key':crypto.randomUUID() },
    data:{ kind:'goals', payload:{ objective:'Gewicht halten', effective_from:'2027-01-13',weight_target_kg:null, energy_kcal:2000, protein_g:150, carbs_g:215, fat_g:60, ranges:{} } } })
  expect(create.ok()).toBeTruthy()
  const draft = await create.json()
  const confirms = await Promise.all([1,2].map(() => profileA.request.post('/api/v1/drafts/'+draft.id+'/confirm',{
    headers:{ 'X-Context-Revision':revision,'Idempotency-Key':crypto.randomUUID() },
    data:{ revision:draft.revision,payload_hash:draft.payload_hash },
  })))
  expect(confirms.every((response) => response.ok())).toBeTruthy()
  expect(await confirms[0].json()).toEqual(await confirms[1].json())
  await profileA.getByRole('button',{name:'Profil B',exact:true}).click()
  await expect(profileA.getByRole('heading',{ name:'Hallo, Profil B' })).toBeVisible()
  await expect(profileB.getByRole('heading',{ name:'Hallo, Profil B' })).toBeVisible()
  expect((await profileB.request.get('/api/v1/session/status').then((r) => r.json())).active.revision).toBe(2)
  expect((await profileA.request.post('/api/v1/habits',{ headers:{ 'X-Context-Revision':revision,'Idempotency-Key':crypto.randomUUID() },
    data:{ day:'2027-01-05',kind:'water',amount:250 } })).status()).toBe(409)
  await first.close()
  await second.close()
})

test('synthetischer Durchlauf von Mahlzeit über Importe und Kalender bis zum Abend', async ({ browser, baseURL },testInfo) => {
  test.setTimeout(60_000)
  const options={...testInfo.project.use,baseURL}
  const profileAContext=await browser.newContext(options)
  const profileBContext=await browser.newContext(options)
  const profileA=await profileAContext.newPage()
  const profileB=await profileBContext.newPage()
  await Promise.all([openCoach(profileA,'Profil A'),openCoach(profileB,'Profil B')])
  if (process.env.COACH_SCREENSHOT) await profileA.screenshot({path:process.env.COACH_SCREENSHOT,fullPage:true})
  const forPage = async (page:Page)=>{
    const state=await page.request.get('/api/v1/session/status').then((r)=>r.json())
    const write=async(path:string,data:unknown,method='POST',code=200)=>{
      const response=await page.request.fetch('/api/v1/'+path,{method,headers:{ 'X-Context-Revision':String(state.active.revision),'Idempotency-Key':crypto.randomUUID()},data})
      const result=await response.json()
      expect(response.status(),path+' '+JSON.stringify(result)).toBe(code)
      return result
    }
    const read=async(path:string)=>{
      const response=await page.request.get('/api/v1/'+path)
      const result=await response.json()
      expect(response.ok(),path+' '+JSON.stringify(result)).toBeTruthy()
      return result
    }
    return {read,write,id:String(state.active.active_profile_id)}
  }
  const a=await forPage(profileA),t=await forPage(profileB)
  const day='2027-01-05'
  const nutrition={energy_kcal:190,protein_g:12,carbs_g:26,fat_g:4}
  const manual=await a.write('meals',{label:'Synthetischer Snack',day,nutrition})
  await a.write('meals/'+manual.id,{revision:1,meal:{label:'Synthetischer Snack',day,nutrition:{...nutrition,energy_kcal:200}}},'PATCH')
  await a.write('meals/'+manual.id,{revision:2},'DELETE')
  const baseline=(await a.read('today')).cards.find((row:{id:string})=>row.id===a.id).today.total.energy_kcal
  const estimation=await a.write('meal-estimates',{day,label:'Synthetische Bowl'})
  expect(estimation.payload.nutrition.energy_kcal).toBe(450)
  expect((await a.read('today')).cards.find((row:{id:string})=>row.id===a.id).today.total.energy_kcal).toBe(baseline)
  expect((await a.read('recipes/import')).length).toBe(4)
  await a.write('recipes/import',{})
  expect((await a.write('recipes/import',{})).created).toBe(0)
  const recipe=(await a.read('recipes')).find((record:{payload:{title:string}})=>record.payload.title==='Skyr mit Hafer')
  const draft=await a.write('drafts',{kind:'recipe',payload:{versionId:recipe.version_id,day,portions:[{profileId:a.id,servings:.5},{profileId:t.id,servings:1}]}})
  expect(draft.payload.parties[0].meal.nutrition.energy_kcal*2).toBe(draft.payload.parties[1].meal.nutrition.energy_kcal)
  await a.write('drafts/'+draft.id+'/confirm',{revision:draft.revision,payload_hash:draft.payload_hash})
  const shares=await t.read('meals/shared')
  expect(shares).toHaveLength(1)
  await t.write('meals/shared/'+shares[0].id+'/confirm',{})
  expect(await t.read('meals/shared')).toHaveLength(0)

  const identity=crypto.randomUUID()
  const sourceA=await a.write('connections',{source:'apple',identity:'test-profile-a-'+identity})
  const sourceB=await t.write('connections',{source:'apple',identity:'test-profile-b-'+identity})
  const scale=await a.write('connections',{source:'withings-ha',identity:'test-scale-'+identity})
  const workout={id:'same-'+identity,name:'Traditional Strength Training',start:day+'T12:00:00+01:00',end:day+'T12:30:00+01:00',duration:1800}
  function apple(steps:number,time:string) {return {exportedAt:day+'T'+time+':00+01:00',data:{metrics:[{name:'step_count',units:'count',data:[{date:day+' 00:00:00 +0100',qty:steps}]}],workouts:[workout]}}}
  const push=async(source:string,token:string,data:unknown,status=202)=>{
    const response=await profileA.request.post('/api/v1/imports/'+source,{headers:{Authorization:'Bearer '+token},data})
    const result=await response.json()
    expect(response.status(),JSON.stringify(result)).toBe(status)
    return result
  }
  await push('apple','not-a-token',apple(1,'13:00'),401)
  const batch=await push('apple',sourceA.token,apple(2200,'13:00'))
  expect(await push('apple',sourceA.token,apple(2200,'13:00'))).toEqual(batch)
  await push('apple',sourceB.token,apple(5400,'13:00'))
  await Promise.all([a.write('demo/worker',{}),t.write('demo/worker',{})])
  await push('apple',sourceA.token,apple(4400,'14:00'))
  await push('withings-ha',scale.token,{values:[{ metric:'weight_kg',value:75,unit:'kg',observedAt:day+'T07:00:00+01:00' }]})
  await a.write('demo/worker',{})
  expect((await a.read('today')).activity.steps).toBe(4400)
  expect((await t.read('today')).activity.steps).toBe(5400)
  expect((await a.read('training')).watch.some((w:{external_id:string})=>w.external_id===workout.id)).toBeTruthy()
  expect((await t.read('training')).watch.some((w:{external_id:string})=>w.external_id===workout.id)).toBeTruthy()
  expect((await a.read('connections')).find((row:{id:string})=>row.id===scale.id).observations[0].value).toBe(75)

  const slot = new Date(Date.UTC(2027,0,6,16,testInfo.retry*5)).toISOString()
  const appointment=await a.write('appointments',{start:slot,minutes:45,profiles:[a.id,t.id]})
  await a.write('appointments/'+appointment.id+'/approve',{revision:1})
  await a.write('demo/worker',{})
  expect((await a.read('training')).appointments.find((event:{id:string})=>event.id===appointment.id).uid).toBeNull()
  await t.write('appointments/'+appointment.id+'/approve',{revision:1})
  await Promise.all([a.write('demo/worker',{evening:true}),t.write('demo/worker',{evening:true})])
  const scheduled=(await a.read('training')).appointments.find((event:{id:string})=>event.id===appointment.id)
  expect(scheduled.uid).toBe('coach-'+appointment.id+'@family-coach.demo')
  expect(scheduled.calendar_status).toBe('synced')
  const listA=(await a.read('notifications')).evenings
  const listB=(await t.read('notifications')).evenings
  expect(listA).toHaveLength(1)
  expect(listB).toHaveLength(1)
  expect(listA[0].id).not.toBe(listB[0].id)
  expect((await a.read('evenings/'+listB[0].id)).switch_to).toBe(t.id)
  const evening=await a.read('evenings/'+listA[0].id)
  if (evening.state==='open' && evening.step.key==='meal') {
    await a.write('evenings/'+evening.id+'/answers',{answerId:crypto.randomUUID(),revision:evening.revision,step:'meal',text:'nichts weiter'})
    expect((await a.read('evenings/'+evening.id)).step.key).toBe('tomorrow')
  }
  await a.write('appointments/'+appointment.id+'/cancel',{revision:1})
  await a.write('demo/worker',{})
  expect((await a.read('training')).appointments.find((event:{id:string})=>event.id===appointment.id).calendar_status).toBe('canceled')
  await Promise.all([profileAContext.close(),profileBContext.close()])
})


test('Essenschat bucht Text und Fotos direkt und wartet bei einer Rückfrage', async ({ page }) => {
  await openCoach(page,'Profil A')
  const chat = page.getByRole('region',{ name:'Was hast du gegessen?' })
  const journal = page.locator('section').filter({ has:page.getByRole('heading',{ name:'Tagebuch',exact:true }) })
  await expect(chat).toBeVisible()
  await chat.getByRole('textbox').fill('250 g synthetischer Skyr')
  await chat.getByRole('button',{name:'Essen senden'}).click()
  await expect(chat.getByText('Für Profil A eingetragen')).toBeVisible()
  await expect(journal.getByText('250 g synthetischer Skyr',{exact:true})).toHaveCount(1)
  await chat.getByRole('button',{name:'Rückgängig'}).click()
  await expect(journal.getByText('250 g synthetischer Skyr',{exact:true})).toHaveCount(0)

  await chat.getByRole('textbox').fill('Synthetische Bowl, Größe unklar')
  await chat.getByRole('button',{name:'Essen senden'}).click()
  await expect(chat.getByText('Wie groß war die Portion?')).toBeVisible()
  await expect(journal.getByText('Synthetische Bowl, Größe unklar',{exact:true})).toHaveCount(0)
  await chat.getByRole('textbox',{name:'Antwort an Hermes'}).fill('350 g synthetische Bowl')
  await chat.getByRole('button',{name:'Essen senden'}).click()
  await expect(journal.getByText('350 g synthetische Bowl',{exact:true})).toHaveCount(1)
  await chat.getByRole('button',{name:'Rückgängig'}).click()

  await chat.getByRole('button',{name:'Kamera oder Foto'}).click()
  await expect(chat.getByRole('button',{name:'Foto aufnehmen'})).toBeVisible()
  const file = page.waitForEvent('filechooser')
  await chat.getByRole('button',{name:'Foto hochladen'}).click()
  const fixture = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 32
    canvas.getContext('2d')!.fillRect(4,4,24,24)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await (await file).setFiles({ name:'synthetisch.png',mimeType:'image/png',buffer:Buffer.from(fixture,'base64') })
  await expect(journal.getByText('Synthetische Foto-Mahlzeit',{exact:true})).toHaveCount(1)
  await chat.getByRole('button',{name:'Rückgängig'}).click()
  await expect(journal.getByText('Synthetische Foto-Mahlzeit',{exact:true})).toHaveCount(0)
})

test('Aufnahme für Profil B zeigt das Transkript und bucht im eigenen Tagebuch', async ({ page }) => {
  const spoken = '250 g synthetischer Vanillequark'
  await page.context().grantPermissions(['microphone'])
  await openCoach(page,'Profil B')
  const chat = page.getByRole('region',{name:'Was hast du gegessen?'})
  const journal = page.locator('section').filter({has:page.getByRole('heading',{name:'Tagebuch',exact:true})})
  const mic = chat.getByRole('button',{name:'Essen diktieren'})
  await mic.click()
  await expect(chat.getByText('Aufnahme läuft')).toBeVisible()
  await expect(chat.locator('.record-dot')).toHaveCSS('animation-name','record-pulse')
  await chat.getByRole('button',{name:'Aufnahme verwerfen'}).click()
  await expect(mic).toBeVisible()
  await expect(journal.getByText(spoken,{exact:true})).toHaveCount(0)

  await mic.click()
  const stop = chat.getByRole('button',{name:'Diktat beenden'})
  await expect(stop).toBeVisible()
  await expect(chat.locator('.record-time')).toHaveText('0:01')
  const transcribed = page.waitForResponse((response) => response.url().endsWith('/api/v1/transcription'))
  await stop.click()
  expect(await (await transcribed).json()).toEqual({ text:spoken })
  await expect(chat.getByRole('textbox')).toHaveValue(spoken)
  await expect(chat.getByRole('button',{name:'Essen senden'})).toBeDisabled()
  await expect(chat.getByText('Für Profil B eingetragen')).toBeVisible()
  await expect(journal.getByText(spoken,{exact:true})).toHaveCount(1)
  await page.getByRole('button',{name:'Profil A',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Hallo, Profil A'})).toBeVisible()
  await expect(journal.getByText(spoken,{exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'Profil B',exact:true}).click()
  await expect(journal.getByText(spoken,{exact:true})).toHaveCount(1)
})

test('Assessment öffnet sich aus Makros, speichert profilgebundene Ziele und passt sie im Chat an', async ({ page }) => {
  await openCoach(page,'Profil A')
  await page.getByRole('button',{name:/Ziele (festlegen|bearbeiten)/}).click()
  const chat = page.getByRole('region',{name:'Eigenes Assessment'})
  await expect(chat.getByText('Was möchtest du als Erstes verändern oder beibehalten?')).toBeVisible()
  await chat.getByText('Startprompt ansehen').click()
  await expect(chat.getByText(/Begleite mich als mein persönlicher Coach/)).toBeVisible()
  const field = chat.getByRole('textbox',{name:'Antwort an deinen Coach'})
  const picture = await page.request.get('/api/v1/today').then((r) => r.json())
  const before = picture.cards.find((p:{name:string}) => p.name==='Profil A').today.version

  await page.context().grantPermissions(['microphone'])
  await field.fill('Synthetische Eingabe.')
  const mic = chat.getByRole('button',{name:'Antwort diktieren'})
  await mic.click()
  await expect(chat.getByText('Aufnahme läuft')).toBeVisible()
  await expect(chat.locator('.record-dot')).toHaveCSS('animation-name','record-pulse')
  await chat.getByRole('button',{name:'Aufnahme verwerfen'}).click()
  await expect(field).toHaveValue('Synthetische Eingabe.')

  await mic.click()
  await expect(chat.locator('.record-time')).toHaveText('0:01')
  const transcript = page.waitForResponse((response) => response.url().endsWith('/api/v1/transcription'))
  await chat.getByRole('button',{name:'Diktat beenden'}).click()
  expect((await transcript).ok()).toBeTruthy()
  await expect(field).toHaveValue('Synthetische Eingabe. 250 g synthetischer Vanillequark')
  await expect(chat.getByRole('log')).not.toContainText('Synthetische Eingabe.')

  await field.fill('Synthetische Eingabe. Ich möchte meine Gewohnheiten beibehalten.')
  await chat.getByRole('button',{name:'Antwort senden'}).click()
  const approve = chat.getByRole('button',{name:'Ziele übernehmen'})
  await expect(approve).toBeVisible()
  expect((await page.request.get('/api/v1/today').then((r)=>r.json())).cards.find((p:{name:string})=>p.name==='Profil A').today.version).toBe(before)
  await approve.click()
  await expect(chat.getByText('Deine Ziele sind gespeichert und erscheinen ab dem Startdatum im Dashboard.')).toBeVisible()
  await expect(chat.getByText('2.000 kcal')).toBeVisible()
  const saved = await page.request.get('/api/v1/assessment').then((r)=>r.json())
  expect(saved.facts.objective).toBe('Synthetisches Testziel')
  expect(saved.saved.goal.energy_kcal).toBe(2000)
  expect(saved.saved.goal.protein_g).toBe(150)
  expect(saved.saved.goal.carbs_g).toBe(215)
  expect(saved.saved.goal.fat_g).toBe(60)

  await field.fill('Bitte mein Ziel auf 2100 kcal anpassen.')
  await chat.getByRole('button',{name:'Antwort senden'}).click()
  await expect(approve).toBeVisible()
  await expect(chat.getByText('2.100 kcal')).toBeVisible()
  await field.fill('Ja, bitte übernehmen.')
  await chat.getByRole('button',{name:'Antwort senden'}).click()
  await expect(chat.getByText('Im Assessment gespeichert',{exact:false})).toBeVisible()
  const changed = await page.request.get('/api/v1/assessment').then((r)=>r.json())
  expect(changed.saved.goal.energy_kcal).toBe(2100)
  expect(changed.saved.goal.carbs_g).toBe(240)
  expect(changed.saved.id).not.toBe(saved.saved.id)

  await field.fill('Ich möchte zweimal pro Woche 30 Minuten trainieren, habe Erfahrung und bevorzuge Eigengewicht. Keine Einschränkungen.')
  await chat.getByRole('button',{name:'Antwort senden'}).click()
  const planApprove = chat.getByRole('button',{name:'Trainingsplan übernehmen'})
  await expect(planApprove).toBeVisible()
  expect((await page.request.get('/api/v1/training-coach').then((r) => r.json())).plan).toBeNull()
  await planApprove.click()
  await chat.getByRole('button',{name:'Zur Satztabelle'}).click()
  const plan = page.getByRole('article',{name:'Mein Trainingsplan'})
  await expect(plan.getByRole('heading',{name:'Oberkörper'})).toBeVisible()
  await expect(plan.getByRole('heading',{name:'Core'})).toBeVisible()
  await expect(plan.getByRole('heading',{name:'Beine'})).toBeVisible()
  await plan.getByLabel('Soll-Sätze für Liegestütz').fill('2')
  await plan.getByRole('button',{name:'Satzzahl ändern'}).first().click()
  await expect(plan.getByLabel('Liegestütz Satz 3 Wiederholungen',{exact:true})).toHaveCount(0)
  await plan.getByLabel('Liegestütz Satz 1 Wiederholungen').fill('9')
  await plan.getByLabel('Liegestütz Satz 1 Last in kg').fill('0')
  await plan.getByRole('form',{name:'Sätze für Liegestütz'}).getByRole('button',{name:'Sätze speichern'}).click()
  await expect(page.getByText('Änderungen gespeichert.')).toBeVisible()
  expect((await page.request.get('/api/v1/training-coach').then((r) => r.json())).history
    .find((entry:{exercise:string}) => entry.exercise==='Liegestütz').sets[0].reps).toBe(9)
  const dashboard = await page.request.get('/api/v1/today').then((r)=>r.json())
  expect(dashboard.cards.find((p:{name:string})=>p.name==='Profil A').today.goals.energy_kcal).toBe(2100)
  expect(dashboard.cards.find((p:{name:string})=>p.name==='Profil B').today.version)
    .toBe(picture.cards.find((p:{name:string})=>p.name==='Profil B').today.version)

  await page.getByRole('button',{name:'Profil B',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Hallo, Profil B'})).toBeVisible()
  await page.getByRole('button',{name:'Mehr',exact:true}).click()
  await page.getByRole('button',{name:/Assessment öffnen|Ziele besprechen/}).click()
  await expect(chat.getByText('Woran würdest du in vier Wochen merken, dass dir das Coaching hilft?')).toBeVisible()
  expect((await page.request.get('/api/v1/assessment').then(r=>r.json())).saved).toBeUndefined()
  await field.fill('Ich möchte dreimal pro Woche 30 Minuten trainieren, habe Erfahrung und bevorzuge Eigengewicht. Keine Einschränkungen.')
  await chat.getByRole('button',{name:'Antwort senden'}).click()
  await planApprove.click()
  await chat.getByRole('button',{name:'Zur Satztabelle'}).click()
  await expect(plan.getByRole('heading',{name:'Erhöhter Liegestütz',exact:true})).toBeVisible()
  await expect(plan.getByRole('heading',{name:'Liegestütz',exact:true})).toHaveCount(0)
})

test('Trainingschat, Diktat und manuelle Sätze landen im persönlichen Verlauf', async ({page}) => {
  await page.context().grantPermissions(['microphone'])
  await openCoach(page,'Profil A')
  const session=await page.request.get('/api/v1/session/status').then((r)=>r.json())
  const seeded=await page.request.post('/api/v1/training/log-sets',{
    headers:{'X-Context-Revision':String(session.active.revision),'Idempotency-Key':crypto.randomUUID()},
    data:{day:'2027-01-04',sets:[{exercise:'Test-Rudern',load:8,reps:12,reserve:2}]},
  })
  expect(seeded.ok()).toBeTruthy()
  await page.getByRole('button',{name:'Training',exact:true}).click()
  const chat=page.getByRole('article',{name:'Trainings-Coach'})
  const sets=page.getByRole('article',{name:'Satz erfassen'})
  const progress=page.getByRole('article',{name:'Trainingsverlauf'})
  const input=chat.getByRole('textbox',{name:'Nachricht an den Trainings-Coach'})
  for (const width of [320,390,768]) {
    await page.setViewportSize({width,height:720})
    const [load,reps,reserve,save] = await Promise.all([
      sets.getByLabel('Last (kg)',{exact:true}).boundingBox(),
      sets.getByLabel('Wiederholungen',{exact:true}).boundingBox(),
      sets.getByLabel('Reserve (optional)',{exact:true}).boundingBox(),
      sets.getByRole('button',{name:'Satz speichern'}).boundingBox(),
    ])
    if (!load || !reps || !reserve || !save) throw Error('Satzfelder fehlen')
    expect(load.x+load.width).toBeLessThan(reps.x)
    expect(reserve.x+reserve.width).toBeLessThan(save.x)
    expect(load.y+load.height).toBeCloseTo(reps.y+reps.height,0)
    expect(reserve.y+reserve.height).toBeCloseTo(save.y+save.height,0)
    expect(reserve.y>load.y).toBe(width<640)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
  await page.setViewportSize({width:390,height:720})
  await chat.getByRole('button',{name:'Training diktieren'}).click()
  await expect(chat.getByText('Aufnahme läuft')).toBeVisible()
  await expect(chat.locator('.record-time')).toHaveText('0:01')
  await chat.getByRole('button',{name:'Diktat beenden'}).click()
  await expect(input).toHaveValue('250 g synthetischer Vanillequark')
  await input.fill('Test-Rudern, 10 kg, 12 Wiederholungen, 2 Reserve')
  await chat.getByRole('button',{name:'Trainingsnachricht senden'}).click()
  await expect(chat.getByText('Ein Satz ist gespeichert.')).toBeVisible()
  await expect(progress.getByText('+2 kg Höchstlast')).toBeVisible()
  const plan = page.getByRole('article',{name:'Mein Trainingsplan'})
  await plan.getByLabel('Test-Rudern Satz 1 Wiederholungen').fill('13')
  await plan.getByRole('form',{name:'Sätze für Test-Rudern'}).getByRole('button',{name:'Sätze speichern'}).click()
  await expect(progress.getByText('10 kg × 13',{exact:true}).first()).toBeVisible()

  await sets.getByLabel('Übung',{exact:true}).fill('Test-Rudern')
  await sets.getByLabel('Last (kg)',{exact:true}).fill('11')
  await sets.getByLabel('Wiederholungen',{exact:true}).fill('10')
  await sets.getByRole('button',{name:'Satz speichern'}).click()
  await expect(progress.getByText('+3 kg Höchstlast')).toBeVisible()
  await progress.getByText('Alle protokollierten Sätze').click()
  await expect(progress.getByText(/10 kg × 13.*11 kg × 10/)).toBeVisible()

  await page.getByText('Geräteliste aus Obsidian',{exact:true}).click()
  await page.getByLabel('Markdown-Datei übernehmen').setInputFiles({
    name:'Trainingsgeräte.md',mimeType:'text/markdown',buffer:Buffer.from('# Geräte\n- Synthetischer Seilzug | 8; 10; 11\n- Testhanteln mit einem besonders langen Gerätenamen für die Prüfung des Obsidian-Imports | 16; 18,5; 21,5'),
  })
  await expect(page.getByText('Geräteliste übernommen.')).toBeVisible()
  await expect(page.getByRole('listitem').filter({hasText:'Synthetischer Seilzug'}).first()).toBeVisible()

  await input.fill('Drei Sätze mit je zwölf Wiederholungen und 18 kg pro Hantel beim Kurzhantel-Schrägbankdrücken.')
  await chat.getByRole('button',{name:'Trainingsnachricht senden'}).click()
  await expect(chat.getByText(/18,5 kg/)).toBeVisible()
  await expect(plan.getByRole('form',{name:'Sätze für Kurzhantel-Schrägbankdrücken'})).toHaveCount(0)
  await input.fill('18,5 kg')
  await chat.getByRole('button',{name:'Trainingsnachricht senden'}).click()
  await expect(chat.getByText('3 Sätze sind gespeichert.')).toBeVisible()
  const incline=plan.getByRole('form',{name:'Sätze für Kurzhantel-Schrägbankdrücken'})
  await expect(incline.getByRole('row')).toHaveCount(4)
  await expect(incline.getByLabel('Kurzhantel-Schrägbankdrücken Satz 3 Last in kg')).toHaveValue('18,5')

  await page.getByRole('button',{name:'Profil B',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Hallo, Profil B'})).toBeVisible()
  await page.getByRole('button',{name:'Training',exact:true}).click()
  await expect(progress.getByLabel('Übung im Verlauf').locator('option',{hasText:'Test-Rudern'})).toHaveCount(0)
  await expect(chat.getByRole('log')).not.toContainText('Test-Rudern')
})
