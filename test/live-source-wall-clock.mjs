// An actual timeout and one full public patrol interval. Use synthetic HTTP
// bodies and a private PostgreSQL cluster. No forced ready_at, mock time or
// second manual check after restart.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {openSource,sourceRoot} from './fixtures/live-http-source.ts'
import {initSchema} from '../server/store.ts'
import {applyLive,initLiveStore,readLive} from '../server/live/store.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {startLiveRuntime} from '../server/live/runtime.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-http-clock-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {localRoot,openCluster}=await import('../server/postgres.ts')
assert.equal(localRoot,dir)
const http=await openSource()
const operator=()=>({tenant:randomUUID(),actor:'director',rev:1})
const a=operator(),b=operator()
let db,worker
const investigate=(job,signal)=>investigateLive(job,signal,http.network)
const start=async()=>{
  db=await openCluster()
  await initSchema(db.pool)
  await initLiveStore(db.pool)
  worker=startLiveRuntime(db.pool,investigate)
}
const stop=async()=>{
  await worker?.close()
  worker=undefined
  await db?.stop()
  db=undefined
}
const current=async session=>(await readLive(db.pool,session)).jobs[0]
async function until(session,predicate,ms=5000){
  const end=Date.now()+ms
  while(Date.now()<end){
    const job=await current(session)
    if(predicate(job))return job
    await wait(50)
  }
  const job=await current(session)
  assert.fail('未按时完成 · '+job?.status+' · '+job?.error)
}
async function command(session,cmd){
  await applyLive(db.pool,session,cmd)
  worker.kick()
}
const input=(paths,everyMinutes=1)=>({goal:'跟踪产线良品率低于95%',notes:'',query:'',urls:paths.map(p=>sourceRoot+p),everyMinutes})
const data=value=>({body:'产线,良品率\nA12,98%\nA12,'+value+'%'})
const watched=()=>http.hits.filter(path=>path==='/watched').length
try{
  await start()
  await db.pool.query('INSERT INTO sessions(id) VALUES($1),($2)',[a.tenant,b.tenant])
  http.replies.set('/watched',data(91))
  http.replies.set('/other',data(99))
  http.replies.set('/quick',data(97))
  await command(a,{op:'create',input:input(['/watched','/other'])})
  const first=await until(a,j=>j.status==='active')
  assert.equal(first.runs[0].metrics[0].value,91)
  assert.ok(first.runs[0].attention)
  await command(a,{op:'approve',id:first.id,rev:first.rev})
  const stable=await until(a,j=>j.status==='active'&&j.runs.length===2)
  assert.equal(stable.runs[0].reused,true)
  assert.equal(stable.runs[0].receipt,'quiet')
  assert.deepEqual(stable.runs[0].attention,first.runs[0].attention)
  assert.equal(watched(),2)

  http.replies.set('/watched',{body:'',status:503})
  await command(a,{op:'run',id:stable.id,rev:stable.rev})
  const retry=await until(a,j=>j.status==='failed')
  assert.match(retry.error,/指定来源 1.*503/)
  assert.deepEqual(retry.runs,stable.runs)
  assert.equal(retry.approved,stable.approved)
  assert.equal(watched(),3)
  console.log('PASS 失败回执给出 HTTP 503。另一张表的 99% 未替代 91% 异常，已批准的工具和报告均保留。')

  http.replies.set('/watched',{...data(100),stall:true})
  const started=Date.now()
  await command(a,{op:'run',id:retry.id,rev:retry.rev})
  await until(a,j=>j.status==='running'&&watched()===4)
  const quick=Date.now()
  await command(b,{op:'create',input:input(['/quick'],60)})
  const done=await until(b,j=>j.status==='active')
  assert.equal(done.runs[0].metrics[0].value,97)
  assert.equal((await current(a)).status,'running')
  const latency=Date.now()-quick
  const failed=await until(a,j=>j.status==='failed'&&http.closed.includes('/watched'),14000)
  const timeout=Date.now()-started
  assert.match(failed.error,/超时/)
  assert.ok(timeout>=9800&&timeout<15000)
  assert.deepEqual(failed.runs,stable.runs)
  assert.equal(failed.approved,stable.approved)
  assert.equal(watched(),4)
  assert.equal(failed.nextAt,failed.periodAt)
  const due=Date.parse(failed.nextAt)
  assert.ok(due-Date.now()>55_000)
  console.log('PASS 慢源在',timeout,'ms 后断开。并发的另一工作区用时',latency,'ms。下一次原定复查',failed.nextAt)

  await stop()
  http.replies.set('/watched',data(96))
  await start()
  assert.deepEqual(await current(a),failed)
  assert.ok(due-Date.now()>0)
  await wait(Math.max(0,due-Date.now()-600))
  assert.equal(watched(),4,'未到授权的下一周期，不应发起额外重试')
  const recovered=await until(a,j=>j.status==='active'&&j.runs.length===3,6000)
  const report=recovered.runs[0]
  const delay=Date.parse(report.at)-due
  assert.ok(delay>=0&&delay<5000)
  assert.equal(report.evidence[0].url,sourceRoot+'/watched')
  assert.deepEqual(report.metrics.map(m=>[m.previous,m.value]),[[91,96]])
  assert.match(report.summary,/已回到设定范围/)
  assert.equal(report.reused,true)
  assert.equal(report.receipt,'notice')
  assert.equal(recovered.error,undefined)
  await wait(1250)
  assert.equal(watched(),5)
  assert.equal(http.hits.filter(path=>path==='/other').length,5)
  assert.equal(http.hits.filter(path=>path==='/quick').length,1)
  assert.deepEqual(await current(a),recovered)
  assert.deepEqual(await current(b),done)
  console.log('PASS PostgreSQL 和后台重启后原计划自动复查，延迟',delay,'ms，91% → 96%，发出一次恢复回执，无额外读取。')
}finally{
  await stop()
  await http.close()
  await rm(dir,{recursive:true,maxRetries:3})
}
