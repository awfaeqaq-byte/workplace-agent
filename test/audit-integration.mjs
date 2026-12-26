import assert from 'node:assert/strict'
const auditPort = process.env.NEXUS_AUDIT_PORT ?? '4321'
assert.ok(/^[1-9]\d{0,4}$/.test(auditPort) && Number(auditPort)<=65535,
  'NEXUS_AUDIT_PORT 仅接受 1 到 65535 之间的端口号')
const base = 'http://127.0.0.1:'+auditPort
const local = (path, options={})=>fetch(base+path,{...options,redirect:'error',signal:AbortSignal.timeout(10000)})
async function session() {
  const first = await local('/v1/session')
  assert.equal(first.status,200)
  const cookie = first.headers.getSetCookie()[0].split(';')[0]
  let who = await first.json()
  assert.equal(who.actor,'director')
  async function request(path, payload, expected = 200, actorRev = who.rev) {
    const r = await local('/v1/'+path, {method:payload ? 'POST' : 'GET',
      headers:{cookie,'content-type':'application/json','x-session-revision':String(actorRev)},
      body:payload && JSON.stringify(payload)})
    const body = await r.json()
    if (Array.isArray(expected)) {
      assert.ok(expected.includes(r.status),[path,who.actor,r.status].join(' '))
      return r.status
    }
    assert.equal(r.status,expected,[path,who.actor,JSON.stringify(payload),r.status,JSON.stringify(body).slice(0,260)].join(' '))
    return body
  }
  const read = (name,status=200) => request('flows/'+name,undefined,status)
  const post = (name,rev,cmd,status,action='command') => request('flows/'+name+'/'+action,{rev,cmd},status)
  const actor = async value => { who = await request('demo/actor',{actor:value}); assert.equal(who.actor,value) }
  const run = name => async(cmd,status=200) => {
    const {rev,data} = await read(name)
    if (!cmd) return data
    await post(name,rev,cmd,status)
    const fresh = await read(name)
    if (status !== 200) assert.equal(fresh.rev,rev,'被拒动作不得写回')
    return fresh.data
  }
  return {request, read, post, actor, run}
}

