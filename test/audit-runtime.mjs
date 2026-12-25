/**
 * Independent v0.14 acceptance checks. Run against an already running local demo:
 *   node --test test/audit-runtime.mjs
 * Override NEXUS_AUDIT_PORT for a different loopback port. An isolated temporary
 * PostgreSQL cluster exercises lease recovery without touching the live service.
 */
import assert from 'node:assert/strict'
import {after, test} from 'node:test'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {join, resolve, dirname, basename} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {request, chromium} from 'playwright'
import pg from 'pg'

const port=Number(process.env.NEXUS_AUDIT_PORT||4321)
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535)
const baseURL='http://127.0.0.1:'+port
const next=1980, tomorrow=3420
const track='这周每天帮我查远川的扩建进展。'
const config={subject:'ORG-7',project:'L2',product:'输送机',material:'conveyor',callback:true,canDraft:true,available:true}
const event={eventId:'audit-oa-01',caseId:'OA-17',revision:1,customerId:'C-042',requestedDays:90}
const ids=v=>v.result.evidence.map(e=>e.id)
const lastRound=v=>v.activity.find(e=>e.kind==='round').extra
const draftPath=v=>'drafts/'+v.generation+'/'+v.draft.id
const stamp=(v,cmd)=>({generation:v.generation,revision:v.rev,...cmd})

async function api(client) {
  const exchange=async (path,data,expected=200,headers={})=>{
    const response=await client.fetch('/v1/'+path,{method:data?'POST':'GET',data,headers,maxRedirects:0})
    const body=await response.json()
    assert.equal(response.status(),expected,path+' '+JSON.stringify(body).slice(0,140))
    if(expected===404)assert.deepEqual(body,{})
    return body
  }
  const get=(path,expected=200,headers={})=>exchange(path,undefined,expected,headers)
  const health=await get('health')
  assert.deepEqual([health.application,health.mode,health.database],['nexus-workbench','local-demo','PostgreSQL'])
  const session=await get('session')
  assert.equal(session.actor,'director')
  const actor=actor=>exchange('demo/actor',{actor})
  async function read(ready=v=>!v.waitingWorker){
    const start=performance.now()
    for(;;){
      const v=await get('sales')
      if(ready(v))return v
      assert.ok(performance.now()-start<15_000,'背景调查未按预期完成')
      await delay(85)
    }
  }
  async function act(op,fields={}){
    const v=await read()
    await exchange('sales/commands',stamp(v,{op,...fields}))
    return read()
  }
  const reset=(scenario,fields={})=>act('reset',{scenario,...fields})
  const memory=async()=> (await get('flows/memory')).data
  const change=async(op,fields={},status=200)=>{
    const {rev}=await get('flows/memory')
    await exchange('flows/memory/'+(op==='reset'?'reset':'command'),{rev,cmd:{op,...fields}},status)
    return memory()
  }
  return {actor,read,act,reset,get,exchange,memory,change,session}
}

function check(title,run) {
  test(title,async()=>{
    const context=await request.newContext({baseURL})
    try {
      const app=await api(context)
      await app.read()
      await run(app)
    } finally {await context.dispose()}
  })
}
let browser
after(async()=>{await browser?.close()})
function interact(title,run) {
  test(title,async()=>{
    const executablePath=[process.env.NEXUS_AUDIT_CHROME,
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>p&&existsSync(p))
    browser??=await chromium.launch({headless:true,executablePath})
    const context=await browser.newContext({baseURL,viewport:{width:1350,height:860}})
    const page=await context.newPage()
    const errors=[]
    page.on('pageerror',err=>errors.push(err.message))
    page.setDefaultTimeout(8000)
    try {
      const app=await api(context.request)
      await app.read()
      const btn=name=>page.getByRole('button',{name,exact:true})
      await run({...app,btn,page,context})
      assert.deepEqual(errors,[])
    } finally {await context.close()}
  })
}

