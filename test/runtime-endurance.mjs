// Real wall-clock exercise. The only listener is a new loopback Fastify API.
// Run with: node test/runtime-endurance.mjs --seconds 90
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtemp,rm,unlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHistogram,monitorEventLoopDelay} from 'node:perf_hooks'
import {setTimeout as wait} from 'node:timers/promises'
import {parseArgs} from 'node:util'
import {restartWithBusyPort} from './fixtures/runtime-port-recovery.mjs'
import {installLedger,ledgerSnapshot,reconcile} from './fixtures/runtime-endurance-ledger.mjs'

const {values}=parseArgs({options:{seconds:{type:'string',default:'90'},relocate:{type:'boolean',default:false}}})
const seconds=Number(values.seconds)
if(!/^\d+$/.test(values.seconds)||!Number.isInteger(seconds)||seconds<80||seconds>86400)
  throw Error('Use --seconds 80..86400. A real retry takes at least 60 seconds.')
const planned=Math.floor((seconds-10)/15)
const dir=await mkdtemp(join(tmpdir(),'nexus-endurance-'))
const previous=process.cwd()
process.chdir(dir) // The dedicated CSV reader resolves .local/feeds relative to cwd.
for(const key of Object.keys(process.env)){
  if(key.startsWith('NEXUS_')||key.endsWith('_API_KEY'))delete process.env[key]
}
Object.assign(process.env,{NEXUS_DATA_DIR:join(dir,'db'),NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const {startLiveRuntime}=await import('../server/live/runtime.ts')
const {investigateLive}=await import('../server/live/investigate.ts')
const cancel=new AbortController()
for(const name of ['SIGINT','SIGTERM'])process.once(name,()=>cancel.abort(Error('interrupted by '+name)))
const sleep=ms=>wait(Math.max(0,ms),undefined,{signal:cancel.signal})
const clients=['A','B'].map(name=>({name,ids:new Set()}))
const plans=new Map()
const counts={rounds:0,restarts:0,relocations:0,pauses:0,replays:0,conflicts:0,retries:0,duplicates:0,omissions:0,timeouts:0,errors:0}
const latency=createHistogram(),loop=monitorEventLoopDelay({resolution:20})
const cpu=process.cpuUsage()
const rssStart=process.memoryUsage().rss
const stamp=job=>({id:job.id,rev:job.rev})
const iso=ms=>new Date(ms).toISOString()
const emit=(event,fields)=>console.log(JSON.stringify({event,at:iso(Date.now()),...fields}))
const csv=(tag,value=98)=>'产线,良品率\n'+tag+',98%\n'+tag+',98%\n'+tag+',98%\n'+tag+','+value+'%'
const name='当班良品率.csv'
const base={goal:'监测产线良品率低于95%',notes:'',query:'',urls:[],everyMinutes:10080}
let db,app,second,origin,start,end,feed,caseJob,caseKey,pending
let stage='boot'
function verify(ok,message,bucket='errors'){
  if(ok)return
  counts[bucket]++
  throw Error(message)
}
function expected(actual,total,label){
  verify(actual===total,label+' expected '+total+', got '+actual,actual>total?'duplicates':'omissions')
}
async function boot(){
  verify(localRoot===join(dir,'db'),'unexpected database root')
  db=await openCluster()
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  if(!start)await installLedger(db.pool)
  origin=await app.listen({host:'127.0.0.1',port:0})
  verify(new URL(origin).hostname==='127.0.0.1','unexpected listener')
  second=startLiveRuntime(db.pool,investigateLive)
}
async function shutdown(){
  try{await Promise.all([second?.close(),app?.close()])}
  finally{await db?.stop()}
  second=app=db=undefined
}
async function restart(){
  if(values.relocate){
    await restartWithBusyPort(localRoot,db.config.port,shutdown,async()=>{
      await boot()
      return db.config.port
    })
    counts.relocations++
  }else{
    await shutdown()
    await boot()
  }
  counts.restarts++
  await Promise.all(clients.map(c=>identity(c,true)))
}
async function api(client,path,body,conflict=false){
  const begin=performance.now()
  const timeout=AbortSignal.timeout(6000)
  try{
    const headers=client.cookie?{cookie:client.cookie,'x-session-revision':'1'}:{}
    if(body)headers['content-type']='application/json'
    const response=await fetch(origin+'/v1/'+path,{method:body?'POST':'GET',headers,
      body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.any([timeout,cancel.signal])})
    const data=await response.json()
    if(response.status===409&&conflict){counts.conflicts++;return null}
    verify(response.status===200,path+' '+(body?.op??'GET')+' returned '+response.status)
    if(!client.cookie&&path==='session')client.cookie=response.headers.get('set-cookie')?.split(';')[0]
    return data
  }catch(error){
    if(timeout.aborted)counts.timeouts++
    throw error
  }finally{latency.record(Math.max(1,Math.round((performance.now()-begin)*1000)))}
}
async function identity(client,restart=false){
  const s=await api(client,'session')
  verify(client.cookie&&s.actor==='director'&&s.rev===1&&s.localScope,'missing local session')
  if(restart)verify(client.scope===s.localScope,'session changed on restart')
  client.scope=s.localScope
}
async function eventually(check,label,budget=7000){
  const deadline=Date.now()+budget
  do{
    const result=await check()
    if(result)return result
    await sleep(200)
  }while(Date.now()<deadline)
  counts.omissions++
  verify(false,label+' did not settle within '+budget+'ms','timeouts')
}
const read=async plan=>(await api(plan.client,'live')).jobs.find(j=>j.id===plan.id)
const command=async(plan,job,op,other={})=>
  (await api(plan.client,'live',{op,...stamp(job),...other})).jobs.find(j=>j.id===plan.id)
async function create(client,kind,input,key=randomUUID()){
  const payload={op:'create',key,input:{...base,...input}}
  const results=await Promise.all([api(client,'live',payload),api(client,'live',payload)])
  const id=results[0].createdId
  verify(/^[a-f0-9-]{36}$/.test(id)&&!plans.has(id)&&results[1].createdId===id,kind+' idempotency mismatch','duplicates')
  expected(results.filter(r=>r.replayed).length,1,kind+' replay')
  counts.replays++
  const plan={id,kind,client,label:client.name+'-'+kind,payload,versions:[],retries:[],expected:1}
  client.ids.add(id)
  plans.set(id,plan)
  return plan
}
async function settled(plan,total=plan.expected){
  return eventually(async()=>{
    const job=await read(plan)
    verify(job,plan.label+' disappeared','omissions')
    if(job.status!=='active'||(job.book?.checks??0)<total)return
    expected(job.book.checks,total,plan.label)
    const run=job.runs[0]
    verify(run&&!run.model&&run.evidence.length===1&&!run.evidence[0].url&&run.metrics.some(m=>m.unit==='%'),
      plan.label+' empty or nonlocal report','omissions')
    return job
  },plan.label)
}
async function saveFile(c,round){
  c.text=csv(c.name+'班'+round)
  const op=c.version?{op:'edit',version:c.version,confirmed:true}:{op:'new'}
  const {file}=await api(c,'studio/files',{...op,name,text:c.text})
  verify(file?.version&&file.version!==c.version,'missing new file version')
  c.version=file.version
}
async function checkFile(c){
  const job=await settled(c.file)
  const run=job.runs[0]
  verify(job.notes===''&&run.workVersion===c.version&&run.evidence[0].excerpt===c.text,
    c.file.label+' did not match current file')
  c.file.versions.push(c.version)
}
async function prepare(){
  await mkdir(join(dir,'.local','feeds'),{recursive:true,mode:0o700})
  await Promise.all(clients.map(c=>identity(c)))
  verify(clients[0].scope!==clients[1].scope,'tenants not isolated')
  const sharedKey=randomUUID()
  await Promise.all(clients.map(async c=>{
    await saveFile(c,0)
    const file={name,version:c.version,confirmed:true}
    ;[c.file,c.periodic,c.manual]=await Promise.all([
      create(c,'file',{workFile:file,onFileChange:true}),
      create(c,'periodic',{notes:csv(c.name+'周期'),everyMinutes:1},sharedKey),
      create(c,'manual',{notes:csv(c.name+'并发')})
    ])
    await Promise.all([checkFile(c),settled(c.manual),settled(c.periodic)])
  }))
  caseJob=await create(clients[1],'case',{notes:csv('异常班',90)})
  const proposed=await settled(caseJob)
  caseKey=proposed.book.cases.find(item=>item.state==='suggested')?.key
  verify(caseKey,'no real alert to track','omissions')
  start=Date.now()
  end=start+seconds*1000
  const accepted=await command(caseJob,proposed,'case',{key:caseKey,action:'accept',followAt:iso(end-5500)})
  verify(accepted.book.cases.some(item=>item.key===caseKey&&item.state==='tracking'),'case not accepted')
  caseJob.expected=2
  await failSource()
  expected(plans.size,8,'isolated duties')
}
async function failSource(){
  const input={...base,feed:true,reviewAt:iso(Date.now()-1000)}
  if(!feed){
    feed=await create(clients[0],'feed',input)
    feed.path=join(dir,'.local','feeds',feed.id+'.csv')
    feed.expected=0
  }else{
    await unlink(feed.path)
    await command(feed,await read(feed),'update',{input})
  }
  const failed=await eventually(async()=>{
    const j=await read(feed)
    if(j.status==='failed'&&j.reviewRecovery?.reviewAt===input.reviewAt)return j
  },'missing CSV failure')
  const r=failed.reviewRecovery
  verify(failed.error&&r.state==='scheduled'&&r.attempts===0&&failed.pendingDue?.at&&failed.nextAt===r.retryAt,
    'failed read did not leave a retry and an alert')
  expected(failed.book.checks,feed.expected,'failed read counted as evidence')
  pending={review:input.reviewAt,alert:failed.pendingDue.at,retry:Date.parse(r.retryAt),text:csv('恢复班'+feed.expected)}
  feed.retries.push(pending)
  await writeFile(feed.path,pending.text,{flag:'wx',mode:0o600})
}
async function recovered(){
  const job=await settled(feed,feed.expected+1)
  verify(job.reviewRecovery?.state==='recovered'&&job.reviewRecovery.attempts===1&&
    job.runs[0].reviewAt===pending.review&&job.pendingDue?.at===pending.alert&&
    job.runs[0].evidence[0].excerpt===pending.text&&Date.parse(job.runs[0].at)>=pending.retry,
    'source recovery lost the original receipt')
  feed.expected++
  counts.retries++
  pending=undefined
}

async function competingRuns(plan){
  const before=await read(plan)
  const body={op:'run',...stamp(before)}
  const result=await Promise.all([api(plan.client,'live',body,true),api(plan.client,'live',body,true)])
  expected(result.filter(Boolean).length,1,plan.label+' concurrent commands')
  second.kick()
  const after=await settled(plan,++plan.expected)
  verify(after.runs[0].receipt==='quiet'&&after.runs[0].evidence[0].excerpt===plan.payload.input.notes,
    plan.label+' duplicate alert or wrong evidence')
}
async function exercise(round){
  const paused=round%4===2?clients[Math.floor(round/4)%2]:undefined
  let frozen
  if(paused){
    frozen=await command(paused.file,await read(paused.file),'pause')
    verify(frozen.status==='paused'&&frozen.nextAt===null,'pause did not cancel scheduling')
  }
  const changed=Date.now()
  await Promise.all(clients.flatMap(c=>[saveFile(c,round),competingRuns(c.manual)]))
  await Promise.all(clients.map(async c=>{
    c.file.expected++
    if(c!==paused)await checkFile(c)
  }))
  if(paused){
    // Cross a complete 2.5s sampling interval. The other tenant must progress.
    await sleep(changed+3100-Date.now())
    if(round%40===2){
      // Fixed intervals drift relative to the workload over several hours.
      // Drain an imminent regular check before the planned clean restart.
      await eventually(async()=>{
        const regular=await Promise.all(clients.map(c=>read(c.periodic)))
        return regular.every(j=>j.status==='active'&&Date.parse(j.nextAt)>Date.now()+1200)
      },'restart drain')
      await restart()
      if(round===2)verify((await read(feed)).reviewRecovery?.state==='scheduled','pending retry lost on restart')
    }
    const unchanged=await read(paused.file)
    verify(unchanged.status==='paused'&&unchanged.rev===frozen.rev&&unchanged.book.checks===frozen.book.checks,
      'paused file was read','duplicates')
    await command(paused.file,unchanged,'resume')
    await checkFile(paused)
    counts.pauses++
  }
  if(round%8===5&&pending)await recovered()
  if(round%8===0&&seconds-round*15>=80)await failSource()
  counts.rounds++
}
async function verifyProjection(c){
  const [state,tasks]=await Promise.all([api(c,'live'),api(c,'runtime/tasks')])
  expected(state.jobs.length,c.ids.size,c.name+' duties')
  verify(state.jobs.every(job=>c.ids.has(job.id)),c.name+' foreign duty')
  const ids=tasks.items.filter(item=>item.source==='live').map(item=>item.id.slice(4))
  expected(new Set(ids).size,c.ids.size,c.name+' overview')
  verify(ids.every(id=>c.ids.has(id)),c.name+' foreign overview')
}
async function checkpoint(event){
  await Promise.all(clients.map(verifyProjection))
  const snapshot=await ledgerSnapshot(db.pool)
  emit(event,{elapsedSec:Math.floor((Date.now()-start)/1000),...counts,...snapshot,...metrics()})
}
function metrics(){
  const mb=n=>Math.round(n/1048576*10)/10
  const ms=n=>Math.round(n/1000*100)/100
  const memory=process.memoryUsage(),usage=process.cpuUsage(cpu)
  return {
    http:{count:latency.count,p50Ms:ms(latency.percentile(50)),p95Ms:ms(latency.percentile(95)),maxMs:ms(latency.max)},
    node:{rssMiB:mb(memory.rss),initialRssMiB:mb(rssStart),peakRssMiB:mb(process.resourceUsage().maxRSS*1024),
      heapMiB:mb(memory.heapUsed),cpuSeconds:Math.round((usage.user+usage.system)/10000)/100,
      loopP95Ms:ms(loop.percentile(95)/1000),loopMaxMs:ms(loop.max/1000),resources:process.getActiveResourcesInfo().length}
  }
}
async function finishPeriodic(c){
  // Start draining only after the requested duration. Let an imminent slot
  // finish, so pausing cannot hide a missed check or race a valid claim.
  const plan=c.periodic
  const job=await eventually(async()=>{
    const item=await read(plan)
    if(item.status==='active'&&Date.parse(item.nextAt)>Date.now()+2000)return item
  },plan.label+' drain',9000)
  const count=job.book.checks
  const elapsed=Date.now()-Date.parse(job.createdAt)
  verify(count>=Math.max(2,1+Math.floor(elapsed/66_000)),plan.label+' periodic cadence stalled','omissions')
  verify(count<=1+Math.floor((elapsed+1000)/60_000),plan.label+' extra checks','duplicates')
  plan.expected=count
  verify((await command(plan,job,'pause')).status==='paused',plan.label+' did not pause')
}
async function finalize(){
  if(pending)await recovered()
  await Promise.all(clients.map(finishPeriodic))
  const due=await settled(caseJob)
  const item=due.book.cases.find(entry=>entry.key===caseKey)
  verify(item?.state==='tracking'&&item.reminded&&due.pendingDue&&due.runs[0].receipt==='notice'&&
    Date.parse(due.runs[0].at)>=Date.parse(item.followAt),'case reminder missing or early','omissions')
  const receipt='合成凭证-'+randomUUID()
  await command(caseJob,due,'case',{action:'close',key:caseKey,receipt})
  await restart()
  await sleep(1400)
  const saved=await read(caseJob)
  verify(!saved.pendingDue&&saved.book.cases.some(c=>c.key===caseKey&&c.state==='closed'&&c.receipt===receipt),
    'closure receipt did not survive restart','omissions')
  const badges=await api(feed.client,'live/badges')
  expected(badges.filter(b=>b.id===feed.id&&b.at===feed.retries.at(-1).alert).length,1,'recovery badge')
  for(const c of clients){
    const replay=await api(c,'live',c.periodic.payload)
    verify(replay.replayed&&replay.createdId===c.periodic.id&&replay.jobs.find(j=>j.id===c.periodic.id)?.status==='paused',
      'replay changed the paused duty','duplicates')
    counts.replays++
    await verifyProjection(c)
  }
  const report=await reconcile(db.pool,plans,verify)
  expected(counts.rounds,planned,'workload rounds')
  expected(counts.relocations,values.relocate?counts.restarts:0,'port changes')
  expected(counts.conflicts,2*planned,'concurrency conflicts')
  expected(counts.pauses,Math.floor((planned+2)/4),'pause / resume pairs')
  expected(counts.retries,1+Math.floor((seconds-80)/120),'scheduled recoveries')
  expected(report.failures,counts.retries,'planned source failures')
  const snapshot=await ledgerSnapshot(db.pool)
  expected(snapshot.claims,snapshot.reports+snapshot.failures,'unpaired claims')
  verify(snapshot.reports>0&&counts.restarts>=2&&latency.count>0,'no verified workload','omissions')
  return {elapsedSec:Math.floor((Date.now()-start)/1000),...counts,...snapshot,...report,...metrics(),closureVerified:true}
}

let result
try{
  loop.enable()
  emit('start',{seconds,planned,tenants:2,relocate:values.relocate,node:process.version})
  await boot()
  stage='prepare'
  await prepare()
  await checkpoint('ready')
  for(let round=1;round<=planned;round++){
    stage='round '+round
    const scheduled=start+15_000*round
    await sleep(scheduled-Date.now())
    verify(Date.now()-scheduled<=5000,'missed workload interval','timeouts')
    await exercise(round)
    if(round%2===0)await checkpoint('progress')
  }
  stage='drain'
  await sleep(end-Date.now())
  verify(Date.now()-end<=6000,'missed end of observation window','timeouts')
  result=await finalize()
}catch(error){
  emit('fail',{stage,...counts,...metrics(),reason:error.message})
  process.exitCode=1
}finally{
  loop.disable()
  try{await shutdown()}finally{process.chdir(previous)}
  await rm(dir,{recursive:true,maxRetries:3})
}
if(result)emit('pass',result)
