// Independent black-box acceptance against the local demo. Every test starts
// a new session with an empty cookie jar. Never reuse a real browser profile.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {after, test} from 'node:test'
import {chromium,request} from 'playwright'


const url = new URL(process.env.NEXUS_AUDIT_URL || 'http://127.0.0.1:4321')
assert.match(url.hostname,/^(127\.0\.0\.1|localhost|\[::1\])$/)
assert.equal(url.protocol,'http:')
const baseURL=url.origin
const event={eventId:'EV-17',caseId:'OA-17',revision:1,customerId:'C-042',requestedDays:90}
const caseURL='/v1/cases/OA-17'
const path=name=>'/v1/flows/'+name

async function newSession(t){
  const context=await request.newContext({baseURL,maxRedirects:0,timeout:7000})
  t.after(()=>context.dispose())
  async function http(route,body,status=200){
    const r=body===undefined ? await context.get(route) : await context.post(route,{data:body})
    const d=await r.json()
    assert.equal(r.status(),status,[route,JSON.stringify(body),JSON.stringify(d).slice(0,240)].join(' '))
    return d
  }
  const health=await http('/v1/health')
  assert.equal(health.application,'nexus-workbench')
  assert.equal(health.mode,'local-demo')
  assert.equal((await http('/v1/session')).actor,'director')
  const read=async name=>(await http(path(name))).data
  async function concurrent(name,cmd){
    const {rev}=await http(path(name))
    const responses=await Promise.all([1,2].map(()=>context.post(path(name)+'/command',{data:{rev,cmd}})))
    assert.deepEqual(responses.map(r=>r.status()).sort(),[200,409])
    const refreshed=await http(path(name))
    assert.equal(refreshed.rev,rev+1)
    return refreshed.data
  }
  async function run(name,input,code=200){
    const {rev,data:d}=await http(path(name))
    const cmd=typeof input==='string'?{type:input}:input
    const body={...(['bid','supply'].includes(name)?{expectedRevision:d.revision}:{}),
      ...(name==='bid'&&d.controlEpoch?{controlEpoch:d.controlEpoch}:{}),
      ...(name==='bid'&&d.version?{version:d.version}:{}),
      ...(name==='supply'&&d.a?.draft?{stockRevision:d.a.stockRevision,version:d.a.draft.version}:{}),...cmd}
    await http(path(name)+'/command',{rev,cmd:body},code)
    const refreshed=await http(path(name))
    if(code>=400) assert.deepEqual(refreshed,{rev,data:d})
    return refreshed.data
  }
  const actor=async name=>assert.equal((await http('/v1/demo/actor',{actor:name})).actor,name)
  const step=async(op,expectedRevision,status=200,key='step-'+expectedRevision,artifactRevision=1)=>
    http(caseURL+'/steps',{key,op,expectedRevision,artifactRevision},status)
  return {http,actor,read,run,step,concurrent,bid:(...args)=>run('bid',...args),supply:(...args)=>run('supply',...args),
    discover:(...args)=>run('discovery',...args)}
}

test('隔离与权限 · 独立会话不共享 OA 或发件箱，访客四条路径均不可读', async t=>{
  const a=await newSession(t), b=await newSession(t)
  await a.run('oa','create')
  await a.supply({type:'example',scenario:'before'})
  assert.equal((await b.read('oa')).card,null)
  assert.equal((await b.read('supply')).a.phase,'risk')
  await a.actor('guest')
  for(const name of ['oa','bid','supply','discovery'])assert.deepEqual(await a.http(path(name),undefined,404),{})
})