check('R3a / A1 · 周一待核，来源轮询、主动复查、回调、同时到达和事件重放',async({act,reset,read})=>{
  const initial=await read()
  assert.equal(initial.status,'waiting')
  assert.deepEqual(ids(initial),['N8','C17'])
  assert.equal(initial.at,1022)
  assert.equal(initial.nextReviewAt,next)
  assert.equal(initial.nextReviewUtc,'2026-12-22T01:00:00.000Z')
  for(const op of ['patrol','poll','poll']) {
    const v=await act(op)
    assert.equal(v.runs,1)
    assert.equal(v.draft,null)
    assert.equal(v.nextReviewAt,next)
  }
  for(const [op,reasons] of [['callback',['询价回调']],['timer',['到期复查']],['due',['询价回调','到期复查']]]) {
    await reset('normal')
    const v=await act(op)
    assert.deepEqual(lastRound(v).triggers.sort(),reasons.sort())
    assert.equal(v.at,op==='callback'?1975:next)
    assert.equal(v.runs,2)
    assert.equal(v.status,'review')
    assert.equal(v.nextReviewAt,null)
    assert.deepEqual(ids(v),['N8','C17','Q17'])
    assert.match(v.draft.content,/二号线输送机/)
    assert.equal(v.draft.reviewed,false)
    const replay=await act(op)
    assert.equal(replay.runs,2)
    assert.deepEqual(replay.draft,v.draft)
  }
})

check('R3a / R3b · 撤权后不重启，早到冲突保留预约，禁止备稿不损失建议',async({reset,act,exchange})=>{
  await reset('revoked')
  const blocked=await act('due')
  assert.equal(blocked.redacted,true)
  assert.equal(blocked.status,'stopped')
  assert.ok(!('draft' in blocked||'result' in blocked||'activity' in blocked))
  const restored=await act('restore')
  assert.equal(restored.status,'stopped')
  await exchange('sales/commands',stamp(restored,{op:'callback'}),409)
  await reset('wrong')
  const early=await act('early')
  assert.deepEqual([early.at,early.runs,early.nextReviewAt],[1978,2,next])
  const due=await act('timer')
  assert.deepEqual([due.status,due.runs,due.nextReviewAt,due.draft],['waiting',3,tomorrow,null])
  await reset('noDraft')
  await act('early')
  const advice=await act('due')
  assert.deepEqual([advice.status,advice.runs,advice.nextReviewAt,advice.draft],['review',2,null,null])
  assert.match(advice.result.suggestion,/规格/)
  assert.equal(lastRound(advice).tools.some(t=>t.tool==='saveDraft'),false)
})

check('R3b · 08:58 冲突，09:00 只靠到期重查修正后的询价',async({act,reset})=>{
  await reset('corrected')
  const early=await act('early')
  assert.deepEqual([early.result.evidence[2].version,early.result.evidence[2].confirmed,early.nextReviewAt],[1,false,next])
  const due=await act('due')
  assert.deepEqual([due.status,due.runs,due.result.evidence[2].version,due.nextReviewAt],['review',3,2,null])
  assert.ok(due.draft)
  assert.deepEqual(lastRound(due).triggers,['到期复查'])
})

check('H3a / J7 · 主体、目录、名册延迟、版本替换和委托收窄',async({reset,act,get})=>{
  for(const scenario of ['missing','namesake']) {
    await reset(scenario)
    const v=await act('due')
    assert.equal(v.status,scenario==='missing'?'waiting':'silent')
    assert.equal(v.nextReviewAt,scenario==='missing'?tomorrow:null)
    assert.deepEqual(ids(v),['N8','C17'])
    assert.equal(v.activity.some(e=>e.extra?.tools?.some(t=>t.tool==='readOwn(inquiry)')),false)
  }
  for(const bad of [{material:'stapler'},{project:'L1'},{product:'订书机'},{available:false}]) {
    await reset('custom',{config:{...config,...bad}})
    const v=await act('due')
    assert.deepEqual([v.status,v.draft,v.nextReviewAt],['waiting',null,tomorrow])
    if(bad.available!==false)assert.equal(v.result.evidence.find(e=>e.id==='Q17').confirmed,false)
  }
  const late=await reset('roster')
  assert.deepEqual(ids(late),['N8'])
  const match=await act('poll')
  assert.deepEqual(lastRound(match).triggers,['名册补齐'])
  assert.deepEqual(ids(match),['N8','C17','Q17'])
  const edited=await act('revise')
  assert.deepEqual([edited.status,edited.noticeVersion,edited.draft],['waiting',2,null])
  await get(draftPath(match),404)
  const restricted=await act('narrow')
  assert.equal(restricted.status,'silent')
  assert.deepEqual(ids(restricted),['N8'])
})

