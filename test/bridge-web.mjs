// npm run build && node test/bridge-web.mjs
// The connector, event sender, database, credentials and browsers are disposable.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempDisposable,writeFile,access} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {openTicketService} from '../scripts/ticket-bridge.mjs'

for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
process.env.NEXUS_UI_DIR??='dist'
await access(join(process.env.NEXUS_UI_DIR,'index.html'))
await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-bridge-ui-'))
Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1',
  NEXUS_BRIDGE_TOKEN:randomBytes(32).toString('hex'),NEXUS_BRIDGE_CONFIG:join(dir.path,'bridge.json')})
let app,db,b,site,replacement
const fixture=await openTicketService({secret:process.env.NEXUS_BRIDGE_TOKEN})
const errors=[]
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const activate=async locator=>{
  await locator.waitFor()
  await locator.focus()
  await locator.press('Enter')
}
async function isolated(){
  const p=await b.newPage({locale:'zh-CN',viewport:{width:390,height:844},serviceWorkers:'block'})
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(15000)
  await p.route('**/*',r=>{
    if(new URL(r.request().url()).origin===site)return r.continue()
    errors.push('外部请求')
    return r.abort()
  })
  await p.request.get(site+'/v1/session')
  return p
}
async function layout(p,name){
  for(const width of [320,390,900,1440]){
    await p.setViewportSize({width,height:890})
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '.br-page section,.br-page article,.br-page button,.br-page fieldset,.br-page nav,.modal[open],.br-confirm'
    )].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName))
    assert.deepEqual(overflow,[],name+' 横向溢出 '+width)
  }
}
try{
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir.path)
  db=await openCluster()
  assert.equal(db.reused,false)
  await initSchema(db.pool)
  const start=async service=>{
    await writeFile(process.env.NEXUS_BRIDGE_CONFIG,JSON.stringify({name:'本机工单',actors:['director'],base:service.base,
      timeoutMs:500,tokenEnv:'NEXUS_BRIDGE_TOKEN',kinds:['ticket_note','crm_followup']}))
    app=await createApi(db.pool,0)
    site=await app.listen({host:'127.0.0.1',port:0})
  }
  await start(fixture)
  b=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  const other=await isolated()
  const headers={'x-session-revision':'1'}
  const role=await other.request.post(site+'/v1/demo/actor',{data:{actor:'legal'},headers})
  assert.equal(role.status(),200)
  await other.goto(site+'/#/bridge')
  await other.getByRole('heading',{name:'本岗位暂不能提交业务'}).waitFor()
  assert.equal(await other.locator('.br-page select,.br-page textarea').count(),0)
  assert.ok(!(await other.locator('body').innerText()).includes('本机工单'))
  await layout(other,'unavailable')
  await activate(button(other,'接收更新'))
  await other.getByRole('link',{name:'前往主动调查'}).waitFor()
  assert.equal(await other.locator('.br-page select,.br-page input').count(),0)
  await layout(other,'no-source')
  await other.close()

  const p=await isolated()
  const press=name=>activate(button(p,name))
  const req=p.request
  const state=async()=> (await req.get(site+'/v1/bridge',{headers})).json()
  await p.goto(site+'/#/bridge')
  await p.getByText('本机工单',{exact:true}).waitFor()
  assert.equal(await p.getByLabel('关联职责').count(),0)
  await layout(p,'configured')
  await activate(p.getByRole('link',{name:'前往主动调查'}))
  await p.locator('#lv-goal').fill('核实设备停机')
  await p.locator('#lv-notes').fill('本岗位内部材料不得外发')
  await press('开始调查')
  await p.getByRole('link',{name:'请其他岗位核查'}).waitFor()
  const {id}=(await state()).jobs[0]
  await p.goto(site+'/#/bridge?job='+id)
  await press('接收更新')
  await p.getByLabel('允许接收的业务编号').fill('T-138')
  await press('生成接收令牌')
  await p.getByRole('dialog').getByText(/T-138/).waitFor()
  await press('确认签发')
  const token=await p.getByLabel('本机回调令牌').inputValue()
  await press('我已保存，隐藏')
  assert.equal(await p.getByLabel('本机回调令牌').count(),0)
  const event=(target='T-138')=>fetch(site+'/v1/bridge/events',{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({target,event:'v1',version:1,state:'blocked'})})
  assert.equal((await event('OTHER')).status,403)
  assert.equal((await event()).status,200)
  assert.equal((await (await event()).json()).status,'duplicate')
  await p.getByText('通知已处理',{exact:true}).waitFor()
  assert.equal((await state()).inbox.length,1)
  assert.ok(!JSON.stringify(await state()).includes(token))
  const live=(await (await req.get(site+'/v1/live',{headers})).json()).jobs[0]
  assert.match(live.runs[0].findings.join(''),/T-138 处理受阻/)
  await layout(p,'events')
  await press('撤销令牌')
  await press('确认撤销')
  await button(p,'生成接收令牌').waitFor()
  assert.equal((await event()).status,401)
  console.log('PASS 岗位授权和空入口、真实调查、限定编号、事件去重、复查及撤销授权')

  await press('业务办理')
  await p.getByLabel('工单编号').fill('T-138')
  const message=p.getByLabel('允许披露的内容')
  await message.fill('仅供工单使用')
  await p.getByLabel('工单编号').fill('T-139')
  assert.ok(await button(p,'生成预览，不发送').isDisabled())
  await press('登记客户跟进')
  assert.equal(await p.getByLabel('客户编号').inputValue(),'')
  assert.equal(await message.inputValue(),'')
  await press('追加工单记录')
  await p.getByLabel('工单编号').fill('T-138')
  await message.fill('请核实停机时间，联系 admin@example.invalid')
  await press('生成预览，不发送')
  const selected=p.locator('.br-entry[aria-current="true"]')
  await selected.waitFor()
  assert.ok(await selected.evaluate(el=>document.activeElement===el))
  await layout(p,'preview')
  await press('核对并批准')
  const dialog=p.getByRole('dialog')
  await dialog.waitFor()
  const clean='请核实停机时间，联系 [邮箱已隐去]'
  const review=await dialog.innerText()
  for(const part of ['本机工单','追加工单记录','T-138',clean,'动作号'])assert.ok(review.includes(part))
  assert.doesNotMatch(review,/admin@example|本岗位内部材料/)
  assert.equal(fixture.calls.length,0)
  assert.ok(!(await p.locator('body').innerText()).includes('本岗位内部材料'))
  await layout(p,'approve')
  await p.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.equal(fixture.calls.length,0)
  await press('核对并批准')
  fixture.state.mode='timeout'
  await press('确认提交一次')
  await p.getByText('待核对',{exact:true}).waitFor()
  assert.equal(fixture.tickets.get('T-138')[0].message,clean)
  const first=(await state()).outbox[0]
  assert.deepEqual(Object.keys(fixture.actions.get(first.id).body).sort(),['digest','id','kind','message','target'])
  await layout(p,'unknown')
  fixture.state.mode='wrong'
  await press('按原号核对')
  await selected.getByText(/回执的动作、对象、正文摘要或凭证不匹配/).waitFor()
  assert.equal(await selected.locator('.br-success').count(),0)
  fixture.state.mode='normal'
  await press('按原号核对')
  await p.getByText('回执已核实',{exact:true}).waitFor()
  assert.equal(fixture.calls.filter(c=>c.method==='POST').length,1)
  assert.ok(fixture.calls.filter(c=>c.method==='GET').every(c=>c.path==='/actions/'+first.id))
  assert.match(await selected.locator('.br-success').innerText(),/R-[0-9a-f]+/)
  await layout(p,'receipt')
  await press('审计记录')
  await p.getByText('本人要求按原动作号核对',{exact:true}).first().waitFor()
  await layout(p,'audit')
  for(let i=0;i<2;i++){
    if(i)await press('审计记录')
    await activate(p.getByRole('link',{name:first.id}).first())
    await selected.locator('.br-success').waitFor()
  }
  console.log('PASS 本人确认、脱敏五字段、超时和错回执只按原动作号核对，真实工单只写入一次')

  await press('登记客户跟进')
  const prepare=async(target,text)=>{
    await p.getByLabel('客户编号').fill(target)
    await message.fill(text)
    await press('生成预览，不发送')
    await selected.getByText(text,{exact:true}).waitFor()
  }
  for(const [mode,label] of [['pending','对方处理中'],['reject','对方拒绝'],['normal','回执已核实']]){
    const target='C-'+mode
    fixture.state.mode=mode
    await prepare(target,'核实回访进度 '+mode)
    await press('核对并批准')
    await press('确认提交一次')
    await selected.getByText(label,{exact:true}).waitFor()
    assert.equal(await selected.locator('.br-success').count(),mode==='normal'?1:0)
    assert.equal(fixture.customers.has(target),mode==='normal')
    if(mode==='pending'){
      // Simulate a historical record restored without its polling grant.
      const entry=(await state()).outbox.find(a=>a.target===target)
      await db.pool.query('UPDATE bridge_out SET next_at=NULL,check_rev=NULL,check_device=NULL,rev=rev+1 WHERE id=$1',[entry.id])
      await selected.getByText(/后台核对已停止/).waitFor()
      await layout(p,'manual')
      const methods=()=>fixture.calls.filter(c=>c.path==='/actions/'+entry.id).map(c=>c.method)
      const poll=async(name,granted)=>{
        const result=p.waitForResponse(r=>r.url()===site+'/v1/bridge'&&r.request().method()==='POST')
        await activate(button(selected,name))
        const response=await result
        assert.equal(response.status(),200)
        assert.equal((await response.json()).outbox.find(a=>a.id===entry.id).autoCheck,granted)
      }
      assert.deepEqual(methods(),[])
      await poll('按原号核对',false)
      assert.deepEqual(methods(),['GET'])
      await poll('授权并恢复后台核对',true)
      await button(selected,'授权并恢复后台核对').waitFor({state:'hidden'})
      assert.deepEqual(methods(),['GET','GET'])
      assert.equal(fixture.calls.filter(c=>c.method==='POST'&&c.path.includes(target)).length,1)
      console.log('PASS 手动核对仅查一次，另行授权才恢复后台核对')
    }
  }
  await layout(p,'mixed')
  await prepare('C-STALE','审批过程中原调查变更。')
  await press('核对并批准')
  await dialog.waitFor()
  const current=(await state()).jobs[0]
  const beforeUpdate=fixture.calls.length
  const changed=await req.post(site+'/v1/live',{headers,data:{op:'remember',id:current.id,rev:current.rev,note:'内部更新。'}})
  assert.equal(changed.status(),200)
  await dialog.waitFor({state:'hidden'})
  assert.equal(await button(p,'核对并批准').count(),0)
  assert.equal(fixture.calls.length,beforeUpdate)
  await press('作废')
  await selected.getByText('已作废',{exact:true}).waitFor()
  await prepare('C-SWITCH','只许提交给原来的服务。')
  const before=fixture.calls.length
  await p.goto('about:blank')
  await app.close()
  replacement=await openTicketService({secret:process.env.NEXUS_BRIDGE_TOKEN})
  await start(replacement)
  await p.goto(site+'/#/bridge')
  await p.locator('.br-entry').first().getByText(/原服务当前不可用/).waitFor()
  assert.equal(await button(p,'核对并批准').count(),0)
  assert.equal(await button(p,'按原号核对').count(),0)
  assert.equal(replacement.calls.length,0)
  assert.equal(fixture.calls.length,before)
  assert.deepEqual(errors,[])
  console.log('PASS 受理、拒绝和成功回执分别展示。同名服务切换后无法提交旧预览。键盘和 320/390/900/1440 布局通过')
}finally{
  await b?.close()
  await app?.close()
  await replacement?.close()
  await fixture.close()
  await db?.stop()
}
