// Independent browser acceptance. Only synthetic business records are used.
// Build the UI first. No model endpoint, real microphone, public
// network, third-party service or production database is required.
import assert from 'node:assert/strict'
import {mkdtempDisposable,writeFile,access,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {channel} from 'node:diagnostics_channel'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'

await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-codex-team-check-'))
for(const flag of ['NEXUS_LOCAL_REVIEW','NEXUS_LOCAL_EVAL','NEXUS_PUBLIC_ORIGIN','NEXUS_BRIDGE_CONFIG','NEXUS_FORM_CONFIG'])delete process.env[flag]
process.env.NEXUS_LIVE_MODEL='0'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
await mkdir('.local',{recursive:true})
process.env.NEXUS_DATA_DIR=dir.path
process.env.NEXUS_UI_DIR??='dist'
await access(join(process.env.NEXUS_UI_DIR,'index.html'))
const modelStarts=[]
channel('child_process').subscribe(({process:p})=>{
  if(/llama-server|ollama|qwen/i.test(p?.spawnfile||''))modelStarts.push('model')
})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const {engineStatus}=await import('../server/chat/engine.ts')
assert.equal(dir.path,localRoot)
const db=await openCluster()
assert.equal(db.reused,false)
let app,browser,currentStep=''
const lines=[],issues=[],external=[],uiErrors=[],micRequests=[]
const check=(text)=>{lines.push(text);console.log('PASS',text)}
async function until(test,name,ms=22000){
  const limit=Date.now()+ms
  while(Date.now()<limit){if(await test())return;await wait(200)}
  assert.fail('未等到 '+name)
}
function mark(s){console.log('STEP',s);currentStep=s}
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const site=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  async function device(width=1260){
    const ctx=await browser.newContext({viewport:{width,height:900},locale:'zh-CN',permissions:[],serviceWorkers:'block'})
    await ctx.exposeFunction('reportMediaAttempt',()=>micRequests.push('media'))
    await ctx.addInitScript(()=>{
      if (navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{
        await globalThis.reportMediaAttempt()
        throw new DOMException('Media disabled for this browser audit','NotAllowedError')
      }
    })
    await ctx.route('**/*',r=>{
      const u=new URL(r.request().url())
      if(u.origin!==site||/\/v1\/chat\/(?:send|start)|\/v1\/bridge\/events|\bN[RX]-[A-Z0-9]{5}/.test(u.href)){
        external.push('unexpected request')
        return r.abort()
      }
      return r.continue()
    })
    let page
    const session=async()=>await (await ctx.request.get(site+'/v1/session')).json()
    const go=async path=>{
      if(!page||page.isClosed()){
        page=await ctx.newPage()
        page.setDefaultTimeout(20000)
        page.on('pageerror',e=>uiErrors.push(e.name))
      }
      await page.goto(site+'/#/'+path)
    }
    async function request(path,data,expected=200,rev){
      const request=await ctx.request.fetch(site+'/v1/'+path,{method:data?'POST':'GET',data,
        headers:{'x-session-revision':String(rev??(await session()).rev)}})
      if(!(Array.isArray(expected)?expected:[expected]).includes(request.status()))throw Error(path+' '+data?.op+' returned '+request.status())
      return request.json()
    }
    const btn=name=>page.getByRole('button',{name,exact:true})
    const click=async name=>btn(name).click()
    const jobs=async()=> (await request('live')).jobs
    const tickets=async()=> (await request('live/handoffs')).tickets
    const apply=async data=>request('team',data)
    await session()
    return {ctx,go,session,request,apply,jobs,tickets,btn,click,get p(){return page}}
  }
  mark('分设两个企业、四个独立浏览器')
  const owner=await device(),sales=await device(),legal=await device(390),outsider=await device()
  await owner.apply({op:'create',name:'澄川装备有限公司',actor:'boss',label:'企业管理员'})
  await outsider.apply({op:'create',name:'星港供应链有限公司',actor:'legal',label:'独立法务台'})
  const invite=async(actor,user,label)=>{
    const grant=await owner.apply({op:'invite',actor})
    await user.apply({op:'join',code:grant.code,label})
    assert.equal((await user.session()).actor,actor)
  }
  await invite('lin',sales,'销售工作台')
  await invite('legal',legal,'法务移动端')
  assert.equal((await outsider.session()).actor,'legal')
  await legal.request('demo/actor',{actor:'lin'},404)
  await owner.go('team')
  await owner.p.locator('.tm-device').filter({hasText:'法务移动端'}).waitFor()
  check('甲企业管理员、销售、法务移动端及乙企业法务互相独立。团队设备尝试改为其他岗位返回 404。')
  mark('实时定稿字幕与条件承诺')
  await sales.go('meeting-desk')
  const room=sales.p.locator('.mr')
  await sales.p.getByText('高级设置',{exact:true}).click()
  await room.getByLabel(/为明确承诺建提醒/).check()
  await sales.p.getByText('其他参会方式',{exact:true}).click()
  await sales.p.getByRole('button',{name:/只用字幕/}).click()
  await sales.click('开始记录')
  const caption=async text=>{
    const input=sales.p.getByLabel('追加字幕',{exact:true})
    await input.fill(text)
    await sales.click('送入本场')
    await sales.p.waitForFunction(()=>document.querySelector('[aria-label="追加字幕"]')?.value==='')
  }
  await caption('林岚：我来核对合同 HT-47，明天下午三点前给周怡意见。\n王楠：如果收到补充说明，我明天下午四点核查报价。\n周怡：我明天上午九点发送邮件。')
  const live=async()=> (await sales.jobs())[0]
  const currentRoom=async()=> (await sales.request('meetings')).room
  await until(async()=> (await live())?.status==='active','会议产生真实职责')
  const original=await live()
  assert.equal((await sales.jobs()).length,1)
  assert.match(original.notes,/HT-47/)
  assert.doesNotMatch(original.notes,/王楠|补充说明|发送邮件/)
  assert.equal(original.query,'')
  assert.deepEqual(original.urls,[])
  assert.equal((await currentRoom()).created,1)
  await caption('陈青：合同改为后天下午四点。')
  assert.equal((await live()).reviewAt,original.reviewAt)
  await caption('林岚：更正一下，明天下午两点前给。')
  await until(async()=>{const j=await live();return j.status==='active'&&j.reviewAt!==original.reviewAt},'承诺人本人改期')
  const revised=await live()
  assert.equal(revised.id,original.id)
  assert.equal(new Date(revised.reviewAt).getTime(),new Date(original.reviewAt).getTime()-3600000)
  await sales.click('结束接收，保留提醒')
  await until(async()=>(await currentRoom()).state==='ended','会议结束')
  for(const d of [owner,legal,outsider]){
    assert.equal((await d.request('meetings')).room,undefined)
    assert.equal((await d.jobs()).length,0)
  }
  check('销售收到三段会议发言，只将明确的合同核对承诺转成一项本机职责。条件报价和发送邮件均未启动。旁人改期无效，本人更正后原职责提前一小时。其他三台设备均无会议与原职责。')
  mark('关闭销售页面，按真实时钟继续复查')
  const reviewAt=new Date(Date.now()+6000).toISOString()
  await sales.request('live',{op:'update',id:revised.id,rev:revised.rev,input:{goal:revised.goal,notes:revised.notes,
    everyMinutes:1440,query:'',urls:[],reviewAt}})
  await until(async()=> (await live()).status==='active','修改复查时间')
  const before=await live()
  assert(!before.reviewedAt)
  await sales.p.close()
  await wait(Math.max(0,Date.parse(reviewAt)-Date.now())+2600)
  const after=await live()
  assert.equal(after.reviewedAt,reviewAt)
  assert.equal(after.runs.length,before.runs.length+1)
  assert.ok(after.pendingDue)
  await sales.go('live?job='+after.id)
  await sales.p.getByText(/已到点提醒/).first().waitFor()
  check('结束字幕接收后，销售通过正式接口将同一职责的提醒临时调至六秒后。关闭销售页面，未改数据库和系统时钟。到期后多出一轮调查、持久提醒和页面到点标记。')
  mark('法务持有独立材料，销售只共享一个问题和获准摘录')
  const internal='法务私有意见 LC-829，客户延期仍需双方书面同意。'
  await legal.request('live',{op:'create',input:{goal:'核对履约例外条款',notes:internal,urls:[],query:'',everyMinutes:1440}})
  await until(async()=> (await legal.jobs())[0]?.status==='active','法务本机职责')
  const law=(await legal.jobs())[0]
  await sales.go('handoff?job='+after.id)
  await legal.go('handoff')
  await outsider.go('handoff')
  const question='允许分批交付的条款是否允许推迟约定日期？'
  await nxSelectOption(sales.p.getByLabel('接收岗位'),'legal')
  await sales.p.getByLabel('要请对方核实什么').fill(question)
  await sales.p.getByLabel('获准摘录').fill('合同 HT-47')
  await sales.click('预览对方可见内容')
  await sales.btn('确认发送').waitFor()
  assert.equal((await legal.tickets()).length,0)
  await sales.click('确认发送')
  await legal.btn('受理核查').waitFor()
  const first=(await legal.tickets())[0]
  assert.equal(first.question,question)
  assert.equal(first.excerpt,'合同 HT-47')
  assert(!JSON.stringify(first).includes(after.id))
  assert(!JSON.stringify(first).includes('周怡'))
  assert(!JSON.stringify(first).includes('会议核查'))
  assert(!JSON.stringify(await sales.request('live/handoffs')).includes('LC-829'))
  assert.equal((await owner.tickets()).length,0)
  assert.deepEqual(await outsider.tickets(),[])
  await outsider.go('handoff?ticket='+first.id)
  await outsider.p.getByText('暂无待查阅的工单',{exact:true}).waitFor()
  assert.equal(await outsider.p.locator('.ho-item').count(),0)
  await legal.go('handoff?ticket='+first.id)
  await legal.p.locator('.ho-item[aria-current="true"]').filter({hasText:question}).waitFor()
  await outsider.request('live/handoffs',{op:'accept',id:first.id,rev:first.rev},404)
  await outsider.request('live',{op:'run',id:after.id,rev:after.rev},404)
  await legal.request('live',{op:'run',id:after.id,rev:after.rev},404)
  await legal.click('受理核查')
  await legal.btn('生成私有调查草稿').waitFor()
  const accepted=(await legal.tickets())[0]
  const privateDraft=(await legal.request('live/handoffs',{op:'draft',id:accepted.id,rev:accepted.rev,personalJob:law.id})).draft
  assert.equal(privateDraft.goal,question)
  assert.equal(privateDraft.notes,internal)
  assert(!JSON.stringify(privateDraft).includes('HT-47'))
  assert(await legal.p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  check('发前预览仅销售可见。发送后，法务只收到核查问题、获准摘录“合同 HT-47”和协作元数据；原职责编号、会议原文及其他发言未共享。法务草稿可使用自己的材料，390 像素宽度无横向溢出。')
  check('同企业管理员收件箱为空。另一企业同名法务看不到请求，即使持有有效工单编号也不能受理。法务不能运行销售职责，两类请求都返回 404。')
  mark('发起人不在线时接受答复')
  await sales.p.close()
  const reply='现有条款仅允许分批，变更日期需另取书面同意。'
  await legal.p.getByLabel('可披露的核查意见').fill(reply)
  await legal.click('预览答复')
  assert.equal((await sales.tickets())[0].reply,'')
  await legal.click('确认答复')
  await until(async()=> (await sales.tickets())[0]?.reply===reply,'销售离开后收到答复')
  await until(async()=> (await sales.tickets())[0]?.review?.state==='done','销售离开后自动复核')
  const review=(await sales.tickets())[0].review
  assert.equal(review.mode,'local')
  assert.equal(review.check,'delivery')
  const rechecked=await live()
  assert.equal(rechecked.rev,after.rev+1)
  assert.equal(rechecked.nextAt,after.nextAt)
  assert.equal(rechecked.book.checks,after.book.checks+1)
  assert(!JSON.stringify(rechecked).includes(reply))
  assert(!Object.hasOwn((await legal.tickets())[0],'review'))
  await sales.go('handoff?ticket='+first.id)
  await sales.p.locator('.ho-item[aria-current="true"] .ho-review.done').waitFor()
  assert.equal(await sales.btn('我发起的').getAttribute('aria-pressed'),'true')
  await sales.p.locator('.ho-answer').filter({hasText:reply}).waitFor()
  assert(!JSON.stringify(await sales.request('live/handoffs')).includes('LC-829'))
  await sales.p.getByRole('link',{name:'回到原职责'}).click()
  await sales.p.waitForURL('**/#/live?job='+after.id)
  const assist=sales.p.locator('.nb-panel details').filter({hasText:'请其他岗位协助'})
  if(!await assist.evaluate(n=>n.open))await assist.locator(':scope > summary').click()
  const replies=assist.locator('details')
  if(!await replies.evaluate(n=>n.open))await replies.locator(':scope > summary').click()
  await sales.p.locator('.nb-panel').getByText(reply,{exact:true}).waitFor()
  await sales.p.locator('.nb-panel .ho-review.done').filter({hasText:'合同截止日'}).waitFor()
  assert(!(await sales.p.locator('body').innerText()).includes('LC-829'))
  assert.equal((await sales.request('live/handoffs/replies?job='+after.id)).tickets[0].reply,reply)
  assert.equal((await live()).status,'active')
  check('销售页面关闭时，法务答复触发一次本地复算，原定复查时间不变。销售从工单直达链接和原职责都能看到交期核实建议。法务看不到复核结果，其他企业无法用同一链接读到工单。答复未写进调查记录或自动结案。')
  mark('第二个问题已受理，法务预览后销售撤权')
  const job=await live()
  const second='改期书面申请需要双方确认吗？'
  const {preview}=await sales.request('live/handoffs',{op:'preview',revision:job.rev,job:job.id,recipient:'legal',
    hours:2,question:second,excerpt:'合同 HT-47'})
  const send={op:'send',id:preview.id,rev:preview.rev,confirmed:true}
  await sales.request('live/handoffs',send)
  await sales.request('live/handoffs',send,404)
  await legal.p.bringToFront()
  await legal.click('受理核查')
  await legal.p.getByLabel('可披露的核查意见').fill('需经双方签字确认。')
  await legal.click('预览答复')
  await legal.btn('确认答复').waitFor()
  const pending=(await legal.tickets()).find(t=>t.id===preview.id)
  assert.equal(pending.status,'accepted')
  assert.equal((await legal.request('live/handoffs/count')).count,1)
  await sales.go('live?job='+after.id)
  await sales.click('撤销授权')
  await sales.click('确认撤权')
  await until(async()=>(await live()).status==='revoked','撤权完成')
  assert.equal((await legal.tickets()).length,0)
  assert.equal((await sales.tickets()).length,0)
  assert.equal((await legal.request('live/handoffs/count')).count,0)
  await legal.request('live/handoffs',{op:'reply',id:accepted.id,rev:accepted.rev,confirmed:true,reply},404)
  await legal.request('live/handoffs',{op:'reply',id:pending.id,rev:pending.rev,confirmed:true,reply:'需经双方签字确认。'},404)
  await legal.request('live/handoffs',{op:'draft',id:pending.id,rev:pending.rev,personalJob:law.id},404)
  await sales.request('live/handoffs/replies?job='+job.id,undefined,404)
  const revoked=await live()
  await sales.request('live',{op:'run',id:job.id,rev:revoked.rev},409)
  await sales.request('live',{op:'resume',id:job.id,rev:revoked.rev},409)
  assert.deepEqual((await live()).runs,revoked.runs)
  check('第二项协作受理后，法务已经预览答复。销售此时撤权，待办数从 1 降至 0，未送出的答复和私有草稿请求均返回 404。原职责手动重跑、恢复均返回 409。')
  await legal.p.bringToFront()
  await until(async()=>!(await legal.p.locator('body').innerText()).includes('HT-47'),'法务页面清除摘录')
  assert.equal(await legal.btn('确认答复').count(),0)
  assert(!(await legal.p.locator('body').innerText()).includes(second))
  assert.equal((await legal.jobs())[0].notes,internal)
  assert((await live()).notes.includes('HT-47'))
  check('销售撤销原职责后，双方工单和法务待办计数立即清空。法务可见页面刷新后不含摘录，旧动作重放返回 404。本人历史和法务自己的资料仍在各自目录。')
  mark('管理员撤销法务设备')
  const auth=await legal.session()
  const target=owner.p.locator('.tm-device').filter({hasText:'法务移动端'})
  await target.getByRole('button',{name:'撤销设备'}).click()
  await target.getByRole('button',{name:'确认撤销'}).click()
  await until(async()=>!(await legal.session()).team,'法务设备登录失效')
  await legal.request('live',undefined,[401,403,409],auth.rev)
  await legal.btn('清除失效登录并返回本机演示').waitFor()
  assert(!JSON.stringify(await outsider.jobs()).includes('LC-829'))
  assert.equal((await sales.session()).actor,'lin')
  check('管理员再撤销法务设备后，旧权限无法读取职责，法务页面显示登录失效。销售与另一企业仍独立可用。')
  assert.deepEqual(external,[])
  assert.deepEqual(micRequests,[])
  assert.deepEqual(modelStarts,[])
  assert(['cold','missing'].includes(engineStatus().state))
  assert.deepEqual(uiErrors,[])
  check('全程仅使用独立临时数据库和本机 Chromium。浏览器未请求站外资源和麦克风，模型引擎保持未启动。')
}catch(e){
  console.error('FAIL',currentStep,e.message)
  issues.push(currentStep+' 未通过，需复核。')
  process.exitCode=1
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
  const report=['# Codex 联合验收','',new Date().toISOString()+' · 独立 PostgreSQL · Chromium · 两家企业 · 四台隔离设备','',
    '通过 '+lines.length+' 项，发现 '+issues.length+' 个待复核问题。使用合成业务输入，模拟真实员工操作，未接真实企业。','',
    ...lines.map((line,i)=>(i+1)+'. '+line),'',...issues,
    '','本次验证不涵盖真实会议平台、麦克风、企业 SSO、模型输出质量和外部业务办理。测试资料随临时数据库清除。','',
    '复测运行 npm run build 和 node test/codex-team-audit.mjs。',''].join('\n')
  await writeFile('.local/qa-codex-team.md',report)
}
