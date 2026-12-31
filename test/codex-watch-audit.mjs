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
await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-codex-watch-'))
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
const useDesk=process.env.NEXUS_AUDIT_FILES==='desk'
const result=n=>[{'组':'早班','合计':13+n,'记录数':2},{'组':'晚班','合计':9,'记录数':1}]
async function editFile(text,create=false){
  if(!useDesk){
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
  await open('desk')
  await click('接管')
  await click('文件')
  if(create){
    await click('新建')
    await p.getByLabel('新文件名').fill(name)
  }else{
    await p.locator('.ws-filelist button[title="'+name+'"]').click()
    await click('编辑')
  }
  await p.getByLabel('编辑文件内容').fill(text)
  const saved=p.waitForResponse(r=>r.url()===base+'/v1/workspace/'+(create?'upload':'edit'))
  await click(create?'保存文件':'更新文件')
  if(!create)await click('确认更新')
  assert.equal((await saved).status(),200)
  await click('交还管家')
  await b('接管').waitFor()
  await p.close()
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
  note('新浏览器、新数据库，工具、委托、复算和文件均为零。通过'+(useDesk?'管家电脑':'执行中心')+'的文件编辑器创建装配工时表并关闭页面。')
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
  const due=new Date(Math.ceil((Date.now()+40000)/60000)*60000)
  const local=new Date(due.getTime()-due.getTimezoneOffset()*60000).toISOString().slice(0,16)
  await modal.locator('[type=datetime-local]').fill(local)
  assert(await b('开始持续复算').isDisabled())
  await p.getByLabel(/允许此版本的程序/).check()
  await click('开始持续复算')
  await until(async()=>(await watch())?.checked===1)
  const initial=await watch()
  assert.equal(initial.unread,false)
  assert.equal(initial.due,due.toISOString())
  assert.deepEqual(JSON.parse(initial.output),result(24))
  assert.equal(initial.history[0].trigger,'initial')
  await p.close()
  note('勾选授权后绑定同一文件的后续版本，每 15 分钟复算，另设真实时钟到期。首次结果作为基准，未产生未读项。')
  mark('关页后文件变化，区分计算结果')
  await editFile(data(24,'同工时，调整维修备注'))
  await until(async()=>(await watch()).quiet===1)
  const quiet=await watch()
  assert.equal(quiet.unread,false)
  assert.equal(quiet.changed,0)
  assert.notEqual(initial.history[0].version,quiet.history[0].version)
  await editFile(data(43,'同工时，调整维修备注'))
  await until(async()=>(await watch()).changed===1)
  const changed=await watch()
  assert.equal(changed.checked,3)
  assert.equal(changed.unread,true)
  assert.deepEqual(JSON.parse(changed.output),result(43))
  assert.equal(changed.history[0].trigger,'file')
  note('关闭首次绑定页面，另开页面用同一岗位的文件编辑器更新备注和分钟数。每次保存后关闭页面。备注变化只计一次静默，早班变为 56 分钟时才产生一条提醒。')
  mark('停止服务并重启，检查首页与已读')
  await stop()
  assert.notEqual(await start(),first)
  assert.equal((await watch()).checked,3)
  await open('today')
  const href='a[href="#/studio?watch='+initial.id+'"]'
  await openWatchCard(p,href,changed.checked)
  const row=p.locator('.st-watches details').first()
  await row.getByText('56',{exact:true}).waitFor()
  assert(await row.evaluate(n=>n.open))
  await click('已查看')
  await until(async()=>!(await watch()).unread)
  await p.close()
  note('完整停止并重启工作台及 PostgreSQL。复算历史和未读保留，首页“需要你处理”显示 1，直接打开对应复算，结果为 56。确认查看后已读。')
  mark('数据未变化，真实时钟到期补查')
  const waitMs=Math.max(0,due.getTime()-Date.now())
  console.log('到期等待秒数',Math.ceil(waitMs/1000))
  await delay(waitMs+3200)
  await until(async()=>!!(await watch()).dueChecked)
  const reminder=await watch()
  assert.equal(reminder.history[0].trigger,'due')
  assert.equal(reminder.history[0].changed,false)
  assert.equal(reminder.checked,4)
  assert.equal(reminder.unread,true)
  await open('today')
  await openWatchCard(p,href,reminder.checked)
  await p.getByText('已到期复核',{exact:false}).waitFor()
  await click('已查看')
  await until(async()=>!(await watch()).unread)
  note('全部页面关闭，数据未再改变，到点仍补查一次。首页重新出现一个待处理项，点击后能看到已到期复核。未修改系统时钟。')
  mark('停用个人工具并确认旧授权失效')
  await p.getByRole('button',{name:/我的工具/}).click()
  await click('停用')
  await until(async()=>!(await state()).skills[0].enabled)
  await until(async()=>!['running','waiting'].includes((await watch()).status))
  const end=await watch()
  assert(!end.next&&!end.output)
  await p.close()
  await editFile(data(87))
  await delay(5500)
  const final=await watch()
  assert.equal(final.checked,end.checked)
  assert.equal(final.changed,end.changed)
  assert(!final.output)
  assert(!final.next)
  await open('today')
  await p.locator('.td-board').waitFor()
  const stopCard=p.locator('.td-board '+href)
  if(await stopCard.count()&&(await stopCard.innerText()).includes('暂停')){
    findings.push('主动停用工具后，首页将这项已停止的任务称为“已暂停”，建议区分主动停用和异常暂停。')
  }
  assert.deepEqual(errors,[])
  assert.deepEqual(net,[])
  note('停用保存的工具，跟踪停止并清除复算输出。再次改动工时，等待两个扫描周期后计数未增加。未连接外部服务或调用模型。')
  mark('删除文件后立即用同名文件重建')
  await open('studio')
  await p.getByRole('button',{name:/我的工具/}).click()
  await click('重新启用')
  await b('持续复算').waitFor()
  assert(!(await watch()).next,'重新启用工具不可恢复历史授权')
  await click('工作区文件')
  await nxSelectOption(p.getByLabel('文件版本'),{index:1})
  await click('持续复算')
  const sheet=p.getByRole('dialog')
  await nxSelectOption(sheet.getByLabel('工作区文件'),{label:name})
  await sheet.getByLabel(/允许此版本的程序/).check()
  await click('开始持续复算')
  const newWatch=async()=>(await state()).watches.find(w=>w.id!==initial.id)
  await until(async()=>(await newWatch())?.checked===1)
  await click('移除文件')
  await sheet.getByLabel(/确认删除这个版本/).check()
  const startMs=Date.now()
  await click('确认删除')
  await sheet.waitFor({state:'hidden'})
  await click('本次输入')
  await p.getByLabel('本次资料').fill(data(974))
  await click('把本次资料存为工作文件')
  await sheet.getByLabel(/文件名（含扩展名）/).fill(name)
  await click('保存并选择')
  await sheet.waitFor({state:'hidden'})
  const elapsed=Date.now()-startMs
  await p.close()
  await delay(5600)
  const previous=await newWatch()
  if(previous.next||previous.output||previous.checked!==1){
    findings.push('移除后 '+elapsed+' ms 内重建同名文件，旧授权仍可复算，核对次数 '+previous.checked+'，状态 '+previous.status+'。')
    console.warn('REVIEW',findings.at(-1),'new output observed',previous.output?.includes('987'))
    process.exitCode=1
  }else note('重新启用工具需另行授权。移除底稿后 '+elapsed+' 毫秒内重建同名文件，旧授权不继续读取新文件。')
}catch(e){
  findings.push(stage+' 验收未通过，请复核。')
  console.error('FAIL',stage,e.message)
  if(p&&!p.isClosed())console.error((await p.locator('body').innerText()).slice(-780))
  process.exitCode=1
}finally{
  await browser?.close()
  await stop()
  await writeFile('.local/qa-codex-watch.md',['# Codex 持续复算与首页联合验收','',new Date().toISOString(),
    '', '通过 '+lines.length+' 项，需复核 '+findings.length+' 项。独立临时 PostgreSQL、真实 Chromium、合成装配工时记录。','',
    ...lines.map((line,i)=>(i+1)+'. '+line),'',...findings,'',
    '操作由页面完成，仅通过只读接口核对状态。没有连接真实业务系统。验证覆盖文件变更触发和实际到期，未等待完整 15 分钟周期。','',
    '复测运行 npm run build 和 node test/codex-watch-audit.mjs。',''].join('\n'))
}
// Match the home counters to the independently checked server snapshot for
// this stage. A due recheck increments 'checked' even if the value is unchanged.
async function openWatchCard(page,href,checked){
  const card=page.locator('.td-board '+href)
  await card.waitFor()
  assert.deepEqual(await page.locator('.td-monitor dd').allTextContents(),['1',String(checked),'1'])
  assert.equal(await page.locator('.td-switch em').innerText(),'1')
  assert.match(await card.innerText(),new RegExp(title))
  await card.click()
}