check('J4b · 技术异常 5 分钟、10 分钟退避，再失败转人工，恢复后单稿',async({reset,act})=>{
  await reset('timeout')
  for(const [index,at] of [next,1985,1995].entries()){
    const v=await act(index?'again':'due')
    assert.deepEqual([v.status,v.at,v.attempts,v.draft],[index===2?'manual':'retry',at,index+1,null])
    assert.equal(v.nextReviewAt,[1985,1995,null][index])
    assert.match(v.diagnostic,/超时/)
    assert.equal(v.result.missing,undefined)
  }
  const result=await act('retry')
  assert.equal(result.status,'review')
  assert.equal(result.attempts,0)
  assert.ok(result.draft)
})

check('R4 / A1 · 不同会话、岗位、身份版本和草稿权限隔离',async({act,get,exchange,actor,read,session})=>{
  const base=await act('due')
  const path=draftPath(base)
  const peer=await request.newContext({baseURL})
  try {
    const other=await api(peer)
    const latest=await other.read()
    assert.notEqual(latest.generation,base.generation)
    await other.get(path,404)
    assert.equal(latest.runs,1)
  } finally {await peer.dispose()}
  await actor('lin')
  await get('sales',409,{'x-session-revision':String(session.rev)})
  await exchange('sales/commands',stamp(base,{op:'timer'}),403)
  const saved=await act('save',{id:base.draft.id,version:1,content:'仅本人测试用稿',reviewed:true})
  assert.equal(saved.draft.version,2)
  const stale=stamp(saved,{op:'save',id:base.draft.id,version:1,content:'旧改动',reviewed:false})
  await exchange('sales/commands',stale,409)
  for(const id of ['zhou','head','guest','finance','status','buyer','legal','chen','approver','boss']) {
    await actor(id)
    await get(path,404)
    await get('flows/memory',404)
    if(id==='zhou'||id==='head'){
      const v=await get('sales')
      assert.equal(v.aggregate,true)
      assert.equal(v.total,id==='zhou'?12:27)
      assert.doesNotMatch(JSON.stringify(v),/仅本人测试用稿|ORG-7|C17|Q17|远川/)
    } else await get('sales',404)
  }
  await actor('lin')
  assert.equal((await get(path)).content,'仅本人测试用稿')
  const advice=await act('draftRight',{enabled:false})
  assert.equal(advice.draft,null)
  assert.ok(advice.result.suggestion)
  await get(path,404)
  await act('draftRight',{enabled:true})
  assert.equal((await read()).draft,null)
  await get(path,404)
})

check('R1 / J5a · 业务事件重复、参数冲突、身份及与销售时钟隔离',async({get,exchange,read,actor})=>{
  const initial=await read()
  const endpoint='cases/OA-17'
  await get(endpoint,404)
  const accepted=await exchange('events',event,202)
  assert.equal(accepted.eventId,event.eventId)
  assert.deepEqual(await exchange('events',event,202),accepted)
  await exchange('events',{...event,requestedDays:60},409)
  assert.equal((await get(endpoint)).caseRevision,1)
  await actor('lin')
  await exchange('events',event,403)
  const after=await read()
  assert.deepEqual([after.rev,after.nextReviewAt,after.runs],[initial.rev,next,1])
  await actor('guest')
  await get(endpoint,404)
})

check('H2 / H4 / H5 / H6 · 转述、本人修改、来源停用、撤回共享和忽略期限',async({read,act,change})=>{
  for(const text of ['小张想每天查远川。','远川设备最近挺热闹的。','远川现在归隔壁组的小张了。']) {
    assert.equal((await change('ask',{text})).tracker,false)
  }
  await change('propose')
  await change('change',{hour:10})
  const changed=await change('merge')
  assert.deepEqual([changed.pref.hour,changed.pref.rev],[10,8])
  await change('reset')
  await change('propose')
  await change('disable')
  const off=await change('merge')
  assert.deepEqual([off.pref.hour,off.pref.quote,off.pref.sources],[null,'',[]])
  const hidden=await change('share',{value:false})
  assert.deepEqual([hidden.progress,hidden.next],[null,null])
  await change('ignore')
  const again=await change('rescan')
  assert.ok(!again.suggestion&&again.ignored)
  assert.equal((await read()).nextReviewAt,next)
  assert.equal((await act('due')).status,'review')
  const later=await change('after30')
  assert.ok(later.suggestion&&!later.ignored)
})