import {readFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'

let errors = 0
const expect = (test, description, observed) => {
  if (test) return
  ++errors
  console.error('未通过',description, JSON.stringify(observed))
}
async function scenario(title, fn) {
  const before = errors
  try { await fn() }
  catch (e) { ++errors; console.error(e.stack) }
  console.log(before === errors ? '通过' : '请复核', title)
}

async function reference(path) {
  const html = await readFile(path,'utf8')
  const lines = html.match(/<script>([\s\S]*?)<\/script>/)[1].split(/\r?\n/u)
  for (const [name, start, end] of [['meeting',105,236],['market',344,483],['pricing',550,627]]) {
    const target = new URL('../server/reference/'+name+'.mjs',import.meta.url)
    const local = (await readFile(target,'utf8')).split(/\r?\n/u)
    assert.deepEqual(local.slice(1,end-start+2),lines.slice(start-1,end),name)
    console.log(name,start,end,end-start+1,'行一致')
  }
}

async function isolation() {
  const a = await session(), b = await session()
  const seed = await a.read('market')
  const op = {op:'sample',mode:'organic'}
  await a.post('market',seed.rev,op,200)
  await a.post('market',seed.rev,op,409)
  assert.equal((await b.read('market')).data.mode,'event')
  await a.actor('lin')
  for (const name of ['market','policy']) assert.deepEqual(await a.read(name,404),{})
  await a.request('flows/market/command',{rev:seed.rev+1,cmd:op},409,1)
  await a.post('meeting',(await a.read('meeting')).rev,{},403,'reset')
  await a.actor('boss')
  for (const name of ['meeting','pricing','policy']) assert.deepEqual(await a.read(name,404),{})
}

async function simultaneousWrites() {
  const c=await session()
  const race=async (name,cmd)=>{
    const {rev}=await c.read(name)
    const statuses=await Promise.all([1,2].map(()=>c.post(name,rev,cmd,[200,409])))
    assert.deepEqual(statuses.sort(),[200,409],name)
    const current=await c.read(name)
    assert.equal(current.rev,rev+1,name)
    return current.data
  }
  const meeting=await race('meeting',{op:'approve',document:(await c.read('meeting')).data.document})
  assert.equal(meeting.log.filter(line=>line.text.includes('已交给销售')).length,1)
  const fair=await race('market',{op:'review',day:30,total:35,converted:14,callback:true})
  assert.equal(fair.fair.delivered,1)
  await c.run('pricing')({op:'sample',mode:'wait'})
  assert.equal((await race('pricing',{op:'wake',event:'same'})).queue.runs,1)
  const policy=c.run('policy')
  await policy({op:'approve',article:7,announcementVersion:2,internal:'3.5'})
  const tested=await policy({op:'test',variant:'complete'})
  const registered=await race('policy',{op:'register',build:tested.tests.at(-1).build,stale:false})
  assert.equal(registered.releases.length,1)
}

async function meeting() {
  const c = await session()
  const m = c.run('meeting')
  const start = (sample,options={})=>m({op:'start',sample,sales:true,legal:true,closed:true,consent:true,...options})
  const grant = (field,enabled)=>m({op:'grant',field,enabled})
  const clock = time=>m({op:'clock',time})
  const first = await m()
  assert.deepEqual(first.legal.task.evidence,['T2','T3'])
  assert.equal(first.sales.sent,false)
  const repeated = await m({op:'redeliver'})
  assert.deepEqual(repeated.lines,first.lines)
  assert.equal(repeated.duplicates,1)
  for (const [sample,hour] of [['other',15],['noCorrection',15],['unrelated',14]]) {
    const r = await start(sample)
    assert.ok(r.legal.task.due.includes('T'+hour+':00'))
    assert.deepEqual(r.legal.task.evidence,hour===14 ? ['T2','T3']:['T2'])
  }
  for (const sample of ['uncertain','unclear']) assert.equal((await start(sample)).legal.status,'clarify')
  const unconsented = await start('standard',{consent:false})
  assert.deepEqual(unconsented.lines,[])
  assert.equal(unconsented.clause,undefined)
  await c.actor('lin')
  await c.read('meeting',404)
  await c.actor('director')
  await start('standard',{closed:false})
  await m({op:'advance'})
  await m({op:'remove',role:'legal'})
  assert.equal((await m({op:'finish'})).legal.status,'blocked')
  await c.actor('legal')
  await c.read('meeting',404)
  await c.actor('director')
  await start('other')
  await grant('disclose',false)
  await c.actor('legal')
  const approve = {op:'approve',document:first.document}
  await m(approve)
  await c.actor('director')
  assert.equal((await clock('13:30')).notifiedAt,undefined)
  assert.equal((await clock('14:30')).notifiedAt,'周二 14:30')
  await grant('draft',false)
  await grant('disclose',true)
  const after = await clock('14:35')
  assert.equal(after.notifiedAt,'周二 14:30')
  assert.equal(after.sales.status,'received')
  assert.equal(after.sales.sent,false)
  assert.equal(after.sales.draft,undefined)
  await start('standard')
  await c.actor('lin')
  await m(approve,403)
  const narrow = await m()
  assert.ok(!narrow.legal && !narrow.clause && !narrow.document && !narrow.log)
  await c.actor('legal')
  assert.equal((await m(approve)).sales,undefined)
  await c.actor('lin')
  const draft = await m()
  assert.equal(draft.sales.status,'draft')
  assert.equal((await m({op:'acknowledge',document:draft.draftFor})).seen,true)
  await c.actor('director')
  await grant('disclose',false)
  const noShare = await clock('13:30')
  assert.equal(noShare.sales.draft,undefined)
  expect(!noShare.notifiedAt && noShare.delivered && noShare.seen,'M2 同版本已交付、销售已查看，后续禁分享不应重复催办',
    {delivered:noShare.delivered,seen:noShare.seen,notifiedAt:noShare.notifiedAt})
  await c.actor('lin')
  const hidden = await m()
  assert.equal(hidden.sales.status,'restricted')
  assert.ok(!hidden.sales.draft && !hidden.sales.opinion && !hidden.clause && !hidden.draftFor)
  await c.actor('director')
  await grant('disclose',true)
  assert.equal((await grant('receive',false)).sales.status,'restricted')
  const restored = await grant('receive',true)
  assert.ok(restored.seen && restored.sales.draft && !restored.notifiedAt)
  assert.equal((await m({op:'amend',stage:'draft'})).deadline,'本周五 17:00')
  await m({op:'amend',stage:'effective'})
  await c.actor('legal')
  const v4 = await m()
  assert.match(v4.document,/-v4$/)
  assert.equal(v4.deadline,'下周一')
  const effective = v4.effectiveClause ?? v4.clause
  expect(effective?.includes('第二批') && effective.includes('下周一') && effective.includes('第一批') && !effective.includes('全部货物须在本周五'),
    'M1 有效合同条款与版本及第二批期限一致',{document:v4.document,clause:v4.clause,deadline:v4.deadline})
  await m(approve,409)
  await m({op:'approve',document:v4.document})
  await c.actor('lin')
  const newSales = await m()
  assert.match(newSales.sales.draft,/下周一/)
  assert.equal(newSales.sales.sent,false)
  assert.equal(newSales.seen,false)
  await c.actor('director')
  const revoked = await m({op:'revoke'})
  assert.equal(revoked.revoked,true)
  assert.equal(revoked.lines,undefined)
  await c.actor('legal')
  await c.read('meeting',404)
}

async function market() {
  const c = await session(), m = c.run('market')
  const sample = mode=>m({op:'sample',mode})
  const review = (day,total,converted)=>m({op:'review',day,total,converted,callback:true})
  const first = await m()
  assert.deepEqual(first.result.sharePct,[10,12.5,20])
  assert.deepEqual(first.result.totals,[280,288,315])
  assert.deepEqual(first.result.tagged,[0,8,35])
  assert.equal(first.fair.current.recheckInDays,23)
  assert.equal((await m({op:'deny'})).fair.day,7)
  await sample('event')
  const high = (await review(30,35,14)).fair
  assert.ok(high.current.coalesced && high.current.notify && high.delivered===1)
  const repeat = (await m({op:'replay'})).fair
  assert.equal(repeat.delivered,1)
  assert.equal(repeat.replayed,1)
  const denied30 = (await m({op:'deny'})).fair
  assert.equal(denied30.day,30)
  assert.ok(denied30.denied && denied30.converted===undefined && denied30.total===undefined && !denied30.current.resultKey)
  await m({op:'replay'},409)
  for (const [converted,decision] of [[7,'close'],[8,'verify']]) {
    await sample('event')
    const fair = (await review(30,35,converted)).fair
    assert.equal(fair.current.decision,decision)
    assert.equal(fair.delivered,converted===7 ? 0 : 1)
  }
  await sample('event')
  for (const [day,decision] of [[30,'retry'],[31,'incomplete']]) {
    const fair = (await review(day,34,14)).fair
    assert.equal(fair.current.decision,decision)
    assert.equal(fair.day,day)
    assert.equal(fair.converted,undefined)
  }
  const denied = (await m({op:'deny'})).fair
  assert.ok(denied.denied && denied.total===undefined && denied.converted===undefined)
  expect(denied.day===31,'S1 第 31 天缺数转人工，撤查阅权应保留进度',denied)
  assert.deepEqual((await m({op:'deny'})).fair,denied)
  for (const [mode,decision] of [['base','check_other_regions'],['incomplete','incomplete'],['tie','hold'],['empty','hold'],['organic','verify']]) {
    assert.equal((await sample(mode)).result.decision,decision)
  }
  const check = async source=>(await m({op:'inspect',source})).check
  assert.equal((await check('verified')).accepted.length,3)
  assert.deepEqual((await check('withdrawn')).accepted,[])
  assert.equal((await check('denied')).reads,0)
  await c.actor('boss')
  await m({op:'sample',mode:'event'},403)
  await m({op:'validate',rule:'zero'})
  await m({op:'trial'},409)
  assert.ok((await m({op:'validate',rule:'sync'})).test.results.every(r=>r.passed))
  assert.equal((await m({op:'trial'})).trial,'active')
  assert.equal((await m({op:'rollback'})).trial,'rolled-back')
  assert.deepEqual(await m({op:'stop'}),{stopped:true})
}

async function pricing() {
  const c = await session(), p = c.run('pricing')
  const sample = mode=>p({op:'sample',mode})
  const wake = event=>p({op:'wake',event})
  const first = await p()
  assert.deepEqual([first.decision.lane,first.decision.margin,first.decision.delta,first.decision.sendQuote],['乙',800,400,false])
  await c.actor('lin')
  await p({op:'sample',mode:'neither'},403)
  const recalculated = await p({op:'estimate',liters:1250,deltaFen:36})
  assert.equal(recalculated.decision.margin,750)
  assert.equal(recalculated.hypothetical,true)
  assert.equal(recalculated.notice.deltaFen,40)
  await p({op:'review',revision:first.revision},409)
  assert.equal((await p({op:'review',revision:recalculated.revision})).reviewed,true)
  await c.actor('director')
  assert.equal((await sample('swap')).decision.lane,'甲')
  assert.equal((await sample('neither')).decision.externalReads,0)
  const delay = await sample('delay')
  assert.deepEqual([delay.deadline,delay.rateAt,delay.decision.notify],[1980,540,'digest'])
  assert.equal((await sample('edit')).decision.status,'recheck')
  assert.equal((await p({op:'refresh'})).decision.status,'skip')
  assert.equal((await sample('late')).decision.status,'wait')
  assert.equal((await wake('due')).queue.status,'manual')
  await sample('wait')
  const partial = (await wake('vendor')).queue
  assert.deepEqual(partial.pending,['K9'])
  assert.equal(partial.reviewAt,510)
  const review = (await wake('internal')).queue
  assert.equal(review.status,'review')
  assert.equal(review.runs,1)
  assert.equal(review.reviewAt,null)
  assert.deepEqual((await wake('same')).queue,review)
  const noDraft = await p({op:'grant',draft:false})
  assert.equal(noDraft.decision.draft,false)
  expect(noDraft.queue.notice==='试算结果待核对','P1 关闭拟稿后队列提示同步更新',noDraft.queue.notice)
  const restored = await p({op:'grant',draft:true})
  assert.equal(restored.queue.notice,'试算稿待核对')
  assert.equal((await p({op:'review',revision:restored.revision})).queue.notice,null)
  await sample('wait')
  await p({op:'grant',draft:false})
  assert.equal((await wake('same')).queue.notice,'试算结果待核对')
  await sample('wait')
  const narrowed = await wake('narrow')
  assert.deepEqual(narrowed.terms.map(t=>t.lane),['甲'])
  assert.deepEqual(narrowed.queue.pending,[])
  assert.equal(narrowed.queue.revision,5)
  assert.deepEqual(await wake('same'),narrowed)
  await sample('wait')
  assert.equal((await wake('off')).stopped,true)
  assert.equal((await sample('revoked')).stopped,true)
  await c.actor('lin')
  await c.read('pricing',404)
}

async function policy() {
  const c = await session(), p = c.run('policy')
  const first = await p()
  const approve = {op:'approve',article:7,announcementVersion:2,internal:'3.5'}
  assert.deepEqual(first.issues,['fleet','renewal'])
  assert.deepEqual(first.initial.map(r=>r.expectedFen),[20000,132500,34400])
  expect(first.announcement?.article===7 && first.announcement?.version===2 && first.comparison?.totalMismatch,
    'C1 运行版本应返回第 7 条、第 2 版与时点差异',Object.keys(first))
  assert.equal(first.announcement?.effectiveAt,'2026-12-21')
  assert.equal(first.announcement?.scope,'订单确认页')
  assert.equal(first.internal,'3.5')
  assert.equal((await p({op:'sample',stage:'draft'})).stage,'draft')
  await p(approve,409)
  await p({op:'adopt'})
  await c.actor('legal')
  await p({op:'test',variant:'complete'},403)
  await p({...approve,article:2},400)
  await p({...approve,announcementVersion:1},400)
  await p({...approve,internal:'3.6'},400)
  await p({op:'approve',article:2,internal:'3.5'},400)
  const approved = await p(approve)
  assert.equal(approved.next,'test')
  assert.deepEqual(approved.comparison,{inScope:true,detailsMismatch:false,totalMismatch:false})
  await c.actor('director')
  for (const variant of ['wrong','hidden','partial']) {
    const t = (await p({op:'test',variant})).tests.at(-1)
    assert.equal(t.pages.find(r=>r.id==='renewal').pass,false)
    await p({op:'register',build:t.build,stale:false},409)
  }
  for (const stale of [true,false]) {
    const t = (await p({op:'test',variant:'complete'})).tests.at(-1)
    const registration = await p({op:'register',build:t.build,stale})
    assert.deepEqual(registration.complete,[])
    const r = registration.releases.at(-1)
    assert.equal(r.screens,undefined)
    const verify = page=>p({op:'verify',release:r.id,page})
    const fleet = await verify('fleet')
    assert.deepEqual(fleet.complete,['fleet'])
    assert.deepEqual(await verify('fleet'),fleet)
    const done = await verify('renewal')
    assert.equal(done.next,stale ? 'test' : 'done')
    assert.equal(done.complete.length,stale ? 1 : 2)
    if (stale) assert.equal(done.releases.at(-1).reviewed.at(-1).build,'WEB-17')
  }
}

async function desktopAndPhone() {
  const executablePath = [process.env.NEXUS_AUDIT_CHROME,process.env.PROGRAMFILES+'\\Google\\Chrome\\Application\\chrome.exe',
    process.env['PROGRAMFILES(X86)']+'\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>p && existsSync(p))
  const browser = await chromium.launch({executablePath,headless:true,args:['--no-proxy-server']})
  try {
    const context = await browser.newContext({locale:'zh-CN',viewport:{width:1365,height:870}})
    const page = await context.newPage()
    page.setDefaultTimeout(7000)
    const browserErrors = []
    page.on('pageerror',e=>browserErrors.push(e.message))
    page.on('response',r=>{ if (r.status()>=400) browserErrors.push([r.status(),r.url()]) })
    const click = async name => page.getByRole('button',{name,exact:true}).click()
    const see = async content => page.getByText(content,{exact:false}).first().waitFor({state:'visible'})
    const routes = {
      meeting:'远川交付评审会',
      market:'查看五区原始汇总',
      pricing:'两条运价中，哪条需要重算？',
      policy:'订单页快照',
    }
    const layout = async route => {
      const width = await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth])
      expect(width[0]>=width[1],route+' 页面不应整体横向溢出',width)
    }
    const visit = async name=>{
      await page.goto(base+'/#/'+name,{waitUntil:'domcontentloaded'})
      await see(routes[name])
      await layout(name)
    }
    await scenario('浏览器 · 会议核准、查阅、补充协议、撤权', async ()=>{
      await visit('meeting')
      console.log('资源',await page.locator('script[src]').evaluateAll(links=>links.map(l=>l.src)))
      await click('核准法务意见')
      await click('标为已查阅')
      await see('林岚已查阅')
      const share = page.getByRole('checkbox',{name:'法务可分享'})
      // Controlled fields are updated after the command round-trip. Read the
      // committed UI instead of checking a transient state during the click.
      await share.click()
      await see('当前权限已收紧')
      assert.equal(await share.isChecked(),false)
      await click('13:30')
      await see('周二 13:30')
      assert.doesNotMatch(await page.locator('body').innerText(),/已私信许宁一次/)
      await share.click()
      await page.getByRole('button',{name:'林岚已查阅',exact:true}).waitFor()
      assert.equal(await share.isChecked(),true)
      await page.locator('summary').filter({hasText:'合同版本与两批交期'}).click()
      await click('模拟收到补充协议草稿')
      await see('补充协议仍是草稿')
      await click('模拟双方确认生效')
      await see('远川供货合同-v4')
      await see('第二批 · 下周一')
      await click('核准法务意见')
      await see('标为已查阅')
      await click('撤回本场许可')
      await see('本场转写许可已撤回')
      await layout('meeting')
    })
    await scenario('浏览器 · 星核转化复查与同批重投',async ()=>{
      await visit('market')
      await click('复查第 30 天')
      await click('重投同一批次')
      await see('已提醒 1 次 · 去重 1 次')
      await click('无展会引流')
      await click('展会引流')
      await click('仅到 34 条')
      await click('仍缺 1 条')
      await see('原批次仍有缺项，转人工')
      await click('关闭转化查阅')
      await see('申请转化汇总查阅权')
      await see('闭展第 31 天')
      await layout('market')
    })
    await scenario('浏览器 · 运价双回调与核对',async ()=>{
      await visit('pricing')
      await click('缺原通知')
      await click('08:10 两个回调')
      await see('S8-v3')
      const permit = page.getByRole('checkbox',{name:'允许备稿'})
      await permit.click()
      await see('仅建议')
      assert.equal(await permit.isChecked(),false)
      assert.doesNotMatch(await page.locator('body').innerText(),/私有试算稿/)
      await permit.click()
      await see('私有试算稿')
      assert.equal(await permit.isChecked(),true)
      await click('标为已核对')
      await see('已核对试算')
      await click('两线锁价')
      await see('本轮模拟外查 0 / 1')
      await layout('pricing')
    })
    await scenario('浏览器 · 运价证据状态与不适用通知',async ()=>{
      await visit('pricing')
      await click('缺原通知')
      await click('差一角')
      await see('两份依据相差 0.10 元／升')
      assert.deepEqual(await page.locator('.bx-stack .bx-lane .bx-pill').allTextContents(),['已收到','已收到'])
      await click('同时缩至甲线')
      await see('只保留甲线')
      await see('林岚负责两条线路，周二 09:00 前提交运价。')
      assert.doesNotMatch(await page.locator('body').innerText(),/林岚负责甲线/)
      await click('10 点生效')
      await see('已有通知不适用于本次计价，等待适用版本；S8 与 K9 一致才试算。')
      await see('待适用版本')
    })
    await scenario('浏览器 · 政策逐页复核',async ()=>{
      await visit('policy')
      const text = await page.locator('body').innerText()
      console.log('公告展示',text.split('\n').find(x=>x.includes('第 7 条')))
      assert.match(text,/第 7 条 · 订单确认页 · 2026-12-21 生效/)
      await click('从征求意见稿演练')
      await click('模拟正式公告生效')
      await click('核准修订稿')
      await see('修订后展示时点一致')
      await click('检查 3 个测试页')
      await click('登记模拟发布')
      await click('复核批量订购')
      await see('线上复核 1 / 2')
      await click('复核服务续订')
      await see('两项复核完毕')
      await page.reload({waitUntil:'domcontentloaded'})
      await see('两项复核完毕')
      await layout('policy')
    })
    const mobile = await browser.newContext({locale:'zh-CN',isMobile:true,hasTouch:true,viewport:{width:390,height:844}})
    const phone = await mobile.newPage()
    phone.setDefaultTimeout(7000)
    phone.on('pageerror',e=>browserErrors.push(e.message))
    phone.on('response',r=>{ if (r.status()>=400) browserErrors.push([r.status(),r.url()]) })
    const tap = name => phone.getByRole('button',{name,exact:true}).tap()
    const show = text => phone.getByText(text,{exact:false}).first().waitFor({state:'visible'})
    const checkPhone = async ()=>assert.deepEqual(
      await phone.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]), [390,390])
    for (const name of Object.keys(routes)) {
      await scenario('手机触控与宽度 · '+name,async ()=>{
        await phone.goto(base+'/#/'+name,{waitUntil:'domcontentloaded'})
        await show(routes[name])
        await checkPhone()
        if (name==='meeting') {
          await tap('逐句回放')
          await tap('快进散会')
          await show('周二 14:00')
          await tap('核准法务意见')
          await show('标为已查阅')
        } else if (name==='market') {
          await tap('仅到 34 条')
          await tap('复查第 31 天')
          await show('已提醒 1 次 · 去重 0 次')
          await show('闭展第 31 天')
        } else if (name==='pricing') {
          await tap('缺原通知')
          await tap('08:30 仍缺证')
          await show('已提醒林岚人工核价')
        } else {
          await tap('核准修订稿')
          await tap('检查 3 个测试页')
          await phone.getByRole('checkbox',{name:'模拟续订页仍为旧版'}).tap()
          await tap('登记模拟发布')
          await tap('复核服务续订')
          await show('有页面未通过')
          await show('线上需修复')
          await show('线上复核 0 / 2')
          assert.doesNotMatch(await phone.locator('body').innerText(),/两项复核完毕/)
        }
        await checkPhone()
      })
    }
    assert.deepEqual(browserErrors,[])
  } finally { await browser.close() }
}

// Both direct invocation and node --test must actually check the running demo.
const {application,mode,version,workers,database} = await (await local('/v1/health')).json()
assert.equal(application,'nexus-workbench')
assert.equal(mode,'local-demo')
console.log(new Date().toISOString(),base,{version,workers,database})
if (process.argv[2]) await scenario('HTML 提取与项目规则逐行比对',()=>reference(process.argv[2]))
else console.log('未指定 HTML 原稿，跳过提取文本比对')
for (const fn of [isolation,simultaneousWrites,meeting,market,pricing,policy,desktopAndPhone]) await scenario(fn.name,fn)
console.log('未通过条目',errors)
process.exitCode = errors ? 1 : 0