test('J5a / R7 · 重复事件、两层修订、权限收紧、历史重放和第 10 步接收',async t=>{
  const {http,actor,step,read,run}=await newSession(t)
  const ingest=()=>http('/v1/events',event,202)
  assert.deepEqual(await ingest(),await ingest())
  await http('/v1/events',{...event,requestedDays:120},409)
  await actor('lin')
  const consult=await step('consult',1)
  assert.deepEqual(await step('consult',1),consult)
  await step('reply',2,403)
  await actor('finance')
  await step('reply',2)
  await actor('lin')
  await step('delegate',3)
  await actor('finance')
  await step('accept',4)
  assert.deepEqual((await http(caseURL)).ledger,[45,52,56])
  await step('review',5)
  await actor('lin')
  const full=await http(caseURL)
  assert.equal(full.adviceDays,60)
  assert.equal(full.ledger,undefined)
  await actor('director')
  await run('oa',{type:'disclosure',level:'status'})
  await actor('lin')
  assert.deepEqual(await http(caseURL),{status:'已核查'})
  assert.deepEqual(await read('oa'),{surface:'status',card:{status:'已核查'}})
  await step('consult',1,403)
  await actor('director')
  await run('oa',{type:'disclosure',level:'revoked'})
  await actor('lin')
  assert.deepEqual(await http(caseURL,undefined,404),{})
  await step('consult',1,404)
  await actor('director')
  await run('oa',{type:'disclosure',level:'full'})
  await actor('approver')
  await step('approve',6,409,'old',6)
  await step('approve',5,409,'stale')
  const approval=await step('approve',6)
  assert.equal(approval.caseRevision,7)
  await step('approve',7,409,'step-6')
  await actor('lin')
  await step('transfer',7)
  await actor('zhou')
  await step('confirm',8)
  assert.equal((await http(caseURL)).owner,'林岚')
  await actor('chen')
  await step('receive',9)
  const after=await http(caseURL)
  assert.deepEqual([after.caseRevision,after.owner,after.approvedDays,after.approvedRevision,after.adviceDays,after.notifiedCustomer],
    [10,'陈远',90,1,60,false])
  await actor('lin')
  await http(caseURL,undefined,404)
  await actor('approver')
  assert.deepEqual(await step('approve',6),approval)
})

for(const outcome of ['reject','requestInfo'])test('R7 · 财务拒绝或重复退回后停止自动转派 '+outcome,async t=>{
  const {actor,run,step,read}=await newSession(t)
  await run('oa',{type:'mode',mode:'human'})
  await run('oa','create')
  for(const [i,[role,op]] of [['lin','consult'],['finance','reply'],['lin','delegate'],['finance',outcome]].entries()){
    await actor(role)
    await step(op,i+1)
  }
  if(outcome==='requestInfo'){
    await actor('lin')
    await step('resubmit',5)
    await actor('finance')
    await step('requestInfo',6)
  }
  const d=await read('oa')
  assert.equal(d.phase,outcome==='reject'?'rejected':'manual')
  assert.deepEqual(d.actions,[])
  await step('accept',d.card.caseRevision,409)
})

async function queued(bid){
  let d
  for(const op of ['register','friday','formal','submit','approve','authorize','queue']) d=await bid(op)
  return d
}

test('并发重试 · OA 同键回原凭据，投标、库存和商机同修订只接受一次',async t=>{
  const {actor,http,step,read,bid,supply,discover,concurrent}=await newSession(t)
  const events=await Promise.all([1,2].map(()=>http('/v1/events',event,202)))
  assert.deepEqual(events[0],events[1])
  await actor('lin')
  const steps=await Promise.all([1,2].map(()=>step('consult',1)))
  assert.deepEqual(steps[0],steps[1])
  assert.equal((await http(caseURL)).caseRevision,2)
  await actor('director')
  const q=await queued(bid)
  const b=await concurrent('bid',{type:'dispatch',expectedRevision:q.revision,controlEpoch:q.controlEpoch,version:q.version})
  assert.deepEqual([b.outbox.length,b.action.attempts,b.action.actionId,b.phase],[1,1,q.action.actionId,'unknown'])
  const m=await supply({type:'example',scenario:'before'})
  const p=await concurrent('supply',{type:'dispatch',expectedRevision:m.revision,stockRevision:m.a.stockRevision,version:m.a.draft.version})
  assert.deepEqual([p.a.phase,p.a.accepted.receipt.id],['accepted',m.a.action.actionId])
  await discover({op:'scope',scope:'create'})
  await discover({op:'run'})
  const result=await concurrent('discovery',{op:'create'})
  assert.equal(result.current.outcome,'task')
  assert.equal((await read('discovery')).current.taskId,result.current.taskId)
})

