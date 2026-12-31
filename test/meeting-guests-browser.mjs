// npm run build
// node test/meeting-guests-browser.mjs  (one real minute to exercise expiry)
import assert from 'node:assert/strict'
import {mkdtempDisposable,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'


await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-meeting-guests-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
process.env.NEXUS_UI_DIR??='dist'
Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
assert.equal(localRoot,dir.path)
const db=await openCluster()
assert.equal(db.reused,false)
let app,browser,base
const lines=[],errors=[],external=[]
const say=(name,detail)=>{lines.push('- **'+name+'**　'+detail);console.log('PASS',name)}
const roleClient=async(width=1350)=>{
  const ctx=await browser.newContext({locale:'zh-CN',timezoneId:'Asia/Shanghai',permissions:[],serviceWorkers:'block',viewport:{width,height:940}})
  await ctx.route('**/*',r=>{
    const origin=new URL(r.request().url()).origin
    if(origin===base)return r.continue()
    external.push(origin)
    return r.abort()
  })
  await ctx.addInitScript(()=>{
    window.micStarts=0
    class Fake{start(){window.micStarts++}abort(){}}
    for(const name of ['SpeechRecognition','webkitSpeechRecognition'])Object.defineProperty(window,name,{value:Fake,configurable:true})
  })
  const page=await ctx.newPage()
  page.setDefaultTimeout(12500)
  page.on('pageerror',e=>errors.push(e.message))
  const btn=name=>page.getByRole('button',{name,exact:true})
  const fit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  let rev=1
  const api=async(path,data,status=200)=>{
    const r=await ctx.request.fetch(base+'/v1/'+path,{method:data?'POST':'GET',data,headers:{'x-session-revision':String(rev)},maxRedirects:0})
    assert.equal(r.status(),status,path+' '+(data?.op??'读取'))
    const result=await r.json()
    if(path==='session')rev=result.rev
    return result
  }
  const guests=(data,status)=>api('meetings/guests',data,status)
  const action=async name=>{
    const pending=page.waitForResponse(r=>r.url()===base+'/v1/meetings/guests'&&r.request().method()==='POST')
    await btn(name).click()
    const r=await pending
    assert.equal(r.status(),200,name)
    return r.json()
  }
  const active=async predicate=>{
    for(let i=0;i<120;i++){
      const jobs=(await api('live')).jobs
      assert.ok(!jobs.some(j=>j.status==='failed'))
      const record=jobs.find(j=>j.status==='active'&&predicate(j))
      if(record)return record
      await wait(120)
    }
    assert.fail('等待本岗职责运行超时')
  }
  const add=async(goal,notes)=>{
    await api('live',{op:'create',input:{goal,notes,everyMinutes:1440,query:'',urls:[]}})
    return active(j=>j.goal===goal)
  }
  await page.goto(base+'/#/team')
  await btn('创建并进入').waitFor()
  return {ctx,page,btn,api,guests,action,active,add,fit}
}
const hide=(value,...strings)=>strings.forEach(s=>assert.ok(!JSON.stringify(value).includes(s),'出现超出授权的字段'))
const extract=(op,card)=>({op,id:card.id,rev:card.rev,confirmed:true})
const shared='林岚：我明天下午三点前核对合同。'
const restricted='林岚：本季度毛利底线为七成。'
const later='林岚：后续折让方案请暂缓。'
const notes='条款号,未核实项\n附件甲,1\n附件乙,3'
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  base=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const main=await roleClient(),guest=await roleClient(360),outside=await roleClient()
  await outside.api('meetings',{op:'invite',grant:{consent:true,auto:false,share:true}},403)
  await outside.api('team',{op:'create',name:'独立组织乙',actor:'legal',label:'乙法务'})
  await outside.api('session')
  await main.page.getByLabel('工作区名称').fill('全新协作验收团队')
  await nxSelectOption(main.page.getByLabel('我的固定岗位'),'lin')
  await main.page.getByLabel('本设备名称').fill('销售部电脑')
  await main.btn('创建并进入').click()
  await main.btn('生成邀请码').waitFor()
  assert.equal((await main.api('session')).actor,'lin')
  await nxSelectOption(main.page.getByLabel('分配岗位'),'legal')
  await main.btn('生成邀请码').click()
  const code=await main.page.getByLabel('一次性凭证').textContent()
  await main.btn('隐藏凭证').click()
  await guest.btn('使用凭证加入').click()
  await guest.page.getByLabel('邀请码、配对码或管理员恢复码').fill(code)
  await guest.page.getByLabel('本设备名称').fill('法务移动端')
  await guest.btn('验证并加入').click()
  await guest.page.locator('.tm-device').filter({hasText:'法务移动端'}).waitFor()
  assert.equal((await guest.api('session')).actor,'legal')
  const privateJob=await guest.add('核查部门条款附件',notes)
  const seller=await main.add('销售核对返点台账','渠道,返点\n甲,8')
  await main.page.goto(base+'/#/meeting-desk')
  await guest.page.goto(base+'/#/meeting-desk')
  await main.page.getByText('高级设置',{exact:true}).click()
  const enable=main.page.getByLabel(/邀请其他岗位查看选中的原话/)
  assert.equal(await enable.isChecked(),false)
  await enable.check()
  await main.page.getByText('其他参会方式',{exact:true}).click()
  await main.page.getByRole('button',{name:/只用字幕/}).click()
  await main.btn('开始记录').click()
  await main.page.getByLabel('追加字幕').fill(shared+'\n'+restricted)
  await main.btn('送入本场').click()
  const linesSelector=main.page.locator('.mg-lines')
  await linesSelector.getByText(restricted,{exact:true}).waitFor()
  await main.fit()
  say('两个岗位和两个组织','通过界面创建销售管理设备，用一次性邀请码让法务在 360px 浏览器登录。另一组织也建立法务岗位。演示岗位无法开启跨岗分享。')
  async function present(){
    await nxSelectOption(main.page.getByLabel('邀请哪个岗位'),'legal')
    await linesSelector.getByLabel(shared,{exact:true}).check()
    await main.btn('预览邀请').click()
    const panel=main.page.locator('[aria-label="岗位参会"]')
    assert.ok(await main.btn('确认发出邀请').isDisabled())
    hide(await panel.innerText(),restricted)
    await main.page.getByLabel('我有权向该岗位披露以上选段').check()
    return (await main.action('确认发出邀请')).outgoing[0]
  }
  const first=await present()
  assert.equal(first.state,'offered')
  const today=()=>guest.api('today')
  assert.ok((await today()).focus.some(i=>i.area==='meeting'&&i.href==='#/meeting-desk'))
  await guest.page.goto(base+'/#/today')
  const invitation=guest.page.locator('a.td-row[href="#/meeting-desk"]').filter({hasText:'1 份会议邀请待答复'})
  await invitation.waitFor()
  await guest.fit()
  hide(await guest.page.locator('body').textContent(),shared,restricted,seller.goal)
  await invitation.click()
  await guest.btn('拒绝邀请').waitFor()
  hide(await guest.page.locator('body').textContent(),shared,restricted,seller.goal)
  say('管家首页','真实打开法务首页，360px 浏览器显示 1 份会议邀请待答复。首页及点击后的参会页面均无原始发言和销售材料。')
  const pending=await guest.guests()
  assert.equal(pending.incoming.length,1)
  assert.equal(pending.incoming[0].count,1)
  hide(pending,shared,restricted,seller.goal,'stage',code)
  hide(await today(),shared,restricted,seller.goal)
  assert.deepEqual((await outside.guests()).incoming,[])
  await outside.guests(extract('accept',first),404)
  await main.guests(extract('accept',first),404)
  await guest.guests({...extract('accept',first),confirmed:false},422)
  await guest.action('拒绝邀请')
  assert.deepEqual((await guest.guests()).incoming,[])
  assert.equal((await main.guests()).outgoing[0].state,'declined')
  await guest.guests(extract('accept',first),409)
  assert.equal((await guest.api('live')).jobs.length,1)
  say('同意前不读原话','预览未勾选时不能发送。受邀者和首页只收到邀请提示，不含原话。跨组织同岗位、邀请人或未确认者都不能代为接受。拒绝后不能重放。')

  const second=await present()
  await guest.action('同意并查看选段')
  const member=(await guest.guests()).incoming[0]
  assert.deepEqual(member.excerpts,[shared])
  assert.equal(member.id,second.id)
  assert.ok(!(await today()).focus.some(i=>i.area==='meeting'))
  assert.equal((await guest.api('meetings')).room,undefined)
  const got=guest.page.locator('.mg-quote').filter({hasText:shared})
  await got.waitFor()
  const room=(await main.api('meetings')).room
  await main.api('meetings',{op:'caption',id:room.id,rev:room.rev,eventId:crypto.randomUUID(),text:later})
  hide(await guest.guests(),restricted,later,seller.id,code,room.id)
  await guest.fit()
  const check=extract('check',member)
  await guest.guests({...check,job:seller.id,jobRev:seller.rev},409)
  await guest.guests({...check,job:privateJob.id,jobRev:privateJob.rev+1},409)
  await guest.btn('使用本岗位资料复查').click()
  await nxSelectOption(guest.page.getByLabel('本人本机职责'),privateJob.id)
  await guest.action('确认复查一次')
  const next=await guest.active(j=>j.id===privateJob.id&&j.runs.length===2)
  assert.equal(next.notes,notes)
  hide(next,restricted,shared,later)
  await guest.guests({...check,job:next.id,jobRev:next.rev},409)
  const hostView=await main.guests()
  hide(hostView,privateJob.id,privateJob.goal,notes,code)
  assert.deepEqual(hostView.outgoing[0].excerpts,[shared])
  assert.ok((await main.api('live')).jobs.every(j=>j.id===seller.id&&j.runs.length===1))
  say('选段与岗位独立','法务只收到勾选的合同原话。毛利底线和后来追加的折让发言均未披露。拒绝跨岗职责和错误版本，点击复查后法务私有资料从一轮变为两轮，销售无法看到法务职责编号、材料或结果。重复复查被拒绝。')

  await guest.page.getByText('另立本岗职责',{exact:true}).click()
  const goal='复核本部门用印时间'
  await guest.page.getByLabel('我的跟进目标').fill(goal)
  await guest.btn('起草独立职责').click()
  await guest.btn('开始调查').waitFor()
  assert.equal(await guest.page.inputValue('#lv-goal'),goal)
  for(const field of ['#lv-notes','#lv-query','#lv-urls'])assert.equal(await guest.page.inputValue(field),'')
  await guest.page.locator('#lv-notes').fill('已登记材料一份，待核实纸质原件。')
  await guest.btn('开始调查').click()
  const independent=await guest.active(j=>j.goal===goal)
  hide(independent,shared,later,restricted)
  await guest.page.goto(base+'/#/meeting-desk')
  await got.waitFor()
  await main.btn('撤回参会权限').click()
  await main.action('确认撤回参会权限')
  await got.waitFor({state:'detached'})
  assert.deepEqual((await guest.guests()).incoming,[])
  await guest.guests({...check,job:next.id,jobRev:next.rev},409)
  assert.equal((await guest.active(j=>j.id===independent.id)).rev,independent.rev)
  assert.equal((await guest.active(j=>j.id===next.id)).rev,next.rev)
  say('撤回后保持独立承诺','受邀者自己填写目标和材料，真实新建本岗职责。销售撤回后，法务已打开页面中的引用消失，旧权限申请被拒绝。法务另立的职责和已复核的原职责仍处于活动状态。')

  const stage=(await main.guests()).stage
  const offer={op:'offer',request:crypto.randomUUID(),id:stage.id,rev:stage.rev,role:'legal',minutes:1,confirmed:true,lines:[stage.lines.find(t=>t.text===shared).id]}
  await main.guests({...offer,lines:[crypto.randomUUID()]},409)
  await main.guests({...offer,lines:[offer.lines[0],offer.lines[0]]},422)
  await main.guests({...offer,role:'lin'},422)
  await main.guests({...offer,rev:stage.rev-1},409)
  await main.guests({...offer,excerpts:['自填原文']},422)
  const third=(await main.guests(offer)).outgoing[0]
  await main.guests(offer,409)
  const joined=(await guest.guests(extract('accept',third))).incoming[0]
  await got.waitFor()
  const expires=Date.parse(joined.expires)
  assert.ok(expires>Date.now()&&expires-Date.now()<=60000)
  say('许可边界','重复、过期版本、自填原文、跨会议片段、无效接收岗位被拦截。正在等待真实的一分钟授权到期。')
  await wait(Math.max(0,expires-Date.now()+200))
  assert.deepEqual((await guest.guests()).incoming,[])
  assert.equal((await main.guests()).outgoing[0].state,'expired')
  await got.waitFor({state:'detached'})
  await guest.guests(extract('leave',joined),409)
  await main.guests(offer,409)
  const fourth=(await main.guests({...offer,request:crypto.randomUUID()})).outgoing[0]
  await guest.guests(extract('accept',fourth))
  await main.guests(extract('revoke',fourth))
  assert.equal((await main.guests()).outgoing[0].state,'revoked')
  assert.deepEqual((await guest.guests()).incoming,[])
  const last=(await main.guests({...offer,request:crypto.randomUUID()})).outgoing[0]
  await guest.guests(extract('accept',last))
  await main.api('meetings',{op:'end',id:stage.id,rev:stage.rev})
  assert.deepEqual((await guest.guests()).incoming,[])
  await guest.guests(extract('accept',last),404)
  assert.equal((await guest.active(j=>j.id===independent.id)).status,'active')
  assert.equal(await main.page.evaluate(()=>window.micStarts),0)
  assert.equal(await guest.page.evaluate(()=>window.micStarts),0)
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  say('到期与结束','未调快时钟。1 分钟后临时选段从双方授权记录和受邀者页面移除。主持人结束会议后，另一份已接受的授权同步失效，原有独立职责仍可使用。未开麦，未访问外部服务。')
  await mkdir('.local',{recursive:true})
  const report=['# 会议多岗位实机验收','',new Date().toISOString()+' · 临时 PostgreSQL · 三个隔离浏览器会话 · 停用模型','',...lines,
    '','仅覆盖同一服务内的两个团队及合成定稿字幕。未接入第三方会议或使用麦克风。','',
    '复现命令为 `npm run build` 与 `node test/meeting-guests-browser.mjs`。',''].join('\n')
  await writeFile('.local/qa-codex-meeting-guests.md',report,{mode:0o600})
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
}
