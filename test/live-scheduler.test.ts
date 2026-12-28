import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,beforeEach,test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {Pool} from 'pg'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'
import {initBridge} from '../server/bridge/store.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {startLiveRuntime} from '../server/live/runtime.ts'
import {applyLive,claimLive,finishLive,initLiveStore,readLive,renewLive} from '../server/live/store.ts'
import {initSchema,type Context} from '../server/store.ts'
import {crossDeadline} from './fixtures/live-deadline.ts'
import type {LiveInput} from '../shared/live.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-scheduler-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
let db:Awaited<ReturnType<typeof openCluster>>,pool:Pool
const session:Context={tenant:randomUUID(),actor:'director',rev:1}
const input:LiveInput={goal:'核对生产线停机分钟',urls:[],query:'',everyMinutes:60,
  notes:'设备,停机分钟\nA01,15\nA01,12\nA01,13\nA01,10'}
const create=(data=input)=>applyLive(pool,session,{op:'create',input:data})
const current=async()=>(await readLive(pool,session)).jobs[0]
async function claim(leaseMs=30_000){
  const task=await claimLive(pool,leaseMs)
  assert.ok(task)
  return task
}

before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  pool=db.pool
  await initSchema(pool)
  await initWorkFiles(pool)
  await initLiveStore(pool)
  await initBridge(pool)
})
beforeEach(async()=>{
  await pool.query('DELETE FROM sessions')
  await pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
})
after(async()=>{
  if(db)await db.stop()
  await rm(dir,{recursive:true,maxRetries:3})
})

function crossExpiry(id:string,target:'job'|'event',attempt:()=>Promise<boolean>){
  return crossDeadline(pool,['job',id],[target,id],async lock=>{
    await lock()
    return attempt()
  })
}

for(const op of ['续期','交付'] as const){
  test('租约 · 等待职责行锁时过期，旧调查不能'+op+'，新调查仍可领取',async()=>{
    await create()
    const old=await claim()
    const result=await investigateLive(old.job,new AbortController().signal)
    const accepted=await crossExpiry(old.job.id,'job',()=>op==='续期'?
      renewLive(pool,old,30_000):finishLive(pool,old,{result}))
    assert.equal(accepted,false)
    assert.deepEqual(await current(),old.job)
    const next=await claim()
    assert.ok(next.job.rev>old.job.rev)
    assert.equal(await renewLive(pool,old,30_000),false)
    assert.equal(await finishLive(pool,old,{result}),false)
    assert.ok(await renewLive(pool,next,30_000))
    assert.ok(await finishLive(pool,next,{result:await investigateLive(next.job,new AbortController().signal)}))
    assert.equal((await current()).runs.length,1)
  })
}

test('租约 · 交付中等待回调行锁时过期，回调、审计和报告应一起回滚，接管后只处理一次',async()=>{
  await create()
  const old=await claim()
  const id=old.job.id
  await pool.query(`INSERT INTO bridge_events(tenant,scope,job,target,event,version,state,claimed_rev)
    VALUES($1,$2,$3,'line-1','event-1',1,'updated',1)`,[session.tenant,old.scope,id])
  const result=await investigateLive(old.job,new AbortController().signal)
  const accepted=await crossExpiry(id,'event',()=>finishLive(pool,old,{result}))
  assert.equal(accepted,false)
  assert.deepEqual(await current(),old.job)
  assert.deepEqual((await pool.query('SELECT processed FROM bridge_events')).rows,[{processed:false}])
  assert.equal((await pool.query('SELECT 1 FROM bridge_audit')).rowCount,0)
  const next=await claim()
  assert.ok(await finishLive(pool,next,{result:await investigateLive(next.job,new AbortController().signal)}))
  assert.deepEqual((await pool.query('SELECT processed FROM bridge_events')).rows,[{processed:true}])
  assert.equal((await pool.query('SELECT 1 FROM bridge_audit')).rowCount,1)
  assert.equal((await current()).runs.length,1)
  assert.equal(await claimLive(pool,30_000),null)
})