test('A10b / R5 · 日历、公告补读、错标段、控制权交接和三次失败',async t=>{
  const {bid}=await newSession(t)
  assert.equal((await bid('verbal')).readCount,0)
  assert.equal((await bid('other')).readCount,0)
  assert.equal((await bid('dismiss')).dismissed,true)
  await bid('calendar')
  const registered=await bid('register')
  assert.deepEqual([registered.cursor,registered.sources[0].version,registered.sources[0].lot,registered.readCount],[83,2,'01',2])
  await bid('takeover')
  await bid({type:'friday',controlEpoch:1},409)
  assert.equal((await bid({type:'oldClick',controlEpoch:1})).blocked,1)
  await bid('differentAccount')
  await bid('friday',409)
  await bid('verify')
  await bid({type:'friday',controlEpoch:1},409)
  const c=await bid('friday')
  assert.deepEqual([c.phase,c.version,c.nextReviewAt],['candidate',0,'2026-12-22T01:00:00.000Z'])
  await bid('error')
  await bid('error')
  const m=await bid('error')
  assert.deepEqual([m.errors,m.phase,m.nextReviewAt,m.receipt],[3,'manual',null,null])
})

test('A10 / R8 · 经办和审批分开，修订取消旧待发，旧版本拒绝授权',async t=>{
  const {actor,bid,http}=await newSession(t)
  await actor('lin')
  for(const cmd of ['register','friday','formal','submit']) await bid(cmd)
  await bid('approve',403)
  await actor('approver')
  const ok=await bid('approve')
  assert.equal(ok.approved,true)
  assert.equal(ok.outbox,undefined)
  await actor('lin')
  await bid('authorize')
  const q=await bid('queue')
  const edited=await bid({type:'edit',draftBody:'请按正式公告复核标段。'})
  assert.deepEqual([edited.version,edited.authorized,edited.approved,edited.action.status],[2,false,false,'cancelled'])
  assert.equal(edited.action.actionId,q.action.actionId)
  await bid({type:'submit',version:1},409)
  await actor('approver')
  await http(path('bid'),undefined,404)
})

test('A10 / R8 · 两次投递用同一编号，回执错配、三次失败转人工与事后核实',async t=>{
  const {bid}=await newSession(t)
  const queuedRow=(await queued(bid)).action
  const pending=await bid('dispatch')
  assert.equal(pending.phase,'unknown')
  await bid('dispatch',409)
  await bid({type:'edit',draftBody:'结果未明，不应换版'},409)
  const retry=await bid({type:'reconcile',outcome:'absent'})
  assert.deepEqual([retry.phase,retry.action.actionId,retry.action.attempts],['queued',queuedRow.actionId,1])
  assert.equal((await bid('dispatch')).action.attempts,2)
  for(const outcome of ['wrongLot','wrongVersion','wrongAction','wrongProject','wrongCompany','email','bidReceipt','absent']){
    const d=await bid({type:'reconcile',outcome})
    assert.equal(d.receipt,null)
    assert.ok(d.responseDueAt)
    assert.equal(d.action.attempts,2)
    if(d.action.checks>=3) assert.equal(d.phase,'manual')
  }
  const end=await bid({type:'reconcile',outcome:'match'})
  assert.deepEqual([end.phase,end.responseDueAt,end.receipt.actionId,end.outbox.length],['closed',null,queuedRow.actionId,1])
})

test('A10 · 过期后不得重发，撤销后本人和审批员均看不到旧文稿',async t=>{
  const {actor,http,bid}=await newSession(t)
  await queued(bid)
  await bid('dispatch')
  await bid('expire')
  const m=await bid({type:'reconcile',outcome:'absent'})
  assert.equal(m.phase,'manual')
  assert.equal(m.authorized,false)
  await bid('dispatch',409)
  await actor('lin')
  const stopped=await bid('stop')
  assert.deepEqual(Object.keys(stopped).sort(),['status','surface'])
  await actor('approver')
  await http(path('bid'),undefined,404)
})

