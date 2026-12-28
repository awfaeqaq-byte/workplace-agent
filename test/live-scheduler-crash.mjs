// Hard process loss after a real read, before delivery. Takes one 30s lease.
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {on,once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {initSchema} from '../server/store.ts'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'
import {applyLive,initLiveStore,readLive} from '../server/live/store.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {startLiveRuntime} from '../server/live/runtime.ts'

if(process.argv[2]==='lease-holder'){
  assert.ok(process.connected&&process.send)
  const {connection,localRoot}=await import('../server/postgres.ts')
  assert.match(basename(localRoot),/^nexus-scheduler-crash-[a-z0-9]{6}$/i)
  const pool=new pg.Pool(await connection())
  process.once('disconnect',()=>process.exit(1))
  startLiveRuntime(pool,async(job,signal)=>{
    const report=await investigateLive(job,signal)
    process.send({id:job.id,rev:job.rev,evidence:report.evidence.length})
    return new Promise(()=>{}) // Parent kills this process without runtime.close().
  })
}else await verifyCrash()

async function verifyCrash(){
  const dir=await mkdtemp(join(tmpdir(),'nexus-scheduler-crash-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir)
  let db=await openCluster()
  const workers=[]
  try{
    const session={tenant:randomUUID(),actor:'director',rev:1}
    await initSchema(db.pool)
    await initWorkFiles(db.pool)
    await initLiveStore(db.pool)
    await db.pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
    const files=new WorkFiles(db.pool,session)
    const [file]=await files.put('产线.csv',Buffer.from('设备,停机分钟\nA01,12\nA01,10'))
    const input={goal:'核对设备停机分钟',notes:'',urls:[],query:'',everyMinutes:60,
      reviewAt:new Date(Date.now()+10_000).toISOString(),workFile:{name:file.name,version:file.version,confirmed:true}}
    const create=async()=> (await applyLive(db.pool,session,{op:'create',input,key:randomUUID()})).createdId
    const id=await create(),pausedId=await create()
    const job=async key=>(await readLive(db.pool,session)).jobs.find(j=>j.id===key)
    const child=fork(import.meta.filename,['lease-holder'])
    const exited=once(child,'exit')
    const held=new Map()
    try{
      for await(const [message] of on(child,'message',{signal:AbortSignal.timeout(9000),close:['exit']})){
        assert.ok(message.evidence)
        held.set(message.id,message.rev)
        if(held.size===2)break
      }
    }finally{
      child.kill('SIGKILL')
      await exited
    }
    assert.equal(held.size,2)
    const unfinished=await job(id)
    assert.equal(unfinished.status,'running')
    assert.equal(unfinished.rev,held.get(id))
    assert.equal(unfinished.runs.length,0)
    const lease=(await db.pool.query('SELECT ready_at FROM live_jobs WHERE id=$1',[id])).rows[0].ready_at.getTime()
    await applyLive(db.pool,session,{op:'pause',id:pausedId,rev:held.get(pausedId)})
    const latest='设备,停机分钟\nB02,8\nB02,6'
    const [version]=await files.update(file.name,file.version,Buffer.from(latest))
    await db.stop()
    db=await openCluster()
    await initLiveStore(db.pool)
    assert.ok(lease-Date.now()>10_000)
    assert.deepEqual(await job(id),unfinished)
    const starts=[]
    const investigate=async(j,signal)=>{
      starts.push({id:j.id,at:Date.now()})
      return investigateLive(j,signal)
    }
    workers.push(startLiveRuntime(db.pool,investigate),startLiveRuntime(db.pool,investigate))
    console.log('已强制结束取证进程并重启临时数据库，等待原租约自然过期。')
    await wait(lease-Date.now()+3000)
    assert.equal(starts.length,1)
    assert.equal(starts[0].id,id)
    assert.ok(starts[0].at>=lease)
    const recovered=await job(id)
    assert.equal(recovered.status,'active')
    assert.equal(recovered.runs.length,1)
    assert.equal(recovered.runs[0].workVersion,version.version)
    assert.equal(recovered.runs[0].evidence[0].excerpt,latest)
    assert.equal(recovered.reviewedAt,input.reviewAt)
    assert.equal(recovered.runs[0].receipt,'notice')
    const paused=await job(pausedId)
    assert.equal(paused.status,'paused')
    assert.equal(paused.runs.length,0)
    console.log('PASS 租约到期后',starts[0].at-lease,'ms 接管，只读取一次新文件，另一项仍暂停。')
    await applyLive(db.pool,session,{op:'resume',id:pausedId,rev:paused.rev})
    workers.forEach(w=>w.kick())
    for(let i=0;i<100&&(await job(pausedId)).status!=='active';i++)await wait(30)
    const resumed=await job(pausedId)
    assert.equal(resumed.runs.length,1)
    assert.equal(resumed.runs[0].workVersion,version.version)
    assert.deepEqual(starts.map(s=>s.id),[id,pausedId])
    assert.deepEqual(await job(id),recovered)
    console.log('PASS 本人恢复后才复查暂停项。已交付的第一项没有重复执行。')
  }finally{
    await Promise.all(workers.map(w=>w.close()))
    await db.stop()
    await rm(dir,{recursive:true,maxRetries:3})
  }
}