const weekly=(slot:number):LiveInput=>{
  const local=new Date(slot+345*60_000)
  const calendar={timeZone:'Asia/Kathmandu',at:local.toISOString().slice(11,16),weekdays:[local.getUTCDay()||7]}
  return {...input,everyMinutes:1440,calendar}
}
for(const scenario of ['首次调查','手动成功','手动失败']){
  test('日历 · '+scenario+'在途跨过每周约定，补查一次后回到下一周',async t=>{
    // Move only this test's Date over the current minute. PostgreSQL still
    // runs in real time, so the lease also covers the simulated minute.
    const slot=Math.floor(Date.now()/60_000)*60_000
    t.mock.timers.enable({apis:['Date'],now:slot-4000})
    await create(weekly(slot))
    const signal=new AbortController().signal
    if(scenario!=='首次调查'){
      const first=await claim(120_000)
      assert.ok(await finishLive(pool,first,{result:await investigateLive(first.job,signal)}))
      const active=await current()
      assert.equal(active.nextAt,new Date(slot).toISOString())
      await applyLive(pool,session,{op:'run',id:active.id,rev:active.rev})
    }
    t.mock.timers.setTime(slot-1000)
    const early=await claim(120_000)
    const result=await investigateLive(early.job,signal)
    t.mock.timers.setTime(slot)
    assert.ok(await finishLive(pool,early,scenario==='手动失败'?{error:'读取中断'}:{result}))
    const owed=await current()
    assert.equal(owed.nextAt,new Date(slot).toISOString())
    const check=await claim(120_000)
    assert.ok(await finishLive(pool,check,{result:await investigateLive(check.job,signal)}))
    const done=await current()
    assert.equal(done.runs.length,scenario==='手动成功'?3:2)
    assert.equal(done.nextAt,new Date(slot+7*86_400_000).toISOString())
    assert.equal(done.periodAt,done.nextAt)
    assert.equal(await claimLive(pool,30_000),null)
  })
}

test('日历 · 调查中工作文件改版，保留文件冷却时间，周计划到点可先查最新版本',async t=>{
  const slot=Math.floor(Date.now()/60_000)*60_000
  t.mock.timers.enable({apis:['Date'],now:slot-2000})
  const files=new WorkFiles(pool,session)
  const [file]=await files.put('停机.csv',Buffer.from(input.notes))
  await create({...weekly(slot),notes:'',onFileChange:true,workFile:{name:file.name,version:file.version,confirmed:true}})
  const old=await claim(120_000)
  const signal=new AbortController().signal
  const result=await investigateLive({...old.job,notes:old.work!.text},signal)
  const [updated]=await files.update(file.name,file.version,Buffer.from(input.notes+'\nA01,9'))
  t.mock.timers.setTime(slot)
  assert.equal(await finishLive(pool,old,{result}),false)
  const waiting=await current()
  assert.equal(waiting.runs.length,0)
  assert.equal(waiting.fileCheckAt,new Date(old.startedAt+10_000).toISOString())
  assert.equal(waiting.nextAt,new Date(slot).toISOString())
  const next=await claim(120_000)
  assert.ok(await finishLive(pool,next,{result:await investigateLive({...next.job,notes:next.work!.text},signal)}))
  const done=await current()
  assert.equal(done.runs.length,1)
  assert.equal(done.runs[0].workVersion,updated.version)
  assert.equal(done.nextAt,new Date(slot+7*86_400_000).toISOString())
})

test('领取 · 队首一批授权文件已经移除，另一工作区先领取，余下失效授权也要全部暂停',async()=>{
  const files=new WorkFiles(pool,session)
  const [file]=await files.put('旧设备表.csv',Buffer.from(input.notes))
  for(let i=0;i<4;i++)await create({...input,notes:'',workFile:{name:file.name,version:file.version,confirmed:true}})
  await files.remove(file.name,file.version)
  await pool.query("UPDATE live_jobs SET ready_at=clock_timestamp()-interval '1 minute' WHERE work_binding IS NOT NULL")
  const other={...session,tenant:randomUUID()}
  await pool.query('INSERT INTO sessions(id) VALUES($1)',[other.tenant])
  const [ready]=(await applyLive(pool,other,{op:'create',input})).jobs
  const task=await claim()
  assert.equal(task.tenant,other.tenant)
  assert.equal(task.job.id,ready.id)
  assert.equal((await readLive(pool,session)).jobs.filter(j=>j.status==='paused'&&j.bindingLost).length,1,
    '第一项授权失效后，其他工作区应先获得一次机会')
  assert.ok(await finishLive(pool,task,{result:await investigateLive(task.job,new AbortController().signal)}))
  assert.equal(await claimLive(pool,30_000),null,'剩下的无效授权全部暂停且不会被执行')
  const paused=(await readLive(pool,session)).jobs
  assert.equal(paused.length,4)
  assert.ok(paused.every(j=>j.status==='paused'&&j.bindingLost&&j.nextAt===null&&!j.runs.length))
  assert.equal((await readLive(pool,other)).jobs[0].runs.length,1)
  assert.equal(await claimLive(pool,30_000),null)
})