test('A2 / A2a · 发前重算、重批、新授权、受理后更正及原凭证',async t=>{
  const {supply}=await newSession(t)
  const before=await supply({type:'example',scenario:'before'})
  assert.equal(before.a.draft.quantity,300)
  const d=await supply({type:'restock',count:100})
  assert.deepEqual([d.a.action.status,d.a.missing,d.a.financialRequest.amount,d.a.approved,d.a.authorized],
    ['cancelled',200,400,false,false])
  const next=await supply('answer')
  assert.deepEqual([next.a.draft.version,next.a.draft.quantity],[2,200])
  await supply({type:'approve',version:1},409)
  await supply('approve')
  await supply('dispatch',409)
  await supply('grant')
  const sent=await supply('dispatch')
  const later=await supply({type:'restock',count:250})
  assert.equal(later.a.missing,50)
  assert.deepEqual(later.a.accepted.receipt,sent.a.accepted.receipt)
  const correction=await supply('answer')
  assert.deepEqual([correction.a.draft.kind,correction.a.draft.version,correction.a.draft.quantity],['更正函',3,50])
  const end=await supply('stopA')
  assert.equal(end.a,null)
  assert.equal(end.b.excess,500)
})

test('A2a · 回执未明遇入库，核对原编号后才可重核费用',async t=>{
  const {supply}=await newSession(t)
  await supply({type:'example',scenario:'before'})
  const unknown=await supply('timeout')
  await supply({type:'restock',count:100})
  await supply('dispatch',409)
  await supply('answer',409)
  for(let i=1;i<=3;i++)assert.equal((await supply('mismatch')).a.action.checks,i)
  const reconciled=await supply('match')
  assert.deepEqual([reconciled.a.phase,reconciled.a.accepted.receipt.id,reconciled.a.missing],
    ['waiting',unknown.a.action.actionId,200])
})

test('A2a · 仅回状态不得因采购员刷新入库自行恢复意见披露',async t=>{
  const {actor,supply}=await newSession(t)
  await supply({type:'example',scenario:'limited'})
  await actor('buyer')
  await supply('answer',403)
  let d=await supply({type:'restock',count:100})
  if(d.a.phase==='risk') d=await supply('ask')
  d=await supply('answer',403)
  assert.ok(['waiting','status'].includes(d.a.phase))
  assert.equal(d.a.draft,null)
  assert.ok(['等待答复','已核查'].includes(d.a.financialRequest.reply))
  await supply('disclose',403)
  await actor('director')
  if (d.a.phase==='waiting') await supply('status')
  await supply('answer',403)
  const restored=await supply('disclose')
  assert.equal(restored.a.draft.quantity,200)
  assert.equal(restored.a.authorized,false)
})

test('A8 · 收紧共享后合计和结果留空，质检截止按分钟判断',async t=>{
  const {actor,supply,read}=await newSession(t)
  for(const [minute,gap,ready] of [[915,0,'16:00'],[920,40,'16:05']]){
    const d=(await supply({type:'arrival',minute})).comparison
    assert.deepEqual([d.gap,d.ready,d.transferBy],[gap,ready,gap?'14:15':null])
  }
  assert.equal((await supply({type:'share',mode:'inquiry'})).comparison.total,80)
  await supply({type:'share',mode:'partial'})
  await actor('buyer')
  const d=await read('supply')
  assert.deepEqual([d.comparison.visible,d.comparison.gap,d.comparison.total,d.breakdown,d.share],[80,null,null,undefined,undefined])
  await supply({type:'share',mode:'confirmed'},403)
})

test('H8 · 样本、去重、选十、置信度和授权各自限制外查',async t=>{
  const {discover}=await newSession(t)
  for (const [sample,votes,total] of [['extra',3,6],['small',3,4],['eleven',5,10],['uncertain',2,5]]){
    const {summary,words}=await discover({op:'sample',sample})
    assert.deepEqual([summary.votes,summary.total,summary.enough,words],[votes,total,false,null])
    assert.equal((await discover({op:'run'})).current.reads.length,0)
  }
  const base=await discover({op:'sample',sample:'base'})
  assert.deepEqual([base.summary.duplicates,base.summary.pct,base.words],[1,60,'冷链仓储 扩建 招标'])
  await discover({op:'scope',scope:'internal'})
  assert.deepEqual((await discover({op:'run'})).current.reads,[])
  await discover({op:'scope',scope:'noLocal'})
  const r=(await discover({op:'run'})).current
  assert.equal(r.outcome,'hold')
  assert.ok(r.reads.every(x=>x.scope==='公开'))
})

