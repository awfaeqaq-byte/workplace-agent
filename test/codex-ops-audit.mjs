// Clean-room Codex acceptance. A loopback ticket service, fresh PostgreSQL,
// isolated Chromium context, and an actual stop/restart of the service + DB.
// No model, agent session, third-party system or production credentials.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID,createHash} from 'node:crypto'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {spawn} from 'node:child_process'
import {access,readFile,writeFile,mkdir,mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {openTicketService} from '../scripts/ticket-bridge.mjs'
import {redact} from '../shared/bridge.ts'
import {nxSelectOption} from './nexus-select.mjs'


const build=process.env.NEXUS_UI_DIR ?? 'dist'
await access(build+'/index.html')
await mkdir('.local',{recursive:true})
const dir=await mkdtemp(join(tmpdir(),'nexus-ops-'))
const reserve=createServer()
reserve.listen(0,'127.0.0.1')
await once(reserve,'listening')
const port=reserve.address().port
await new Promise(done=>reserve.close(done))
assert.notEqual(port,4321)
const root='http://127.0.0.1:'+port
const secret=randomBytes(32).toString('hex')
const ticket=await openTicketService({secret})
assert.equal(new URL(ticket.base).hostname,'127.0.0.1')
const config=join(dir,'local-service.json')
await writeFile(config,JSON.stringify({base:ticket.base,tokenEnv:'NEXUS_BRIDGE_AUDIT_TOKEN',actors:['director'],
  name:'本机验收工单',kinds:['ticket_note'],timeoutMs:2500}))
const env={...process.env,NEXUS_PORT:String(port),NEXUS_DATA_DIR:dir,NEXUS_UI_DIR:build,NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1',
  NEXUS_BRIDGE_AUDIT_TOKEN:secret,NEXUS_BRIDGE_CONFIG:config}
for(const key of ['NEXUS_FORM_CONFIG','NEXUS_LOCAL_REVIEW','NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY'])delete env[key]
const report=['# 工单、桌面文件、表单联合验收','',new Date().toISOString(),
  '使用临时 PostgreSQL、独立 Chromium 与回环测试工单。只用合成数据，未调用模型、麦克风或第三方服务。','']
let phase='',child,closed,browser,p
const passed=detail=>{console.log(detail);report.push('- '+detail)}
async function boot(){
  child=spawn(process.execPath,['server/main.ts'],{env,stdio:['ignore','inherit','inherit']})
  closed=once(child,'exit')
  for(let i=0;i<240;i++){
    assert.equal(child.exitCode,null)
    const status=await readFile(join(dir,'service.json'),'utf8').then(JSON.parse).catch(()=>null)
    if(status?.pid===child.pid)return status.instance
    await wait(125)
  }
  throw Error('Temporary service failed to start')
}
async function stop(){
  if(!child)return
  if(child.exitCode===null)child.kill('SIGTERM')
  await closed
  child=undefined
}
const hash=text=>createHash('sha256').update(text).digest('hex').slice(0,16)
const reference='MAINT-Q77'
const input='车间,返工数,单件成本\n北线,12,37\n南线,4,18\n北线,4,21\n'
try{
  phase='启动隔离工作台'
  const firstService=await boot()
  browser=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  const ctx=await browser.newContext({locale:'zh-CN',timezoneId:'Asia/Shanghai',permissions:[],serviceWorkers:'block',
    viewport:{width:1430,height:1050}})
  const errors=[]
  await ctx.route('**/*',route=>{
    if(new URL(route.request().url()).origin===root)return route.continue()
    errors.push('非本机访问被拦截')
    return route.abort()
  })
  const session=await (await ctx.request.get(root+'/v1/session')).json()
  const headers={'x-session-revision':String(session.rev)}
  const api=async(path,body,status=200,extra={})=>{
    const result=await ctx.request.fetch(root+'/v1/'+path,{method:body?'POST':'GET',headers:{...headers,...extra},data:body,maxRedirects:0})
    if(result.status()!==status)throw Error(path+' '+(body?.op??'read')+' status '+result.status()+' expected '+status)
    return result.json()
  }
  let client=''
  async function desk(){
    p=await ctx.newPage()
    p.on('pageerror',err=>errors.push(err.message))
    p.on('request',request=>{
      if(request.url().includes('/v1/workspace/')&&request.headers()['x-workspace-client'])client=request.headers()['x-workspace-client']
    })
    p.setDefaultTimeout(18_000)
    await p.goto(root+'/#/desk')
  }
  const click=name=>p.getByRole('button',{name,exact:true}).click()
  const openFile=async file=>p.locator('.cf .ws-filelist button').filter({hasText:file}).click()
  const view=async()=>api('workspace/state',undefined,200,{'x-workspace-client':client})
  const jobs=async()=>(await api('live')).jobs
  assert.equal((await jobs()).length,0)
  await desk()
  phase='桌面文件、表达式统计及持久化'
  await click('文件')
  await p.getByText('我的文件',{exact:true}).waitFor()
  await click('接管')
  await p.getByRole('button',{name:'交还管家',exact:true}).waitFor()
  await p.waitForFunction(()=>[...document.querySelectorAll('.cf button')].some(n=>!n.disabled&&n.textContent.trim()==='导入文件'))
  const uploaded=p.waitForResponse(r=>r.url()===root+'/v1/workspace/upload')
  await p.locator('.cf input[type=file]').setInputFiles({name:'返工.csv',mimeType:'text/csv',buffer:Buffer.from(input)})
  assert.equal((await uploaded).status(),200)
  await openFile('返工.csv')
  await p.getByRole('button',{name:/分析这张表/}).click()
  await nxSelectOption(p.getByRole('combobox',{name:'分组'}),'车间')
  await nxSelectOption(p.getByLabel('统计方式'),'sum')
  await nxSelectOption(p.getByLabel('数值列'),'')
  await p.getByLabel('算式',{exact:true}).fill('[返工数] * [单件成本]')
  await p.getByText('查看并复用分析方案').click()
  await click('保存方案')
  await p.getByText(/终端输入 run/).waitFor()
  await click('交还管家')
  await click('运行分析')
  await p.getByText('本机处理结果',{exact:true}).waitFor()
  await click('文件')
  await openFile('返工-统计.csv')
  const result=await p.locator('.cf-content').textContent()
  const entries=Object.fromEntries(result.trim().split(/\r?\n/).slice(1).map(r=>r.split(',')))
  assert.equal(Number(entries['北线']),12*37+4*21)
  assert.equal(Number(entries['南线']),4*18)
  const digest=hash(result)
  passed('原始表含三条返工记录。按车间汇总返工数乘单件成本，北线 528 元、南线 72 元，核对独立算式相符。统计文件指纹 '+digest+'。')
  phase='表单预览与拒绝未确认操作'
  const memo='北线返工合计 '+entries['北线']+' 元，请核实返工工时。'
  await click('表单')
  await p.getByLabel('业务编号',{exact:true}).fill(reference)
  await p.getByLabel('登记说明',{exact:true}).fill(memo)
  await click('填写并预览')
  await p.getByText('reference　'+reference,{exact:true}).waitFor()
  const snap=await view()
  assert.equal(snap.form.offline,true)
  assert.equal(snap.form.preview.memo,memo)
  assert.ok(!snap.form.receipt)
  assert.equal(ticket.calls.length,0)
  const form={op:'approve',id:snap.id,epoch:snap.epoch,preview:snap.form.preview.id,confirmed:true}
  await api('workspace/form',{...form,confirmed:false},400,{'x-workspace-client':client})
  await api('workspace/form',form,409,{'x-workspace-client':randomUUID()})
  assert.ok(!(await view()).form.receipt)
  await p.screenshot({path:'.local/qa-codex-ops-preview.png',animations:'disabled'})
  passed('表单预览只含业务编号和说明。未勾选许可及换客户端的请求均被拒绝，工单服务收到 0 次请求。')
  phase='审批后本机登记'
  await click('核对离线登记')
  await click('确认离线登记')
  await p.getByText(/核实回执.*LOCAL/).waitFor()
  const receipt=(await view()).form.receipt
  assert.match(receipt,/^LOCAL-/)
  await api('workspace/form',form,409,{'x-workspace-client':client})
  assert.equal(ticket.calls.length,0)
  passed('明确批准本机表单后取得 '+receipt+'，重复提交同一预览被拒绝。此时外部工单服务依然收到 0 次请求。')
  phase='从统计文件生成职责和待办'
  const local='车间,返工成本(元)\n'+Object.entries(entries).map(([group,value])=>group+','+value).join('\n')
  await api('live',{op:'create',input:{goal:'返工成本高于 400 元时核对工时',notes:local,everyMinutes:1440,query:'',urls:[]}})
  let job
  for(let i=0;i<140;i++){
    job=(await jobs())[0]
    if(job?.status==='active')break
    await wait(110)
  }
  assert.equal(job.status,'active')
  assert.ok(job.runs[0].metrics.some(m=>m.value===528))
  assert.ok(job.book.cases.length)
  const selected=job.book.cases[0]
  const accepted=await api('live',{op:'case',action:'accept',key:selected.key,id:job.id,rev:job.rev,followAt:new Date(Date.now()+86400000).toISOString()})
  const watched=accepted.jobs[0]
  passed('验收脚本将统计文件转为同单位职责，400 元阈值触发。接受跟进后将工单限定到对应事项。')
  phase='本地回执中的连续数字与工单脱敏'
  const draft={op:'preview',job:job.id,caseId:selected.key,rev:watched.rev,target:reference,kind:'ticket_note'}
  // Offline receipt IDs are random. A decimal-only UUID prefix trips the
  // seven-digit guard. Reproduce the exact boundary and use the UI's
  // redaction before previewing, never exempting local labels from the guard.
  const raw=memo+' 已有本地登记 LOCAL-47061976-1be。'
  const safe=redact(raw)
  assert.equal(safe,memo+' 已有本地登记 LOCAL-[号码已隐去]-1be。')
  await api('bridge',{...draft,message:raw},400)
  assert.equal((await api('bridge')).outbox.length,0)
  const masked=(await api('bridge',{...draft,message:safe})).outbox[0]
  assert.equal(masked.status,'preview')
  assert.equal(masked.message,safe)
  const cancelled=await api('bridge',{op:'cancel',id:masked.id,rev:masked.rev})
  assert.equal(cancelled.outbox.find(v=>v.id===masked.id)?.status,'cancelled')
  assert.equal(ticket.calls.length,0)
  passed('固定回放纯数字开头的本机回执。原文被拒，脱敏后可以预览，撤销预览后工单服务收到 0 次请求。')
  phase='独立的工单审批及回执校验'
  // Business approval only needs the memo and registration status. Keep
  // the local receipt in the originating workspace for separate verification.
  const payload={...draft,message:redact(memo+' 已有本地登记。')}
  const order=(await api('bridge',payload)).outbox.find(v=>v.status==='preview')
  assert.ok(order)
  assert.equal(order.status,'preview')
  assert.equal(ticket.calls.length,0)
  const approve={op:'approve',id:order.id,rev:order.rev,confirmed:true}
  await api('bridge',{...approve,confirmed:false},400)
  await api('bridge',{...approve,message:'更换目标'},400)
  assert.equal(ticket.calls.length,0)
  const done=(await api('bridge',approve)).outbox.find(v=>v.id===order.id)
  assert.ok(done)
  assert.equal(done.status,'confirmed')
  assert.match(done.receipt,/^R-/)
  assert.equal(ticket.tickets.get(reference).length,1)
  const stored=ticket.actions.get(order.id)
  assert.equal(stored.receipt.digest,order.digest)
  assert.equal(stored.body.message,payload.message)
  assert.deepEqual(Object.keys(stored.body).sort(),['digest','id','kind','message','target'])
  assert.doesNotMatch(JSON.stringify(stored.body),/南线|车间|返工数|单件成本|LOCAL-/)
  await api('bridge',approve,409)
  assert.equal(ticket.tickets.get(reference).length,1)
  passed('再次单独批准工单后，'+reference+' 只写入一条，回执 '+done.receipt+'，目标、内容指纹及动作号一致。未转交南线数据、原表或私有职责。')
  phase='服务与 PostgreSQL 进程真实重启'
  await p.close()
  await stop()
  const nextService=await boot()
  assert.notEqual(firstService,nextService)
  assert.equal((await ctx.request.get(root+'/v1/session')).ok(),true)
  const restored=(await api('bridge')).outbox.find(v=>v.id===order.id)
  assert.ok(restored)
  assert.equal(restored.receipt,done.receipt)
  assert.equal(restored.id,order.id)
  assert.equal(restored.status,'confirmed')
  assert.equal((await jobs())[0].book.cases[0].state,'tracking')
  await api('bridge',approve,409)
  assert.equal(ticket.tickets.get(reference).length,1)
  await desk()
  await click('文件')
  await openFile('返工-统计.csv')
  assert.equal(hash(await p.locator('.cf-content').textContent()),digest)
  const all=(await view()).files.map(f=>f.name)
  for(const name of ['返工.csv','返工-统计.csv','返工-方案.json'])assert.ok(all.includes(name))
  await click('表单')
  await p.getByText(/核实回执.*LOCAL/).waitFor()
  assert.equal((await view()).form.receipt,receipt)
  await p.screenshot({path:'.local/qa-codex-ops-restarted.png',animations:'disabled'})
  assert.deepEqual(errors,[])
  passed('同一临时目录下重启服务与数据库。原始文件、分析方案、统计结果和两张回执恢复，结果指纹一致。再次提交旧工单批准请求仍被拒绝，工单总写入保持 1 条。')
  report.push('','## 本次边界','',
    '本机表单和回环工单分别审批，两个回执含义不同。工作台重启后跟进仍处于待核实状态，工单写入不能证明返工成本已被业务复核。',
    '两段输入由验收脚本提取并传递，产品界面仍须由人选择内容。没有验证真实企业系统、跨设备登录或生产外发，也未测试模型推理。',
    '重跑命令为 node node_modules/vite/bin/vite.js build，之后运行 node test/codex-ops-audit.mjs。')
}catch(e){
  report.push('','停止在「'+phase+'」。'+String(e.message).slice(0,240))
  console.error('FAILED',phase,String(e.message).slice(0,380))
  if(p&&!p.isClosed())console.error((await p.locator('body').innerText().catch(()=>'' )).slice(-400))
  process.exitCode=1
}finally{
  await writeFile('.local/qa-codex-ops.md',report.join('\n')+'\n')
  await browser?.close()
  await stop()
  await ticket.close()
  await rm(dir,{force:true,recursive:true,maxRetries:3})
}