test('领取 · 空闲轮询通过到期索引排除未来职责，不逐行读取排期',async()=>{
  await pool.query(`INSERT INTO live_jobs(id,tenant,scope,ready_at,body)
    SELECT gen_random_uuid(),$1,'live-director',now()+(i+600)*interval '1 second','{"status":"active"}'::jsonb
    FROM generate_series(1,5000) i`,[session.tenant])
  await pool.query('ANALYZE live_jobs')
  // Count tuples instead of timing a noisy CI host. This disposable cluster
  // has no running workers. Flush this connection's counters before sampling.
  const reads=async()=>{
    await pool.query('SELECT pg_stat_force_next_flush()')
    const {rows:[row]}=await pool.query(`SELECT seq_tup_read+idx_tup_fetch AS reads
      FROM pg_stat_user_tables WHERE relid='live_jobs'::regclass`)
    return Number(row.reads)
  }
  const before=await reads()
  assert.equal(await claimLive(pool,30_000),null)
  const visited=await reads()-before
  assert.ok(visited<100,'只检查是否有到期任务却读取了 '+visited+' 条职责')
})

for(const change of ['换版','删除']){
  test('关停 · 读取中的文件'+change+'，不误记补查失败，重启时重新核实授权和版本',async()=>{
    const files=new WorkFiles(pool,session)
    const [file]=await files.put('设备表.csv',Buffer.from(input.notes))
    const reviewAt=new Date(Date.now()-1000).toISOString()
    await create({...input,notes:'',reviewAt,workFile:{name:file.name,version:file.version,confirmed:true}})
    const reads:string[]=[]
    const runtime=startLiveRuntime(pool,async(job,signal)=>{
      reads.push(job.notes)
      await wait(10_000,undefined,{signal})
      return investigateLive(job,signal)
    })
    const updated='设备,停机分钟\nB02,5\nB02,7\nB02,9'
    try{
      for(let i=0;i<100&&!reads.length;i++)await wait(20)
      assert.deepEqual(reads,[input.notes])
      if(change==='换版')await files.update(file.name,file.version,Buffer.from(updated))
      else await files.remove(file.name,file.version)
    }finally{await runtime.close()}
    const stopped=await current()
    assert.equal(stopped.status,change==='换版'?'queued':'paused')
    assert.equal(stopped.runs.length,0)
    assert.equal(stopped.reviewRecovery,undefined)
    assert.equal(stopped.reviewedAt,undefined)
    assert.equal(stopped.pendingDue,undefined)
    assert.equal(stopped.book,undefined)
    await db.stop()
    db=await openCluster()
    pool=db.pool
    await initLiveStore(pool)
    const restarted=startLiveRuntime(pool,async(job,signal)=>{
      reads.push(job.notes)
      return investigateLive(job,signal)
    })
    try{
      for(let i=0;i<100&&(await current()).status==='queued';i++)await wait(20)
      for(let i=0;i<100&&(await current()).status==='running';i++)await wait(20)
    }finally{await restarted.close()}
    const final=await current()
    if(change==='删除'){
      assert.deepEqual(final,stopped)
      assert.ok(final.bindingLost)
      assert.deepEqual(reads,[input.notes])
    }else{
      assert.deepEqual(reads,[input.notes,updated])
      assert.equal(final.status,'active')
      assert.equal(final.runs.length,1)
      assert.equal(final.runs[0].evidence[0].excerpt,updated)
      assert.equal(final.reviewedAt,reviewAt)
      assert.equal(final.reviewRecovery,undefined)
      assert.equal(final.book?.checks,1)
      assert.equal(final.notes,'')
    }
  })
}