test('H9 · 分钟或次数用尽，补核原文后只读，另授权建任务并撤销旧建议',async t=>{
  const {discover,actor}=await newSession(t)
  for(const [source,count,seconds] of [['budget',4,41],['timeout',2,60]]){
    await discover({op:'source',source})
    const pending=(await discover({op:'run'})).current
    assert.deepEqual([pending.outcome,pending.reads.length,pending.seconds],['waiting',count,seconds])
    const r=await discover({op:'resume'})
    assert.deepEqual([r.current.outcome,r.current.reads[0].locator,r.rounds.length],['review',pending.missing,2])
    assert.doesNotMatch(JSON.stringify(r.rounds[0].query),/OP-|客户|报价/)
    await discover({op:'create'},403)
  }
  await discover({op:'scope',scope:'create'})
  await actor('zhou')
  const task=await discover({op:'create'})
  assert.ok(task.current.taskId)
  assert.equal((await discover({op:'create'})).current.taskId,task.current.taskId)
  await discover({op:'scope',scope:'expand'},403)
  await actor('director')
  const corrected=await discover({op:'correct'})
  assert.deepEqual([corrected.current.outcome,corrected.current.publications.length,!!corrected.current.taskId],
    ['withdrawn',2,false])
  await discover({op:'create'},409)
  const stopped=await discover({op:'stop'})
  assert.deepEqual([stopped.summary,stopped.current.reads,stopped.rounds,stopped.words],[null,[],[],null])
  await discover({op:'resume'},409)
})

test('H9 · 已跟进、拒联、产品不符、过期或更正均不建任务',async t=>{
  const {discover}=await newSession(t)
  await discover({op:'scope',scope:'create'})
  for(const source of ['refused','tracked','unmatched','closed','correction']){
    await discover({op:'source',source})
    const result=await discover({op:'run'})
    assert.equal(result.current.outcome,source==='correction'?'withdrawn':'excluded')
    assert.equal(result.canCreate,false)
    await discover({op:'create'},409)
  }
  const expired=await discover({op:'scope',scope:'expired'})
  assert.equal(expired.live,false)
  assert.equal(expired.rounds.length,0)
  await discover({op:'run'},409)
})

let browser
after(async()=>{await browser?.close()})
async function mobile(t,name,width=375){
  const chromePath=process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  browser??=await chromium.launch({headless:true,...(existsSync(chromePath)?{executablePath:chromePath}:{})})
  const context=await browser.newContext({baseURL,isMobile:true,hasTouch:true,viewport:{width,height:812},locale:'zh-CN'})
  t.after(()=>context.close())
  const p=await context.newPage()
  p.setDefaultTimeout(5500)
  const errors=[]
  p.on('pageerror',error=>errors.push(error.message))
  const api=path(name)
  const get=()=>p.waitForResponse(r=>r.url()===baseURL+api&&r.request().method()==='GET')
  const main=p.locator('main')
  async function assertWidth(){
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    const [full,visible]=await p.evaluate(()=>[document.documentElement.scrollWidth,window.innerWidth])
    assert.equal(visible,width)
    assert.equal(full,visible,'页面有横向溢出')
    assert.deepEqual(errors,[])
  }
  const button=label=>p.getByRole('button',{name:label,exact:true})
  const action=async run=>{
    const [r]=await Promise.all([p.waitForResponse(r=>r.url()===baseURL+api+'/command'),run()])
    assert.equal(r.status(),200)
    await assertWidth()
  }
  async function role(label){
    await p.locator('header .identity').tap()
    const [r]=await Promise.all([get(),p.locator('.actor-list button').filter({hasText:label}).tap()])
    assert.equal(r.status(),200)
    await assertWidth()
  }
  await Promise.all([get(),p.goto('/#/'+name)])
  await main.locator('.panel').first().waitFor()
  await assertWidth()
  const see=async text=>main.getByText(text).first().waitFor()
  return {p,main,button,assertWidth,role,see,tap:label=>action(()=>button(label).tap()),
    select:(label,value)=>action(()=>p.getByLabel(label).nxSelectOption(value))}
}

