// Independent product acceptance. Only browser UI writes business data.
// A fresh user profile survives a real PostgreSQL and server restart.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {access,mkdir,writeFile,mkdtempDisposable} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'

const ui=process.env.NEXUS_UI_DIR??'dist'
await access(join(ui,'index.html'))
await mkdir('.local',{recursive:true})
await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-interval-'))
const sock=createServer()
sock.listen(0,'127.0.0.1')
await once(sock,'listening')
const port=sock.address().port
assert.notEqual(port,4321)
await new Promise(done=>sock.close(done))
const base='http://127.0.0.1:'+port
const env={...process.env,NEXUS_DATA_DIR:dir.path,NEXUS_UI_DIR:ui,NEXUS_PORT:String(port),NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'}
for(const k of ['NEXUS_BRIDGE_CONFIG','NEXUS_FORM_CONFIG','NEXUS_INTEGRATIONS','NEXUS_PUBLIC_ORIGIN','NEXUS_LOCAL_REVIEW','NEXUS_PUBLIC_PROXY'])delete env[k]
const lines=[],findings=[],net=[],errors=[]
let app,closed,browser,ctx,p,stage=''
const note=s=>{lines.push(s);console.log('PASS',s)}
const mark=s=>{stage=s;console.log('STEP',s)}
const until=async(test,ms=21000)=>{
  const end=Date.now()+ms
  while(Date.now()<end){if(await test())return;await delay(180)}
  throw Error('等待超时 '+stage)
}
async function start(){
  let output=''
  app=spawn(process.execPath,['scripts/service.mjs','run'],{env,stdio:['ignore','pipe','pipe']})
  closed=once(app,'close')
  app.stdout.on('data',b=>output+=b)
  app.stderr.on('data',b=>output+=b)
  await until(()=>{
    if(app.exitCode!==null)throw Error(output.slice(-100))
    return output.includes('READY ')
  },60000)
  return (await (await fetch(base+'/v1/health',{redirect:'error'})).json()).instance
}
async function stop(){
  if(app&&app.exitCode===null&&!app.signalCode){
    app.kill('SIGTERM')
    assert.equal((await closed)[0],0)
  }
}
const open=async path=>{
  if(!p||p.isClosed())p=await ctx.newPage()
  await p.goto(base+'/#/'+path)
}
const b=name=>p.getByRole('button',{name,exact:true})
const click=name=>b(name).click()
const state=async()=>{
  const req=await ctx.request.get(base+'/v1/studio',{headers:{'x-session-revision':'1'}})
  assert.equal(req.status(),200)
  return req.json()
}
const watch=async()=>(await state()).watches[0]
const name='装配工时.csv'
const title='按班组统计电机返修'
const data=(n,m='替换套管')=>'班组,返修分钟,故障备注\n早班,13,'+m+'\n晚班,9,线圈更换\n早班,'+n+',传感器异常'
const source=data(24)
const result=n=>[{'组':'早班','合计':13+n,'记录数':2},{'组':'晚班','合计':9,'记录数':1}]
async function editFile(text,create=false){

    await open('studio')
    const modal=p.getByRole('dialog')
    if(create){
      await p.getByLabel('本次资料').fill(text)
      await click('把本次资料存为工作文件')
      await modal.getByLabel(/文件名（含扩展名）/).fill(name)
      assert.equal(await modal.getByLabel('工作文件内容').inputValue(),text)
    }else{
      await click('工作区文件')
      await nxSelectOption(p.getByLabel('文件版本'),{index:1})
      await click('查看与更新')
      const field=modal.getByLabel('工作文件内容')
      await until(async()=>!(await field.isDisabled())&&(await field.inputValue()).includes('返修分钟'))
      await field.fill(text)
      assert(await b('保存新版本').isDisabled())
      await modal.getByLabel(/确认将当前文件更新/).check()
    }
    const saved=p.waitForResponse(r=>r.url()===base+'/v1/studio/files'&&r.request().postDataJSON().op===(create?'new':'edit'))
    await click(create?'保存并选择':'保存新版本')
    assert.equal((await saved).status(),200)
    await modal.waitFor({state:'hidden'})
    assert.equal(await p.getByLabel('文件版本').getAttribute('data-value'),(await state()).files[0].version)
    await p.close()
    return
  }
try{
  mark('全新工作区创建文件')
  const first=await start()
  browser=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  ctx=await browser.newContext({viewport:{width:1340,height:940},locale:'zh-CN',serviceWorkers:'block'})
  ctx.setDefaultTimeout(16000)
  ctx.on('page',page=>page.on('pageerror',e=>errors.push(e.name)))
  await ctx.route('**/*',route=>{
    const u=new URL(route.request().url())
    if(u.origin!==base||u.pathname==='/v1/chat/send'){net.push('unexpected');return route.abort()}
    return route.continue()
  })
  await open('today')
  await p.locator('.td-board').waitFor()
  const empty=await state()
  assert.equal(empty.files.length+empty.skills.length+empty.runs.length+empty.watches.length,0)
  await editFile(source,true)
  assert.equal((await state()).files[0].name,name)
  note('新浏览器、新数据库，工具、委托、复算和文件均为零。通过' + '执行中心' + '的文件编辑器创建装配工时表并关闭页面。')
  mark('执行中心自动生成工具并验算')
  await open('studio')
  await nxSelectOption(p.getByLabel('执行方式'),'author')
  await p.getByLabel('委托目标').fill('按班组汇总返修分钟')
  await click('工作区文件')
  await nxSelectOption(p.getByLabel('文件版本'),{index:1})
  await nxSelectOption(p.getByLabel('使用的引擎'),'rules')
  await p.getByText('核对样例',{exact:false}).first().click()
  await click('添加核对样例')
  await p.locator('.st-case textarea').nth(0).fill('班组,返修分钟,故障备注\n甲,1,甲\n甲,4,乙')
  await p.locator('.st-case textarea').nth(1).fill(JSON.stringify([{'组':'甲','合计':5,'记录数':2}]))
  await click('交给管家')
  await b('保存为工具').waitFor()
  const run=(await state()).runs[0]
  assert.deepEqual(JSON.parse(run.computed),result(24))
  assert.equal(run.checks,1)
  assert.equal(run.model,'rules')
  assert(!run.modelCalls)
  await click('保存为工具')
  await p.getByLabel('工具名').fill(title)
  assert(await b('确认保存').isDisabled())
  await p.getByLabel(/我已检查程序/).check()
  await click('确认保存')
  await b('持续复算').waitFor()
  note('使用规则引擎生成分组求和工具，通过独立样例 1 + 4 = 5。真实表早班 13 + 24 = 37 分钟，晚班 9 分钟。检查程序前“确认保存”禁用。')
  mark('本人授权持续复算')
  await click('持续复算')
  const modal=p.getByRole('dialog')
  await nxSelectOption(modal.getByLabel('工作区文件'),{label:name})
  await nxSelectOption(modal.getByLabel('定期复算'),'15')
  assert(await b('开始持续复算').isDisabled())
  await p.getByLabel(/允许此版本的程序/).check()
  await click('开始持续复算')
  await until(async()=>(await watch())?.checked===1)
  const before=await watch()
  assert.equal(before.interval,15)
  assert.equal(before.history[0].trigger,'initial')
  assert.equal(before.unread,false)
  assert.equal(before.due,undefined)
  assert.deepEqual(JSON.parse(before.output),result(24))
  const due=Date.parse(before.next)
  const baseAt=Date.parse(before.history[0].at)
  assert(Math.abs(due-baseAt-900000)<2000)
  await p.close()
  assert.equal(ctx.pages().length,0)
  const closedAt=Date.now()
  note('设定 15 分钟复算，未约定额外到期时间。首次基准 '+before.history[0].at+'，系统计划 '+before.next+'。所有浏览器页已关闭。')
  await report('等待首次真实周期')
  mark('全程保持零页面，等待原定复算时间 '+before.next)
  await delay(Math.max(0,due-Date.now()+7100))
  assert.equal(ctx.pages().length,0)
  const observed=await watch()
  const item=observed.history[0]
  const jitter=Date.parse(item.at)-due
  assert.equal(item.trigger,'interval')
  assert.equal(item.changed,false)
  assert.equal(item.version,before.history[0].version)
  assert.equal(item.digest,before.history[0].digest)
  assert.equal(observed.checked,2)
  assert.equal(observed.quiet,1)
  assert.equal(observed.unread,false)
  assert.equal(observed.changed,0)
  assert.equal(observed.output,before.output)
  assert(jitter>=0&&jitter<7100)
  note('关闭页面 '+Math.round((Date.now()-closedAt)/1000)+' 秒后检查，实际复算 '+item.at+'，比计划晚 '+jitter+' 毫秒。文件版本、结果摘要与数值均相同。累计核对 2 次，静默 1 次，变更 0 次，没有未读。')
  await report('检查跨会话权限和重启')
  mark('其他会话不可查看、停止这项复算')
  const other=await browser.newContext()
  const own=await (await other.request.get(base+'/v1/session')).json()
  const headers={'x-session-revision':String(own.rev)}
  const seen=await (await other.request.get(base+'/v1/studio',{headers})).json()
  assert.deepEqual(seen.watches,[])
  assert.deepEqual(seen.files,[])
  assert.deepEqual(seen.skills,[])
  const wrong=await other.request.post(base+'/v1/studio/watch',{headers,data:{op:'stopWatch',id:observed.id,rev:observed.rev}})
  assert.equal(wrong.status(),404)
  await other.close()
  assert.equal((await watch()).rev,observed.rev)
  note('同名岗位的独立本机会话看不到工具、工作文件和复算记录。持有任务编号及修订也无法停止，返回 404，原任务修订不变。')
  mark('真实服务与数据库重启后，从浏览器打开')
  await stop()
  const second=await start()
  assert.notEqual(first,second)
  const recovered=await watch()
  assert.deepEqual(recovered.history,observed.history)
  assert.equal(recovered.checked,2)
  assert.equal(recovered.next,observed.next)
  await open('today')
  await p.locator('.td-board').waitFor()
  const hash='#/studio?watch='+observed.id
  assert.equal(await p.locator('.td-board a[href="'+hash+'"]').count(),0)
  await p.locator('a[href="'+hash+'"]').first().click()
  const panel=p.locator('.st-watches details').first()
  await panel.getByText('37',{exact:true}).waitFor()
  assert.match(await panel.innerText(),/已核对 2 次 · 变化 0 次 · 静默 1 次/)
  assert.match(await panel.innerText(),/定期复算/)
  note('完整重启 PostgreSQL 和应用服务，首页没有虚假提醒。由后台跟进进入原复算可见首轮基准及定期复算，数值与历史均保留，未重复运行。')
  mark('停止后撤回结果')
  await panel.getByRole('button',{name:'停止',exact:true}).click()
  await click('停止复算')
  await until(async()=>(await watch()).status==='stopped')
  const end=await watch()
  assert(!end.next&&!end.output)
  assert.deepEqual(net,[])
  assert.deepEqual(errors,[])
  note('在页面停止后无下次运行时间，输出已移除。本次未使用模型、站外数据或外部业务服务。')
}catch(e){
  console.error('FAIL',stage,e.message)
  if(p&&!p.isClosed())console.error((await p.locator('body').innerText()).slice(-460))
  findings.push(stage+' 未通过。')
  process.exitCode=1
}finally{
  await browser?.close()
  await stop()
  await report(process.exitCode?'发现待复核问题':'结束')
}
async function report(status){
  await writeFile('.local/qa-codex-interval.md',['# Codex 真实 15 分钟周期验收','',new Date().toISOString()+' · '+status,
  '', '通过 '+lines.length+' 项，待复核 '+findings.length+' 项。临时 PostgreSQL、真实 Chromium、独立岗位会话。未修改系统时钟或数据库。','',
  ...lines.map((line,i)=>(i+1)+'. '+line),'',...findings,'','复测运行 npm run build 和 node test/codex-interval-audit.mjs。',''].join('\n'))
}