check('H2 · 已撤销的限期委托不得带入同名不同主体的新样例',async({change,act,reset,memory})=>{
  assert.ok((await change('ask',{text:track})).tracker)
  await act('revoke')
  assert.ok(!(await memory()).tracker)
  await act('restore')
  assert.ok(!(await memory()).tracker)
  await reset('namesake')
  const stale=await memory()
  const attempted=await change('ask',{text:track})
  assert.deepEqual([stale.tracker,Boolean(stale.lastPrompt),attempted.tracker],[false,false,false])
})

check('H2 · 模拟 31 天后不得继续显示本周五到期的委托',async({change})=>{
  assert.ok((await change('ask',{text:track})).tracker)
  await change('ignore')
  const later=await change('after30')
  assert.equal(later.day,31)
  assert.equal(later.tracker,false)
})
check('岗位隔离 · 普通经办人不能推进演示日期',async({actor,change})=>{
  await actor('lin')
  await change('ignore')
  await change('after30',{},403)
})

interact('R1 / A1 · 点击自动演示后关闭网页，再打开时后台已备稿并能复核',async({page,context,read})=>{
  await page.goto('/#/sales')
  await page.getByRole('button',{name:'自动演示'}).click()
  const started=await read(v=>v.playing)
  assert.equal(started.status,'waiting')
  await page.close()
  assert.equal(context.pages().length,0)
  // No status poll while the simulated business clock advances.
  await delay(5200)
  const v=await read()
  assert.equal(v.status,'review')
  assert.equal(v.runs,2)
  const reopened=await context.newPage()
  reopened.setDefaultTimeout(7000)
  await reopened.goto('/#/sales')
  await reopened.getByRole('button',{name:'查看邮件草稿'}).click()
  await reopened.getByRole('textbox',{name:'草稿正文'}).fill('合成复核，保持未发送。')
  await reopened.getByRole('button',{name:'复核并保存'}).click()
  await reopened.getByText('已复核',{exact:true}).waitFor()
  const reviewed=await read()
  assert.ok(reviewed.draft.reviewed)
  assert.equal(reviewed.draft.content,'合成复核，保持未发送。')
})

interact('J7 · 自定义四号线，公告更正后邮件主题与正文均应为四号线',async({page,btn,act,reset})=>{
  await reset('custom',{config:{...config,project:'L4'}})
  await act('due')
  await act('revise')
  await page.goto('/#/sales')
  await btn('查看邮件草稿').click()
  assert.match(await page.getByRole('textbox',{name:'草稿正文'}).inputValue(),/四号线/)
  assert.match(await page.locator('.draft-edit span').textContent(),/四号线/)
})

interact('J7 · 另一页发布公告更正时，已打开的原文必须刷新、关闭或标明过期',async({page,act})=>{
  await page.goto('/#/sales')
  await page.getByRole('button',{name:/N8/}).click()
  assert.match(await page.locator('blockquote').textContent(),/二号线/)
  await act('revise')
  await page.getByRole('button',{name:/N8.*四号线/}).waitFor()
  const text=(await page.locator('dialog').allTextContents()).join('')
  assert.ok(!text.includes('二号线')||/过期|失效|旧版|历史版本/.test(text),text)
})

interact('J4b · 查询超时后，界面可推进到两次重试并看到转人工',async({page,reset,act,read})=>{
  await reset('timeout')
  await act('due')
  await page.goto('/#/sales')
  for(const at of ['09:05','09:15']){
    await page.locator('.clockbar').getByText(new RegExp(at)).waitFor()
    const button=page.getByRole('button',{name:/推进.*重试|推进.*09:0?5|推进.*09:15|按时重试|模拟.*重试|下次重试/}).first()
    assert.ok(await button.isVisible(),'缺少推进至 '+at+' 的重试入口')
    await button.click()
  }
  await page.getByText('待人工核实',{exact:true}).first().waitFor()
  assert.equal((await read()).status,'manual')
})