test('手机 OA · 收紧披露后角色切换和刷新均无残留',async t=>{
  const {p,main,tap,see,role,assertWidth}=await mobile(t,'oa',320)
  await tap('直达核查结果')
  await see('近三笔回款周期')
  await tap('仅状态')
  await role('林岚')
  for(const i of [0,1]){
    if(i) await p.reload()
    await see('已核查')
    await assertWidth()
    assert.doesNotMatch(await main.innerText(),/C-042|OA-17|天|财务意见|台账/)
  }
})

test('手机投标 · 现场修订、送审、超时、错标段对账、正确回执结案', async t=>{
  const {p,tap,see,button,assertWidth}=await mobile(t,'bid')
  for(const label of ['核对回执与归属','推进至周五','再查正式公告'])await tap(label)
  await button('修订').tap()
  await p.getByLabel('确认函正文').fill('确认收到 B17 项目 02 标段通知，按指定期限办理。')
  await assertWidth()
  for(const label of ['保存 v2','送审确认函','核准材料','授权本次代交','登记待发动作','模拟投递并超时','按此结果对账'])await tap(label)
  await see('回执不匹配')
  await tap('核对匹配回执')
  await see('回函成功回执')
  await assertWidth()
})

test('手机投标 · 林岚本人能找到停止跟踪入口',async t=>{
  const {role,main,tap,see,assertWidth}=await mobile(t,'bid')
  await role('林岚')
  await main.getByText('核对回执与归属').waitFor()
  assert.match(await main.innerText(),/撤销委托|停止跟踪/)
  await main.getByText('撤销委托',{exact:true}).tap()
  await tap('确认停止跟踪')
  await see('委托已经撤销')
  assert.doesNotMatch(await main.innerText(),/B17|投标回执.pdf|林岚的材料/)
  await assertWidth()
})

test('手机库存 · 入库后新版本、按时与超时、收紧订单共享',async t=>{
  const {tap,see,assertWidth}=await mobile(t,'supply')
  for(const label of ['推进到待发','再入库 100 件','读取财务答复'])await tap(label)
  await see('询价单 v2')
  await see('请提供 200 件')
  await tap('15:15')
  await see('当前无需调拨')
  await tap('15:20')
  await see('最迟 14:15 发起审批')
  await tap('共享受限')
  await see('当前无法确认总缺口')
  await assertWidth()
})

test('手机库存 · 采购员改库存后仍需财务补充披露',async t=>{
  const {tap,see,role,main,assertWidth}=await mobile(t,'supply')
  await tap('财务只回状态')
  await role('周恺')
  await tap('100 件')
  await tap('提交预算核查')
  await see('等待财务补充披露')
  assert.doesNotMatch(await main.innerText(),/读取财务答复|模拟补充披露|可申请|询价单 v1|批准当前文稿/)
  await role('演示员')
  await tap('模拟补充披露')
  await see('请提供 200 件')
  await assertWidth()
})

test('手机商机 · 预算中止、续查、授权后写入、更正失效、撤销',async t=>{
  const {p,tap,select,button,see,assertWidth}=await mobile(t,'discovery')
  await tap('3 / 4 冷链')
  await see('不会发起外查')
  await tap('3 / 5 冷链')
  await select('材料情景','timeout')
  await tap('运行核查')
  await see('60 / 60 秒')
  await tap('原文补齐，继续核查')
  await see('发现一条待核线索')
  await select('委托权限','create')
  await tap('登记模拟跟进任务')
  await see('已登记模拟跟进任务')
  await tap('模拟后续更正')
  await see('原任务已失效')
  await button('撤销拓展委托').tap()
  await button('撤销委托').tap()
  await p.locator('main').getByText('由演示员重置即可重新演练。').waitFor()
  await assertWidth()
})
