// npm run build && node test/codex-load-audit.mjs
// Real loopback HTTP, fresh database and one independent cookie jar per actor.
// No query against business tables or direct invocation of task processors.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {channel} from 'node:diagnostics_channel'
import {mkdir,mkdtempDisposable,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {arch,cpus,platform,tmpdir,totalmem} from 'node:os'
import {Socket} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'

await using temp=await mkdtempDisposable(join(tmpdir(),'codex-load-'))
for(const k of Object.keys(process.env))if(k.startsWith('NEXUS_')&&k!=='NEXUS_UI_DIR')delete process.env[k]
process.env.NEXUS_UI_DIR??='dist'
Object.assign(process.env,{NEXUS_DATA_DIR:temp.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const started=new Date().toISOString()
const extended=process.argv.includes('--32-roles')
const who=cpus(),teamCount=extended?8:4,rounds=3,roles=['lin','legal','finance','buyer']
const users=Array.from({length:teamCount*roles.length},(_,i)=>({
  tag:String(i+1).padStart(2,'0'),team:Math.floor(i/roles.length),role:roles[i%roles.length],n:i+1,
  cookie:new Map(),rev:1,tasks:[],job:null,preview:null,
}))
for(const [i,u] of users.entries()){
  const begin=u.team*roles.length
  u.next=users[begin+(i+1)%roles.length]
  u.prev=users[begin+(i+roles.length-1)%roles.length]
  u.other=users[(i+roles.length)%users.length]
}
const publicLabel=u=>'PACK'+u.tag+'Q',privateLabel=u=>'DEPT'+u.tag+'X',answerLabel=u=>'BACK'+u.tag+'T'
const timing=new Map(),http=new Map()
const measure=(name,ms)=>{
  if(!timing.has(name))timing.set(name,[])
  timing.get(name).push(ms)
}
let blocked=0,modelStarts=0,traceCalls=0,modelMarks=0,calls=0,active=0,peak=0,timedOut=0,forced=0,forcedCalls=0
let checked=0,roundTrips=0,wrong=0,localHTTP=0,limited=0,recovered=0
let base,app,db,phase='初始化',error
const batches=[],retryHints=[]
const rawConnect=Socket.prototype.connect
// Tighten the network boundary for this standalone process. Allow only local
// PostgreSQL and loopback test HTTP. The client and server share this guard.
Socket.prototype.connect=function(...args){
  const first=Array.isArray(args[0])?args[0][0]:args[0]
  const host=typeof first==='object'?first.host:typeof args[1]==='string'?args[1]:undefined
  if(host&&!['127.0.0.1','::1','localhost'].includes(host)){
    blocked++
    throw Error('拒绝测试进程向非回环地址建立连接')
  }
  return rawConnect.apply(this,args)
}
const launches=({process:p})=>{if(/llama|ollama|qwen|lmstudio/i.test(p?.spawnfile||''))modelStarts++}
const observe=({request:r})=>{
  if(String(r.origin)!==base||/\/chat\/(?:send|start)|\/completions|\/mcp\b|\/bridge\b/.test(r.path))blocked++
  else localHTTP++
}
channel('child_process').subscribe(launches)
channel('undici:request:create').subscribe(observe)

function ensure(condition,detail){
  if(!condition)throw Error(phase+'，'+detail)
}
const stage=name=>{phase=name;console.log('STEP',name)}
async function parallel(list,fn){
  const settled=await Promise.allSettled(list.map(fn))
  const bad=settled.filter(item=>item.status==='rejected')
  if(bad.length)throw bad[0].reason
  return settled.map(item=>item.value)
}
const all=fn=>parallel(users,fn)
const stamp=({id,rev})=>({id,rev})
const verifyOnly=(u,raw)=>{
  for(const v of users){
    const bad=v!==u&&raw.includes(privateLabel(v))||
      v!==u&&v!==u.prev&&raw.includes(publicLabel(v))||
      v!==u&&v!==u.next&&raw.includes(answerLabel(v))
    if(bad){wrong++;throw Error('跨岗位内容误投 '+u.tag)}
  }
  checked++
}
const msLimit=15_000,settleLimit=45_000
async function request(u,path,data,status=200,label='',short=false){
  if(data?.input){
    const input=data.input
    ensure(!input.public&&!input.remote&&!input.external&&!input.research&&!input.feed&&!input.query&&!input.urls?.length,'出现非本机来源')
    if(path==='studio')ensure(input.model==='rules'&&input.source.kind==='note'&&['agent','custom'].includes(input.mode),'只允许本机规则')
  }
  const route=(data?'POST ':'GET ')+path+(data?' '+data.op:'')
  const start=performance.now()
  calls++
  active++
  peak=Math.max(peak,active)
  const signal=AbortSignal.timeout(short?1:msLimit)
  try{
    const response=await fetch(base+'/v1/'+path,{
      method:data?'POST':'GET',redirect:'error',signal,body:data?JSON.stringify(data):undefined,
      headers:{'x-session-revision':String(u.rev),cookie:[...u.cookie.values()].join('; '),...(data?{'content-type':'application/json'}:{})},
    })
    const raw=await response.text()
    const value=JSON.parse(raw)
    const elapsed=performance.now()-start
    if(!short){
      measure(label||route,elapsed)
      measure('所有完整响应',elapsed)
    }
    http.set(response.status,(http.get(response.status)||0)+1)
    ensure([status].flat().includes(response.status),route+' 意外 HTTP '+response.status+'，岗位编号 '+u.tag)
    if(response.status===429){
      const retry=response.headers.get('retry-after')
      ensure(path==='team'&&/^(?:[1-9]|[1-5][0-9]|60)$/.test(retry??''),'加入限流时缺少 1 至 60 秒的 Retry-After')
      ensure(value.message?.includes(' '+retry+' 秒'),'限流提示与 Retry-After 秒数不一致')
      retryHints.push(Number(retry))
    }
    verifyOnly(u,raw)
    for(const entry of response.headers.getSetCookie()){
      const pair=entry.split(';')[0],name=pair.split('=')[0]
      if(pair.endsWith('='))u.cookie.delete(name)
      else u.cookie.set(name,pair)
    }
    if(path==='session')u.rev=value.rev
    if(path==='today')ensure(value.actor===u.role,'首页岗位错误')
    if(path==='studio'&&!data){
      ensure(value.actor===u.role,'分析岗位错误')
      ensure(!value.servers.length&&!value.models.some(x=>x.location!=='builtin'&&x.available),'发现可调用的外接服务')
      for(const r of value.runs){
        traceCalls+=r.modelCalls??0
        ensure(r.model==='rules'&&!r.trace.some(t=>['model','mcp','research'].includes(t.tool)),'发现非规则执行记录')
      }
    }
    if(path==='live'&&value.jobs)for(const job of value.jobs)for(const r of job.runs){
      if(r.model)modelMarks++
      ensure(!r.model&&!r.research,'调查出现模型或联网调查记录')
    }
    return {value,status:response.status}
  }catch(e){
    if(e?.name==='TimeoutError'){
      if(short){forced++;return}
      timedOut++
    }
    throw e
  }finally{active--}
}
const ask=async(...args)=>(await request(...args)).value
const enter=async(u,input)=>{
  const answer=await request(u,'team',input,[200,429])
  if(answer.status===429){
    if(limited++===0)console.log('WAIT 团队首次加入达到同一来源的每分钟限制，等候 61 秒后重试一次')
    await delay(61000)
    await ask(u,'team',input)
    recovered++
  }
  const s=await ask(u,'session')
  ensure(s.actor===u.role&&s.team?.name==='协作样本'+u.team,'团队或岗位绑定有误')
}
function live(u,number){
  return {goal:'跟进'+privateLabel(u)+'良品率低于95%',notes:'车间,良品率\n'+privateLabel(u)+','+number+'%',urls:[],query:'',everyMinutes:1440}
}
function task(u,wave,key){
  const x=u.n+wave*100
  const goal='按车间合计返工费'
  const source={kind:'note',text:'车间,返工费\n'+privateLabel(u)+','+(100+x)+'\n备线,'+(33+x)+'\n'+privateLabel(u)+',-10'}
  const input=wave===0?{mode:'agent',goal,source,model:'rules'}:{
    mode:'custom',goal:'核算'+privateLabel(u)+'总返工费',source,model:'rules',
    code:'let sum=0;for(const r of rows)sum+=Number(r.返工费);return {车间:rows[0].车间,总额:sum};'
  }
  const expected=wave===0?[{组:privateLabel(u),合计:90+x,记录数:2},{组:'备线',合计:33+x,记录数:1}]:
    {车间:privateLabel(u),总额:123+2*x}
  return {cmd:{op:'create',input,key},expected}
}
async function waitResult(u,path,check,name,from){
  const deadline=from+settleLimit
  do{
    const value=await ask(u,path)
    if(check(value)){measure(name,performance.now()-from);return value}
    await delay(150)
  }while(performance.now()<deadline)
  throw Error(name+' 超过 45 秒未就绪，岗位编号 '+u.tag)
}


async function runLive(u,wave,key){
  const from=performance.now()
  let input=live(u,99)
  if(!wave){
    // The operation ID intentionally collides across tenants, roles and even
    // the separate studio API. Per-actor retries must converge on one job.
    const cmd={op:'create',input,key}
    const receipts=await parallel([0,1,2],()=>ask(u,'live',cmd))
    ensure(receipts.filter(r=>r.replayed===false).length===1&&receipts.filter(r=>r.replayed===true).length===2,
      '并发创建应只有一次首次受理')
    u.job=receipts[0].jobs[0]
    ensure(receipts.every(r=>r.jobs.length===1&&r.createdId===u.job.id&&r.jobs[0].id===u.job.id),'职责创建数量或对应编号异常')
    await request(u,'live',{...cmd,input:live(u,42)},409,'职责同键异文拒绝')
  }else{
    // Two stale editors use the same revision but submit different values.
    const variants=[live(u,80+u.n/10),live(u,90+u.n/10)]
    const writes=await parallel(variants,i=>request(u,'live',{op:'update',...stamp(u.job),input:i},[200,409],'并发更新职责'))
    ensure(writes.filter(w=>w.status===200).length===1,'职责并发写没有单一胜者')
    input=variants[writes.findIndex(w=>w.status===200)]
  }
  const result=await waitResult(u,'live',s=>{
    ensure(s.jobs.length===1&&s.jobs[0].id===u.job.id,'职责重复或跨岗')
    ensure(s.jobs[0].status!=='failed','本机职责执行失败')
    return s.jobs[0].status==='active'
  },wave?'更新至复查完成':'创建至首次调查完成',from)
  const [job]=result.jobs
  ensure(job.notes===input.notes&&job.runs.length===wave+1&&job.book?.checks===wave+1,'实际复查次数或更新内容异常')
  const rate=Number(input.notes.split(',').at(-1).replace('%',''))
  ensure(job.runs[0].metrics.some(m=>m.value===rate&&m.label.includes('良品率')),'最新良品率与成功提交的版本不符')
  u.job=job
}
async function runStudio(u,wave,key){
  const {cmd,expected}=task(u,wave,key)
  const from=performance.now()
  if(wave===1){
    // Simulate a lost response. A timeout may precede or follow acceptance.
    forcedCalls++
    await request(u,'studio',cmd,200,'',true)
  }
  const submissions=await parallel([1,2,3],()=>ask(u,'studio',cmd,200,'同键并行提交'))
  const id=submissions[0].id
  ensure(id&&submissions.every(s=>s.id===id),'同键重试生成多个执行编号')
  const list=await waitResult(u,'studio',s=>{
    const run=s.runs.find(r=>r.id===id)
    ensure(run&&s.runs.length===wave+1,'重复记录或分析任务不可见')
    ensure(['done','running','queued'].includes(run.status),'分析状态异常 '+run.status+'，岗位编号 '+u.tag)
    return run.status==='done'
  },wave?'自写工具提交至读到结果':'规则分析提交至读到结果',from)
  const run=list.runs.find(r=>r.id===id)
  assert.deepEqual(JSON.parse(run.computed),expected)
  u.tasks.push(run)
  ensure((await ask(u,'studio',cmd,200,'完成后重投')).id===id,'已完成任务重投没有命中')
  await request(u,'studio',{...cmd,input:{...cmd.input,goal:'换个分析目标'}},409,'同键异文拒绝')
}
const hand='live/handoffs'
async function headers(u){
  const paths=['today','studio/count','live/badges','live/handoffs/count','companion/badge']
  await parallel(paths,path=>ask(u,path))
}
async function checkDashboard(u){
  const [v,brief]=await Promise.all([ask(u,'today'),ask(u,'today/briefing')])
  const current=brief.subjects[0]
  ensure(brief.actor===u.role&&brief.subjects.length===1&&!brief.more&&current.area==='live'&&current.id===u.job.id,
    '简报包含其他岗位、组织或错误的职责')
  ensure(current.rounds.length+current.prior===3&&current.rounds[0]?.at===u.job.runs[0].at,
    '简报未能定位到最新的本岗核对结果')
  ensure(v.counts.waiting===0&&v.counts.working===0&&v.metrics.live===1&&v.metrics.checks===3,'首页计数未收敛')
  ensure(u.tasks.every(r=>v.history.some(h=>h.area==='studio'&&h.id===r.id)),'分析结果缺少首页入口')
  ensure(v.history.some(h=>h.area==='live'&&h.id===u.job.id),'职责缺少首页记录')
  ensure(v.history.some(h=>h.area==='handoff'&&h.id===u.preview.id),'答复缺少首页记录')
}
async function circulate(u){
  const text='请核查工单 '+publicLabel(u)
  const recipients=(await ask(u,hand)).recipients
  assert.deepEqual(recipients.slice().sort(),roles.filter(v=>v!==u.role).sort())
  const response=await ask(u,hand,{op:'preview',job:u.job.id,revision:u.job.rev,
    recipient:u.next.role,hours:1,excerpt:'',question:text})
  u.preview=response.preview
  const result=await parallel([1,2],()=>request(u,hand,{op:'send',...stamp(u.preview),confirmed:true},[200,404,409],'双击发送委托'))
  ensure(result.filter(v=>v.status===200).length===1,'双击发送工单没有单一胜者')
}
async function receive(u){
  const {tickets}=await ask(u,hand)
  ensure(tickets.length===2,'跨岗工单数量不符')
  const incoming=tickets.find(t=>t.id===u.prev.preview.id)
  ensure(incoming?.sender===u.prev.role&&incoming.recipient===u.role&&incoming.question==='请核查工单 '+publicLabel(u.prev),'未收到预期工单')
  const accepted=await ask(u,hand,{op:'accept',...stamp(incoming)})
  const ticket=accepted.tickets.find(t=>t.id===incoming.id)
  ensure(ticket.status==='accepted','受理失败')
  const replies=await parallel([1,2],()=>request(u,hand,{op:'reply',...stamp(ticket),reply:'已核 '+answerLabel(u),confirmed:true},[200,409],'双击答复'))
  ensure(replies.filter(r=>r.status===200).length===1,'重复回传没有单一胜者')
}
async function verifyDelivery(u){
  const {tickets}=await waitResult(u,hand,({tickets})=>{
    const sent=tickets.find(t=>t.id===u.preview.id)
    const incoming=tickets.find(t=>t.id===u.prev.preview.id)
    ensure(incoming&&!incoming.review&&!incoming.job,'向答复人泄露了原岗复核状态')
    ensure(['pending','checking','done'].includes(sent?.review?.state),'答复未进入原岗位复核')
    return sent.review.state==='done'
  },'答复全部提交至确认完成复核',performance.now())
  ensure(tickets.length===2&&tickets.every(t=>t.status==='answered'),'工单回传不完整')
  const answer=tickets.find(t=>t.id===u.preview.id)
  ensure(answer?.reply==='已核 '+answerLabel(u.next),'回传意见与指定岗位不符')
  const actual=(await ask(u,hand+'/replies?job='+u.job.id,undefined,200,'核对关联答复')).tickets
  ensure(actual.length===1&&actual[0].id===answer.id&&actual[0].reply===answer.reply,'原职责答复错投或重复')
  ensure(actual[0].review.mode==='local'&&actual[0].review.at===answer.review.at,'原职责缺少本地复核凭据')
  const {jobs:[latest]}=await ask(u,'live')
  ensure(latest.id===u.job.id&&latest.rev===u.job.rev+1&&latest.book?.checks===3&&latest.runs.length===3,'一份答复须对应一次额外本岗复算')
  ensure(latest.nextAt===u.job.nextAt&&latest.runs[0].trace[0].includes('岗位答复'),'复核吞掉了原复查时间或未记录来源')
  ensure(!JSON.stringify(latest).includes(answerLabel(u.next)),'同事答复被写入了职责档案')
  assert.deepEqual(latest.runs.slice(1),u.job.runs)
  u.job=latest
  roundTrips++
}
async function isolation(u){
  for(const target of [u.next,u.other]){
    await request(u,'live',{op:'run',...stamp(target.job)},404,'跨身份访问拒绝')
    await request(u,'studio',{op:'cancel',...stamp(target.tasks[0])},404,'跨身份访问拒绝')
    await request(u,hand+'/replies?job='+target.job.id,undefined,404,'跨身份访问拒绝')
  }
}
async function test(){
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  ensure(localRoot===temp.path,'数据库目录未隔离')
  db=await openCluster()
  ensure(!db.reused,'禁止连接非本次创建的数据库')
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  base=await app.listen({host:'127.0.0.1',port:0})
  ensure(new URL(base).port!=='4321','意外使用生产端口')
  for(let n=0;n<rounds;n++)await runBatch(n)
  ensure(forced>0,'未能触发超时重试样本')
  ensure(localHTTP===calls,'出现未登记的 HTTP 调用')
}
async function runBatch(n){
  stage('第 '+(n+1)+' 轮，创建独立团队和四种固定岗位')
  const before=calls,prior=forced
  for(const [i,u] of users.entries()){
    u.tag=String(n*users.length+i+1).padStart(2,'0')
    u.team=teamCount*n+Math.floor(i/roles.length)
    u.cookie.clear();u.rev=1;u.tasks=[];u.job=null;u.preview=null
  }
  await all(u=>ask(u,'session'))
  await parallel(users.filter(u=>u.role===roles[0]),async owner=>{
    await enter(owner,{op:'create',actor:owner.role,name:'协作样本'+owner.team,label:'合成设备'+owner.tag})
    await parallel(users.filter(u=>u.team===owner.team&&u!==owner),async u=>{
      const {code}=await ask(owner,'team',{op:'invite',actor:u.role})
      await enter(u,{op:'join',code,label:'合成设备'+u.tag})
    })
  })
  ensure(new Set(users.map(u=>u.rev)).size===users.length,'不同设备的会话修订号重复')
  ensure((await ask(users[0],'chat/status')).state==='missing','本机模型未停用')
  stage('并发访问首页和导航计数接口')
  const begin=performance.now()
  await all(headers)
  for(let wave=0;wave<2;wave++){
    stage(wave?'并发更新资料、超时后重复提交、自写工具分析':'并发创建初次调查、同键委托和规则分析')
    const sameKey=randomUUID()
    await all(u=>parallel([
      ()=>runLive(u,wave,sameKey),
      ()=>runStudio(u,wave,sameKey),
      ()=>ask(u,'today'),
    ],fn=>fn()))
    ensure(new Set(users.map(u=>u.tasks[wave].id)).size===users.length,'跨身份同键得到相同任务')
    ensure(new Set(users.map(u=>u.job.id)).size===users.length,'独立职责共用编号')
  }
  stage('并发环形协作、重复发送和答复')
  await all(circulate)
  await all(receive)
  await all(verifyDelivery)
  stage('跨企业同岗位和企业内异岗位持有真实编号时的隔离')
  await all(isolation)
  stage('再次读取首页、工单和分析结果')
  await all(u=>parallel([
    ()=>checkDashboard(u),
    async()=>{
      const result=await ask(u,'studio')
      ensure(result.runs.length===2&&result.runs.every(r=>r.status==='done'&&u.tasks.some(t=>t.id===r.id&&t.computed===r.computed)),'分析结果重复或内容不稳定')
    },
    async()=>{
      const {jobs}=await ask(u,'live')
      ensure(jobs.length===1&&jobs[0].rev===u.job.rev&&jobs[0].runs.length===3,'最终读取发现额外复查')
    },
  ],fn=>fn()))
  const elapsed=performance.now()-begin
  ensure((await ask(users[0],'chat/status')).state==='missing','测后模型状态异常')
  ensure(!blocked&&!traceCalls&&!modelStarts&&!modelMarks&&!timedOut&&!wrong,'出站、模型、投递或超时计数异常')
  batches.push({n:n+1,calls:calls-before,time:elapsed,forced:forced-prior})
  console.log('PASS',n+1,calls-before,'requests',elapsed.toFixed(0),'ms')
}
try{await test()}
catch(e){error=e}
finally{
  await app?.close()
  if(db&&!db.reused)await db.stop()
  Socket.prototype.connect=rawConnect
  channel('child_process').unsubscribe(launches)
  channel('undici:request:create').unsubscribe(observe)
}


const sample=rounds*users.length
const key='所有完整响应'
function duration(label){
  const values=(timing.get(label)||[]).slice().sort((a,b)=>a-b)
  const q=p=>values[Math.ceil(p*values.length)-1]?.toFixed(1)??'—'
  return '| '+label+' | '+values.length+' | '+[q(.5),q(.95),q(.99),q(1)].join(' | ')+' |'
}
const rows=[key,'GET today','GET today/briefing','同键并行提交','完成后重投','POST live create','职责同键异文拒绝','并发更新职责','GET studio','GET live',
  '创建至首次调查完成','更新至复查完成','规则分析提交至读到结果','自写工具提交至读到结果',
  '双击发送委托','双击答复','答复全部提交至确认完成复核','核对关联答复','同键异文拒绝','跨身份访问拒绝']
const report=[
  '# 多团队并发验收',
  '',
  error?'**未通过**　中断环节为「'+phase+'」。仅下方完整轮次可以用于比较，需查看终端错误并复跑。':
    '**通过**　'+rounds+' 轮均完成。每轮 '+teamCount+' 个独立团队、'+users.length+' 个岗位同时访问，合计 '+sample+
    ' 个独立设备会话。核对了 '+(sample*2)+' 份分析结果、'+(sample*3)+' 轮调查和 '+roundTrips+' 次跨岗位问答，未发现结果错投、重复记录或卡在队列中的任务。',
  '',
  '## 条件和样本',
  '',
  '- 测试于 '+started+' 开始。'+[platform(),arch(),who[0]?.model?.trim(),who.length+' 个逻辑核心',(totalmem()/2**30).toFixed(1)+' GiB 内存','Node.js '+process.version].join('，')+'。',
  '- 每轮 '+teamCount+' 个全新合成团队，每队销售、法务、财务、采购各一人，各自领取凭证。使用隔离的 Cookie，经回环 HTTP 连接单个新建的 PostgreSQL 和服务实例。每轮更换设备和组织，服务与数据库持续运行。无真实用户或生产数据。',
  '- 峰值 '+peak+' 个同时在途的客户端请求。首页阶段每人并发读取首页与 4 个导航计数。后续阶段同时创建委托、维护调查资料并查询结果。共发起 '+calls+' 个请求，收到并检查 '+checked+' 份完整响应，完整响应状态码为 '+
    [...http].sort(([a],[b])=>a-b).map(([k,v])=>k+' × '+v).join('、')+'。404 与 409 是拒绝越权、重复写、旧版本和异文重投的预期结果。',
  '- 同一个回环来源在 60 秒内连续创建或加入团队超过 40 次后，有 '+limited+' 个首次加入请求收到 429。'+
    (retryHints.length?'其中 '+retryHints.length+' 个响应的 Retry-After 为 '+[...new Set(retryHints)].join('、')+' 秒，与中文提示一致。':'')+
    '脚本等候 61 秒后，使用原邀请码重试成功 '+recovered+' 个。该等待时间不计入业务阶段。统一反向代理下若多个用户被服务识别成同一来源，批量首次入组需要分批安排。已登录请求和后台调查不使用这一入口。',
  '- 普通请求最长等候 '+msLimit/1000+' 秒，超时 '+timedOut+' 次。任务最长等候 '+settleLimit/1000+' 秒。另对 '+forcedCalls+' 次委托主动设置 1 毫秒的客户端截止时间，实际触发 '+forced+' 次超时。这些请求不纳入普通延迟分位。客户端无法判断超时前服务端是否已收到该包，故另在同键三次并发及完成后重投时分别核验。',
  '',
  '| 轮次 | 发起请求数 | 人为超时 | 业务阶段秒数 |',
  '| --- | ---: | ---: | ---: |',
  ...batches.map(b=>'| '+b.n+' | '+b.calls+' | '+b.forced+' | '+(b.time/1000).toFixed(2)+' |'),
  '',
  '## 响应与完成时间',
  '',
  '单位均为毫秒。P50、P95、P99 取排序后的上取整位次。小样本的 P99 接近最大值。首行含授权、读取、写入与预期拒绝。其余行展示关键路径，不加总。业务阶段秒数从并发打开首页到最终读取，不含团队创建和服务启动。',
  '',
  '| 测量项 | 样本 | P50 | P95 | P99 | 最大 |',
  '| --- | ---: | ---: | ---: | ---: | ---: |',
  ...rows.map(duration),
  '',
  '“至”表示从首次发送到客户端观察到最终状态，含排队、处理、HTTP 传输与每次 150 毫秒的轮询等待。其他延迟只计算发起到响应正文解析完成的时间。操作者与服务在同台机器，未隔离其他本机任务。',
  '',
  '## 检查内容',
  '',
  '1. 同一分析操作号在同轮所有团队和岗位复用。每人同时提交三次，结果出来后再提一次，同一身份须命中同一编号，其他身份须各有独立编号。同键换目标一律被拒。首轮按车间合计返工费，次轮用自写程序求总额。每份三行数据都按独立公式验算。',
  '2. 同一岗位两次更新以相同版本提交不同的良品率，必须仅一个成功。检查实际读数等于成功版本。最终保留一项职责、三次调查（首次、更新、答复后复算）、两份分析结果及相应首页入口。同一岗位同时三次创建相同职责，验证仅一次首次受理、两次返回原编号。相同操作号改换读数一律拒绝。不同企业与身份使用同一操作号仍取得独立记录。',
  '3. 每队四岗依次向下一岗发送核查，模拟双击发送和双击答复。从原职责核对答复的编号和岗位标记。逐份响应核对私有和可共享标记。另持同企业异岗、异企业同岗的真实合成编号请求重跑、取消及关联答复，须全部拒绝。误投标记 '+wrong+' 次。',
  '4. 仅允许本机文本和 rules 引擎。清除其他集成配置，禁用本机模型。对 Node 客户端连接限制回环地址，观测 HTTP 发起、模型进程和每条任务轨迹。观测到本机 HTTP '+localHTTP+' 次，非预期连接或调用 '+blocked+' 次，模型进程启动 '+modelStarts+' 次，分析模型调用 '+traceCalls+' 次，调查模型标记 '+modelMarks+' 次。各轮前后均检查聊天引擎处于不可用状态。',
  '',
  '## 使用范围',
  '',
  '这是本机小样本的功能与突发并发检查。使用真实 HTTP 接口，没有测量页面渲染、代理链路、多机部署、长时间稳定性、大文件、模型推理、外部数据接入或真实通知渠道，不能据此承诺生产可用人数。结果来自公开接口可见的任务编号、内容、状态及计数，没有推断服务内部每一步只执行一次。',
  '',
  '复跑时先构建界面，再执行 `node test/codex-load-audit.mjs'+(extended?' --32-roles':'')+'`。脚本写入当前报告并清理临时数据库。'
]
await mkdir('.local',{recursive:true})
await writeFile(extended?'.local/qa-codex-load-32.md':'.local/qa-codex-load.md',report.join('\n')+'\n')
if(error)throw error
console.log('PASS',calls,'requests,',checked,'responses,',forced,'induced timeouts,',roundTrips,'handoffs, no out-of-scope activity')
console.log(duration(key))