interact('身份切换与共享摘要 · 浏览器同步清除私稿，恢复本人后可撤回共享',async({page,actor,btn,act,memory})=>{
  await act('due')
  await page.goto('/#/sales')
  await btn('查看邮件草稿').click()
  await page.getByRole('textbox',{name:'草稿正文'}).waitFor()
  await actor('guest')
  await page.getByText('当前身份无可见内容',{exact:true}).waitFor()
  assert.equal(await page.locator('textarea').count(),0)
  assert.doesNotMatch(await page.locator('body').innerText(),/远川|输送机|ORG-7/)
  await page.getByRole('button',{name:/切换身份/}).click()
  await page.getByRole('button',{name:/林岚.*销售经办人/}).click()
  await btn('查看邮件草稿').waitFor()
  await page.getByRole('link',{name:'委托与记忆'}).click()
  await page.getByRole('switch',{name:'共享进度摘要'}).click()
  await page.getByText(/个人管家当前没有获准共享的销售进度/).waitFor()
  assert.equal((await memory()).progress,null)
})

check('H4 · 问管家只读查进度，角色与分享范围从当前会话重新核对',async({read,act,actor,change,get,exchange})=>{
  const ask=(desk,text,status=200)=>exchange('progress',{desk,text},status)
  const personal='帮我接着昨天那件事。'
  const start=await read()
  const original=await get('flows/memory')
  const sales=await ask('sales','依据是什么？')
  assert.match(sales.answer,/N8/)
  assert.match(sales.answer,/C17/)
  assert.doesNotMatch(sales.answer,/Q17/)
  assert.match((await ask('sales','什么时候复查？')).answer,/周二 09:00/)
  const shared=await ask('personal',personal)
  assert.match(shared.answer,/周二 09:00/)
  assert.doesNotMatch(JSON.stringify(shared),/ORG-7|C17|Q17|N8/)
  assert.deepEqual((await ask('sales','替我取消跟进并把草稿发给客户')).basis,[])
  const stable=await read()
  assert.deepEqual([stable.rev,stable.runs,stable.nextReviewAt,stable.toolCalls],[start.rev,start.runs,start.nextReviewAt,start.toolCalls])
  assert.equal((await get('flows/memory')).rev,original.rev)
  await change('ask',{text:track})
  assert.equal((await ask('personal',personal)).options?.length,2)
  await change('share',{value:false})
  const empty=await ask('personal',personal)
  assert.deepEqual(empty.basis,[])
  assert.doesNotMatch(empty.answer,/远川|询价|N8|09:00/)
  assert.match((await ask('personal','每天的限期委托呢？')).answer,/周五/)
  const due=await act('due')
  assert.equal(due.status,'review')
  await actor('lin')
  assert.match((await ask('sales','询价依据是什么？')).answer,/Q17/)
  assert.deepEqual(await ask('personal',personal),empty)
  for(const identity of ['zhou','head','guest']){
    await actor(identity)
    const result=await ask('sales','询价依据是什么？')
    assert.doesNotMatch(JSON.stringify(result),/远川|Q17|C17|N8|输送机/)
    if(identity==='guest')assert.deepEqual(result,empty)
    else assert.match(result.answer,identity==='zhou'?/12 家/:/27 家/)
    await ask('personal',personal,404)
  }
  await actor('director')
  await act('revoke')
  assert.deepEqual(await ask('sales','询价依据是什么？'),empty)
})

interact('H4 · Chrome 查看销售依据，个人管家在存量委托与新跟踪之间要求澄清',async({page,btn,change})=>{
  await page.goto('/#/sales')
  await btn('问管家').click()
  await btn('依据是什么？').click()
  await page.locator('.ask-conversation p').filter({hasText:/C17/}).waitFor()
  assert.doesNotMatch(await page.locator('.ask-conversation p').innerText(),/Q17/)
  await btn('关闭').click()
  await change('ask',{text:track})
  await page.getByRole('link',{name:'委托与记忆'}).click()
  await btn('问管家').click()
  await btn('帮我接着昨天那件事。').click()
  await page.locator('.ask-conversation p').filter({hasText:/请先选一件/}).waitFor()
  await page.locator('.ask-conversation').getByRole('button',{name:'每天的限期委托呢？'}).click()
  await page.locator('.ask-conversation p').filter({hasText:/周五/}).waitFor()
})

