// Run from project root. Independent browser acceptance for a response lost
// after a real live job was committed to a fresh local PostgreSQL cluster.
import {mkdtempDisposable,writeFile,access,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {channel} from 'node:diagnostics_channel'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'


await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-live-reconnect-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
Object.assign(process.env,{NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_DATA_DIR:dir.path})
await access(join(process.env.NEXUS_UI_DIR??'dist','index.html'))
await mkdir('.local/acceptance',{recursive:true})
const report='.local/acceptance/qa-codex-live-reconnect.md'
console.log('report',report)
let external=0,models=0,pageErrors=0
channel('child_process').subscribe(({process:p})=>{if(/llama-server|ollama|qwen/i.test(p?.spawnfile||''))models++})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const {engineStatus}=await import('../server/chat/engine.ts')
assert.equal(dir.path,localRoot)
const db=await openCluster()
assert(!db.reused)
const checks=[]
function check(ok,msg){
  const item=(ok?'通过':'需修复')+' · '+msg
  console.log(item)
  checks.push(item)
  if(!ok)process.exitCode=1
}
async function until(fn,ms=16000){
  const end=Date.now()+ms
  while(Date.now()<end){if(await fn())return true;await wait(90)}
  return false
}
let app,browser,step='启动'
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s)
const first={goal:'跟踪一线返修工时',notes:'班组,返修分钟\n早班,13\n晚班,9\n早班,24'}
const target={goal:'核查二线设备停机记录',notes:'日期,设备,停机分钟\n2026-03-20,二线,12\n2026-03-21,二线,23'}
const parallel={goal:'复核南库配件领用',notes:'班组,数量\n仓储,4\n打包,3'}
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const base=await app.listen({host:'127.0.0.1',port:0})
  assert(!base.endsWith(':4321'))
  browser=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  async function device(){
    const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1320,height:920},permissions:[],serviceWorkers:'block'})
    const d={ctx,lose:false,posts:[],lost:0,reads:0,sessions:0,receipts:[]}
    await ctx.route('**/*',async r=>{
      const request=r.request(),u=new URL(request.url())
      if(u.origin!==base||u.pathname==='/v1/chat/send'){external++;return r.abort()}
      if(u.pathname==='/v1/live'&&request.method()==='POST'&&request.postDataJSON().op==='create'){
        const data=request.postDataJSON(),lose=d.lose
        d.lose=false
        if(lose==='before'){
          d.posts.push({data,state:{},code:0})
          await ctx.setOffline(true)
          d.lost++
          return r.abort('connectionreset')
        }
        const result=await r.fetch({maxRedirects:0,maxRetries:0})
        const state=await result.json()
        d.posts.push({data,state,code:result.status()})
        if(lose&&result.ok()){
          await ctx.setOffline(true)
          d.lost++
          return r.abort('connectionreset')
        }
        return r.fulfill({response:result})
      }
      return r.continue()
    })
    const p=await ctx.newPage()
    p.setDefaultTimeout(12000)
    p.on('pageerror',()=>pageErrors++)
    p.on('response',async r=>{
      if(!r.ok()||r.request().method()!=='GET')return
      if(r.url()===base+'/v1/session')d.sessions++
      if(r.url()===base+'/v1/live'){
        d.reads++
        const key=r.request().headers()['x-live-create-key']
        if(key){
          const receipt=await r.json().catch(()=>({}))
          d.receipts.push({key,id:receipt.createdId,replayed:receipt.replayed})
        }
      }
    })
    const session=async()=>await (await ctx.request.get(base+'/v1/session')).json()
    const api=async(path,data)=>ctx.request.fetch(base+'/v1/'+path,{method:data?'POST':'GET',data,headers:{'x-session-revision':String((await session()).rev)}})
    const query=async(path,data)=>{const res=await api(path,data);assert(res.ok(),path+' '+res.status());return res.json()}
    const lookup=async key=>{
      const res=await ctx.request.get(base+'/v1/live',{headers:{'x-session-revision':String((await session()).rev),'x-live-create-key':key}})
      assert(res.ok())
      return res.json()
    }
    const b=name=>p.getByRole('button',{name,exact:true})
    const go=async page=>p.goto(base+'/#/'+page)
    const heading=goal=>p.getByRole('heading',{name:goal,exact:true})
    const fill=async({goal,notes})=>{
      await p.locator('#lv-goal').fill(goal)
      await p.locator('#lv-notes').fill(notes)
      await p.locator('#lv-minutes').fill('1440')
    }
    return Object.assign(d,{p,b,session,api,query,go,heading,fill,lookup})
  }
  const main=await device(),other=await device()
  step='新建隔离团队和第二设备'
  await main.query('team',{op:'create',name:'北辰维修合成组',actor:'lin',label:'车间平板'})
  const pair=await main.query('team',{op:'pair'})
  await other.query('team',{op:'join',code:pair.code,label:'车间电脑'})
  const jobs=async()=>(await other.query('live')).jobs
  await main.go('live')
  await main.p.locator('#lv-goal').waitFor()
  check((await jobs()).length===0&&(await other.session()).team.device!==(await main.session()).team.device,'同岗位两台设备首次进入，服务端职责为空。')
  async function loseAndRecover(input,{modal=false}={}){
    const {goal}=input,label=modal?'弹窗':'首次'
    step=label+'职责受理后丢成功响应'
    const initial=main.posts.length,lost=main.lost
    if(modal)await main.b('新建职责').click()
    await main.fill(input)
    main.lose=true
    await main.b('开始调查').click()
    assert(await until(()=>main.lost>lost,6500),label+'创建未返回成功 '+main.posts.at(-1)?.code)
    await main.p.locator('.session-reconnect').waitFor()
    const sent=main.posts[initial],accepted=sent.state.jobs.find(j=>j.goal===goal)
    assert(accepted)
    check(uuid(sent.data.key)&&sent.state.createdId===accepted.id,label+'创建带 UUID 操作号 '+uuid(sent.data.key)+'，受理后返回正确 createdId '+(sent.state.createdId===accepted.id)+'。')
    const rows=(await jobs()).filter(j=>j.goal===goal)
    check(rows.length===1&&rows[0].id===accepted.id,label+'设备尚未收到成功响应，另一设备已能读到一项对应职责。')
    if(modal){
      step='第二设备同时登记其他职责'
      await other.go('live')
      await other.b('新建职责').click()
      await other.fill(parallel)
      await other.b('开始调查').click()
      await other.heading(parallel.goal).waitFor()
      check((await jobs())[0].goal===parallel.goal,'同岗位另一设备同时新建不同职责，列表首项已变更。')
    }
    step=label+'恢复连接并检查任务定位'
    const sessions=main.sessions,reads=main.reads
    await main.ctx.setOffline(false)
    assert(await until(async()=>main.sessions>sessions&&!await main.p.locator('.session-reconnect').isVisible(),6000),'未自动重连')
    if(modal||uuid(sent.data.key))assert(await until(()=>main.reads>reads,12500),'未收到最新职责')
    if(uuid(sent.data.key)){
      const receipt=()=>main.receipts.find(x=>x.key===sent.data.key&&x.id===accepted.id&&x.replayed===true)
      const hit=await until(async()=>!!receipt()&&await main.heading(goal).isVisible()&&!(await main.b('开始调查').isVisible()),10500)
      check(hit,label+'重连后带原操作号只读确认，命中原职责，自动关闭表单并显示对应标题 '+hit+'。')
    }
    await wait(325)
    const submit=main.b('开始调查')
    if(await submit.isVisible()){
      check(await main.p.locator('#lv-goal').inputValue()===goal&&await main.p.locator('#lv-notes').inputValue()===input.notes,
        label+'重连后仍能核对原文和资料。')
      if(await submit.isEnabled())await submit.click()
    }
    await until(async()=>!await submit.isVisible()&&await main.heading(goal).isVisible(),4500)
    const attempts=main.posts.slice(initial).filter(x=>x.data.input.goal===goal)
    const stable=attempts.every(x=>x.data.key===sent.data.key)
    const replayOk=attempts.slice(1).every(x=>x.code===200&&x.state.replayed===true&&x.state.createdId===accepted.id)
    const found=(await jobs()).filter(j=>j.goal===goal)
    check(attempts.length===1&&!!sent.data.key&&stable&&replayOk,label+'请求 '+attempts.length+' 次，沿用原 UUID '+(!!sent.data.key&&stable)+'，后续返回 replayed 和原职责 ID '+(attempts.length>1?replayOk:'已识别原任务，无需投递')+'。')
    check(found.length===1&&found[0].id===accepted.id,label+'职责最终登记 '+found.length+' 条，要求只登记最初受理的 1 条。')
    const selector=main.p.locator('#lv-selected')
    const selected=await selector.isVisible()?await selector.getAttribute('data-value')===accepted.id:await main.heading(goal).isVisible()
    check(selected&&await main.heading(goal).isVisible(),label+'重连后选中最初受理的职责 '+selected+'。')
    if(await submit.isVisible()&&await main.b('取消').isVisible())await main.b('取消').click()
    return {sent,id:accepted.id}
  }
  const a=await loseAndRecover(first)
  const b=await loseAndRecover(target,{modal:true})
  step='切换所选职责并核查原任务'
  const selector=main.p.locator('#lv-selected')
  await nxSelectOption(selector,a.id)
  await main.heading(first.goal).waitFor()
  await nxSelectOption(selector,b.id)
  await main.heading(target.goal).waitFor()
  check(await selector.getAttribute('data-value')===b.id,'用户从第一项切回原弹窗职责，原任务 ID 和标题均一致。')
  step='服务端主动重放与冲突保护'
  if(uuid(b.sent.data.key)){
    const replay=await main.api('live',b.sent.data)
    const result=await replay.json()
    check(replay.ok()&&result.replayed===true&&result.createdId===b.id,'界面核对后，再投一次原请求仍回执原任务和 replayed。')
    const conflict=await main.api('live',{...b.sent.data,input:{...b.sent.data.input,goal:'更改本次输入'}})
    check(conflict.status()===409,'同一操作号更改目标，拒绝冲突返回 '+conflict.status()+'。')
    const stranger=await device()
    await stranger.query('team',{op:'create',name:'上游独立合成企业',actor:'lin',label:'独立检测台'})
    const limited=await stranger.lookup(b.sent.data.key)
    check(limited.jobs.length===0&&!limited.createdId&&!limited.replayed,'另一独立企业持相同操作号只读查验，未返回原企业职责或回执。')
  }
  const done=await until(async()=>(await jobs()).every(j=>j.runs.length>0),16000)
  const records=await jobs()
  check(done&&records.length===3&&records.every(j=>j.runs.length===1&&j.status==='active'),'两次丢响应和另一台设备的正常委托后，共 '+records.length+' 个职责、'+records.reduce((n,j)=>n+j.runs.length,0)+' 次实际调查，应各为 3。')
  if(uuid(b.sent.data.key)&&records.length===3){
    step='已撤权或删除的职责重投'
    await main.b('立即复查').waitFor()
    await main.b('撤销授权').click()
    await main.b('确认撤权').click()
    assert(await until(async()=>(await jobs()).find(j=>j.id===b.id)?.status==='revoked',5000))
    const replay=await main.api('live',b.sent.data)
    const stopped=(await jobs()).filter(j=>j.goal===target.goal)
    check(replay.status()===200&&stopped.length===1&&stopped[0].id===b.id&&stopped[0].status==='revoked'&&!stopped[0].nextAt,
      '撤权后原请求再投，返回 '+replay.status()+'，原职责保持撤权，无下一次调查。')
    await main.b('删除职责').click()
    await main.b('确认删除').click()
    assert(await until(async()=>!(await jobs()).some(j=>j.id===b.id),5000))
    const old=await main.api('live',b.sent.data),gone=await main.lookup(b.sent.data.key)
    check(old.status()===409&&!gone.createdId&&!gone.replayed&&gone.jobs.length===2&&!gone.jobs.some(j=>j.goal===target.goal),
      '删除后原请求再投，返回 '+old.status()+'，只读查验未显示已删回执，原职责未复活。')
    step='请求未到达时的恢复'
    async function unsent(concurrent){
      const d=await device()
      await d.query('team',{op:'create',name:'测试合成工作区',actor:'lin',label:'临时车间台'})
      await d.go('live')
      await d.fill(first)
      if(concurrent!=='poll'){
        d.lose='before'
        await d.b('开始调查').click()
        await d.p.locator('.session-reconnect').waitFor()
      }
      if(concurrent){
        const peer=await device(),grant=await d.query('team',{op:'pair'})
        await peer.query('team',{op:'join',code:grant.code,label:'合成同岗协作者'})
        await peer.go('live')
        await peer.fill(parallel)
        await peer.b('开始调查').click()
        await peer.heading(parallel.goal).waitFor()
      }
      const form=d.p.locator('#lv-goal'),note=d.p.locator('#lv-notes')
      const intact=async()=>await form.isVisible()&&await form.inputValue()===first.goal&&await note.inputValue()===first.notes
      if(concurrent==='poll'){
        const last=d.reads
        assert(await until(()=>d.reads>last))
        await wait(200)
        check(await intact()&&d.posts.length===0,'尚未点开始调查时同岗另一设备先新建，原目标和资料经后台刷新后仍可编辑。')
        return
      }
      const key=d.posts[0].data.key
      await d.ctx.setOffline(false)
      assert(await until(()=>d.receipts.some(r=>r.key===key&&!r.id),12000),'未以原操作号只读确认登记不存在')
      await d.p.locator('.session-reconnect').waitFor({state:'hidden'})
      await wait(200)
      const kept=await intact()
      const label=concurrent?'未抵达且其他设备同岗新增':'未抵达'
      check(kept&&d.posts.length===1,label+'时，查无回执不自动提交，保留原目标和资料供核对 '+kept+'。')
      if(kept){
        await d.b('开始调查').click()
        await d.heading(first.goal).waitFor()
        const rows=(await d.query('live')).jobs.filter(j=>j.goal===first.goal)
        check(rows.length===1&&d.posts.length===2&&d.posts[1].data.key===key&&d.posts[1].state.createdId===rows[0].id,label+'后手工重试使用同一操作号且只登记一次。')
      }
    }
    await unsent(false)
    await unsent(true)
    await unsent('poll')
  }
  check(external===0&&models===0&&['cold','missing'].includes(engineStatus().state)&&pageErrors===0,'拦截外部请求 '+external+' 次，模型启动 '+models+' 次，浏览器脚本异常 '+pageErrors+' 次。')
}catch(err){
  console.error('STEP',step,err.name,err.message.split('\n')[0].slice(0,150))
  check(false,'测试中止于「'+step+'」，异常类型 '+err.name+'。')
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
  await writeFile(report,[
    '# 主动调查 · 创建职责断线重试验收','',
    new Date().toISOString()+'，隔离 Chromium 及临时 PostgreSQL，仅用回环随机端口及合成资料。','',
    ...checks.map(c=>'- '+c),'',
    '车间平板首次新建职责，真实提交后丢弃成功响应，恢复网络后核对原始登记。第二次从已有职责的弹窗提交，另一设备同时提交不同职责，使列表首项变化。核对重连后的原表单、操作号、所选职责及服务端实际调查轮数。测试完毕清除临时库。','',
  ].join('\n'),{mode:0o600})
}