interact('H4 · 林岚撤回共享后，其他页面打开中的问管家不再显示已撤回摘要',async({page,btn,change,actor,exchange})=>{
  await actor('lin')
  await page.goto('/#/memory')
  await btn('问管家').click()
  const text='帮我接着昨天那件事。'
  await btn(text).click()
  const answer=page.locator('.ask-conversation p')
  await answer.filter({hasText:/周二 09:00/}).waitFor()
  await change('share',{value:false})
  const denied=await exchange('progress',{desk:'personal',text})
  assert.deepEqual(denied.basis,[])
  await answer.filter({hasText:denied.answer}).waitFor({timeout:4000})
  assert.doesNotMatch(await page.locator('main').innerText(),/历史询价|周二 09:00/)
  const again=page.waitForResponse(r=>r.url().endsWith('/v1/progress'),{timeout:4000})
  await btn(text).click()
  assert.deepEqual(await (await again).json(),denied)
})

test('J4a / J4b · 隔离数据库，双连接、旧领取、事务回滚、断点恢复',async()=>{
  // Set the distinct path before importing the cluster module. Refuse to stop
  // a previously running cluster or to clean up anything outside this fixture.
  const root=resolve('.local')
  await mkdir(root,{recursive:true})
  const dir=await mkdtemp(join(root,'audit-runtime-'))
  const prior=process.env.NEXUS_DATA_DIR
  const review=process.env.NEXUS_LOCAL_REVIEW
  process.env.NEXUS_DATA_DIR=dir
  process.env.NEXUS_LOCAL_REVIEW='0'
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir)
  const {initSchema,scoped}=await import('../server/store.ts')
  const {fresh,insertTask,execute,load}=await import('../server/sales.ts')
  const {claim,runRound,commit,workOnce}=await import('../server/runner.ts')
  const session={tenant:'auditor-a',rev:1,actor:'director'}
  const tenant=session.tenant
  let db,peer
  const open=async()=>{
    const candidate=await openCluster()
    assert.equal(candidate.reused,false)
    db=candidate
    await initSchema(db.pool)
    peer=new pg.Pool({...db.config,max:3,application_name:'Nexus isolated audit peer'})
    const query='SELECT pg_backend_pid() AS pid'
    assert.notEqual((await db.pool.query(query)).rows[0].pid,(await peer.query(query)).rows[0].pid)
  }
  const close=async()=>{
    await peer?.end()
    peer=null
    await db?.stop()
    db=null
  }
  const scopedSales=fn=>scoped(db.pool,session,'sales',fn)
  const command=async cmd=>scopedSales(async c=>{
    const t=await load(c)
    await execute(c,session,{generation:t.generation,revision:t.revision,...cmd})
  })
  const active=async generation=>{
    const {rows}=await db.pool.query(
      'SELECT (SELECT COUNT(*)::int FROM drafts WHERE generation=$1 AND active) AS drafts,'+
      '(SELECT COUNT(*)::int FROM evidence WHERE generation=$1) AS evidence,'+
      "(SELECT COUNT(*)::int FROM activity WHERE generation=$1 AND kind='round') AS rounds",[generation])
    return rows[0]
  }
  const round=(pool,task)=>runRound(pool,task,new AbortController().signal)
  const stale=p=>assert.rejects(p,e=>e.statusCode===409)
  const freshDue=async()=>{
    await command({op:'reset',scenario:'normal'})
    assert.equal(await workOnce(peer,'first round'),true)
    await command({op:'due'})
  }
  try {
    await open()
    await db.pool.query('INSERT INTO sessions(id) VALUES ($1), ($2)',[tenant,'auditor-b'])
    await scopedSales(c=>insertTask(c,fresh(tenant)))
    await scoped(db.pool,{...session,tenant:'auditor-b'},'sales',async c=>{
      assert.equal((await c.query('SELECT * FROM tasks')).rowCount,0)
    })
    await scoped(db.pool,session,'memory',async c=>{
      assert.equal((await c.query('SELECT * FROM tasks')).rowCount,0)
    })
    const monday=await claim(db.pool)
    assert.equal(await claim(peer),null)
    const aborted=await runRound(peer,monday,AbortSignal.abort())
    assert.equal(aborted.result.status,'retry')
    assert.equal(aborted.draft,undefined)
    assert.deepEqual(aborted.trace,[])
    await commit(db.pool,monday,await round(db.pool,monday),'first round')
    await command({op:'due'})
    const first=await claim(db.pool)
    const draft=await round(db.pool,first)
    assert.ok(draft.draft)
    await command({op:'narrow'})
    const winner=await claim(peer)
    assert.ok(winner.revision>first.revision&&winner.lease_epoch>first.lease_epoch)
    await stale(commit(db.pool,first,draft,'old revision'))
    await stale(commit(db.pool,{...first,revision:winner.revision},draft,'old epoch'))
    await stale(round(db.pool,first))
    assert.deepEqual(await active(first.generation),{drafts:0,evidence:2,rounds:1})
    await commit(peer,winner,await round(peer,winner),'narrowed')
    await stale(commit(db.pool,first,draft,'late result'))
    assert.deepEqual(await active(first.generation),{drafts:1,evidence:3,rounds:2})

    await freshDue()
    const beforeWithdraw=await claim(db.pool)
    const oldResult=await round(db.pool,beforeWithdraw)
    await command({op:'revoke'})
    await stale(commit(peer,beforeWithdraw,oldResult,'withdrawn'))
    await stale(round(peer,beforeWithdraw))
    assert.equal(await claim(peer),null)
    assert.deepEqual(await active(beforeWithdraw.generation),{drafts:0,evidence:2,rounds:1})

    // Hold a write dependency after the initial lease guard. The conditional
    // write at transaction end must roll back evidence, draft and activity.
    await freshDue()
    const expires=await claim(db.pool,1000)
    const expiring=await round(db.pool,expires)
    const lock=await peer.connect()
    let rejected
    try {
      await lock.query('BEGIN')
      await lock.query('LOCK TABLE evidence IN EXCLUSIVE MODE')
      rejected=stale(commit(db.pool,expires,expiring,'expired during commit'))
      let blocked=false
      for(let i=0;i<25&&!blocked;i++){
        blocked=!!(await lock.query("SELECT 1 FROM pg_locks WHERE relation='evidence'::regclass AND NOT granted")).rowCount
        if(!blocked)await delay(15)
      }
      assert.ok(blocked,'未在模拟租期内观测到提交等待')
      await delay(1100)
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
    }
    await rejected
    assert.deepEqual(await active(expires.generation),{drafts:0,evidence:2,rounds:1})
    // Simulate a process that claimed a due review and disappeared. Restart
    // only our own fixture; no stop request is sent to the demo server.
    const abandoned=await claim(peer,500)
    const pending=await round(peer,abandoned)
    await close()
    await delay(550)
    await open()
    const restored=await scopedSales(c=>load(c))
    assert.equal(restored.generation,abandoned.generation)
    assert.deepEqual(restored.pending.sort(),['询价回调','到期复查'].sort())
    const work=await Promise.all([workOnce(db.pool,'A'),workOnce(peer,'B')])
    assert.equal(work.filter(Boolean).length,1)
    await stale(commit(peer,abandoned,pending,'worker reappeared'))
    assert.deepEqual(await active(abandoned.generation),{drafts:1,evidence:3,rounds:2})
    const last=await scopedSales(c=>load(c))
    assert.deepEqual([last.status,last.pending,last.due_at,last.body.runs],['review',[],null,2])
  } finally {
    await close()
    if(prior===undefined)delete process.env.NEXUS_DATA_DIR
    else process.env.NEXUS_DATA_DIR=prior
    if(review===undefined)delete process.env.NEXUS_LOCAL_REVIEW
    else process.env.NEXUS_LOCAL_REVIEW=review
    assert.equal(dirname(dir),root)
    assert.match(basename(dir),/^audit-runtime-[A-Za-z0-9]{6}$/)
    await rm(dir,{recursive:true,maxRetries:4,retryDelay:180})
  }
})
