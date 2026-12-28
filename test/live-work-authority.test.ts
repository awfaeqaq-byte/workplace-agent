import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,beforeEach,test} from 'node:test'
import type {Pool} from 'pg'
import type {LiveInput,LiveJob} from '../shared/live.ts'
import {initSchema,type Context} from '../server/store.ts'
import {initTeams} from '../server/team/session.ts'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'
import {initBridge} from '../server/bridge/store.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {applyLive,claimLive,finishLive,initLiveStore,readLive,refreshWorkFiles,renewLive,type Claim} from '../server/live/store.ts'
import {crossDeadline} from './fixtures/live-deadline.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-work-authority-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const owner:Context={tenant:'team-'+randomUUID(),actor:'lin',device:randomUUID(),rev:1}
const spare:Context={...owner,device:randomUUID()}
const name='生产记录.csv'
const csv='机台,停机分钟\nA01,8\nA02,12'
let db:Awaited<ReturnType<typeof openCluster>>,pool:Pool
const current=async()=>(await readLive(pool,spare)).jobs[0]
const stamp=({id,rev}:LiveJob)=>({id,rev})
const read=(task:Claim)=>investigateLive({...task.job,notes:task.work!.text},new AbortController().signal)
async function claim(){
  const result=await claimLive(pool,30_000)
  assert.ok(result?.work&&result.grant)
  return result
}
async function create(){
  const files=new WorkFiles(pool,owner)
  const [file]=await files.put(name,Buffer.from(csv))
  const input:LiveInput={goal:'跟踪机台停机表现',workFile:{name,version:file.version,confirmed:true},
    notes:'',query:'',urls:[],onFileChange:true,everyMinutes:60}
  const command={op:'create' as const,key:randomUUID(),input}
  const {jobs:[job]}=await applyLive(pool,owner,command)
  return {job,command,input,files,file}
}
async function paused(){
  const job=await current()
  assert.ok(job.status==='paused'&&job.bindingLost&&!job.nextAt)
  assert.equal((await pool.query('SELECT work_binding FROM live_jobs WHERE id=$1',[job.id])).rows[0].work_binding,null)
  assert.equal(await claimLive(pool,30_000),null)
  return job
}
async function reauthorize(input:LiveInput){
  const lost=await paused()
  await assert.rejects(applyLive(pool,spare,{op:'resume',...stamp(lost)}),{statusCode:409})
  const edit={op:'update' as const,...stamp(lost),input}
  const {jobs:[renewed]}=await applyLive(pool,spare,edit)
  assert.equal(renewed.status,'paused')
  assert.ok(!renewed.bindingLost)
  await assert.rejects(applyLive(pool,spare,edit),{statusCode:409})
  await applyLive(pool,spare,{op:'resume',...stamp(renewed)})
  const task=await claim()
  assert.equal(task.grant?.owner.device,spare.device)
  assert.equal(task.work?.text,csv)
  return task
}

before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  assert.equal(db.reused,false)
  pool=db.pool
  await initSchema(pool)
  await initTeams(pool)
  await initWorkFiles(pool)
  await initLiveStore(pool)
  await initBridge(pool)
})
beforeEach(async()=>{
  await pool.query('DELETE FROM sessions WHERE id=$1',[owner.tenant])
  await pool.query("INSERT INTO sessions(id,actor) VALUES($1,'team')",[owner.tenant])
  await pool.query("INSERT INTO team_spaces(tenant,name,owner_actor) VALUES($1,'文件核查','lin')",[owner.tenant])
  for(const s of [owner,spare]){
    const {rows:[row]}=await pool.query(`INSERT INTO team_devices(id,tenant,actor,label,secure)
      VALUES($1,$2,'lin','销售设备',false) RETURNING rev`,[s.device,s.tenant])
    s.rev=row.rev
  }
})
after(async()=>{
  await db?.stop()
  await rm(dir,{recursive:true,maxRetries:3})
})

test('工作文件 · 领取等文件锁期间设备到期，不交付内容，重放同一创建命令不能授予新设备',async()=>{
  const {command,input}=await create()
  const task=await crossDeadline(pool,['device',owner.device!],['file',name],async lock=>{
    await lock()
    return claimLive(pool,30_000)
  })
  assert.ok(!task,'原授权已到期，不应向工具交付文件')
  const lost=await paused()
  const retry=await applyLive(pool,spare,command)
  assert.ok(retry.replayed&&retry.createdId===lost.id)
  assert.deepEqual(await paused(),lost)
  const fresh=await reauthorize(input)
  assert.ok(await finishLive(pool,fresh,{result:await read(fresh)}))
  assert.equal((await current()).book?.checks,1)
})

test('工作文件 · 续租等职责锁期间设备到期，不延长旧租约',async()=>{
  await create()
  const old=await claim()
  const ready=async()=>(await pool.query('SELECT ready_at::text AS at FROM live_jobs WHERE id=$1',[old.job.id])).rows[0].at
  const before=await ready()
  const extended=await crossDeadline(pool,['device',owner.device!],['job',old.job.id],async lock=>{
    await lock()
    return renewLive(pool,old,60_000)
  })
  assert.equal(extended,false)
  assert.equal(await ready(),before)
  assert.equal(await refreshWorkFiles(pool),1)
  assert.equal((await paused()).runs.length,0)
})

test('工作文件 · 变更扫描等锁时原授权到期，立即停读，不再唤醒',async()=>{
  const {file,files}=await create()
  const initial=await claim()
  assert.ok(await finishLive(pool,initial,{result:await read(initial)}))
  await files.update(name,file.version,Buffer.from(csv+'\nA03,77'))
  const changes=await crossDeadline(pool,['device',owner.device!],['file',name],async lock=>{
    await lock()
    return refreshWorkFiles(pool)
  })
  assert.equal(changes,1)
  const lost=await paused()
  assert.equal(lost.fileCheckAt,undefined)
  assert.equal(lost.book?.checks,1)
})

for(const target of ['文件','回调'] as const){
  test('工作文件 · 交付等'+target+'锁期间原设备到期，拒绝迟到的报告和回执，重新授权后只执行一次',async()=>{
    const {input}=await create()
    const old=await claim(),result=await read(old)
    await pool.query(`INSERT INTO bridge_events(tenant,scope,job,target,event,version,state,claimed_rev)
      VALUES($1,$2,$3,'line-1','event-1',1,'updated',1)`,[owner.tenant,old.scope,old.job.id])
    const processed=async()=>(await pool.query('SELECT processed FROM bridge_events WHERE job=$1',[old.job.id])).rows[0].processed
    const accepted=await crossDeadline(pool,['device',owner.device!],target==='文件'?['file',name]:['event',old.job.id],async lock=>{
      await lock()
      return finishLive(pool,old,{result})
    })
    assert.equal(accepted,false)
    assert.equal(await processed(),false)
    assert.equal((await pool.query('SELECT 1 FROM bridge_audit')).rowCount,0)
    await refreshWorkFiles(pool)
    assert.equal((await paused()).runs.length,0)
    const fresh=await reauthorize(input)
    assert.equal(await finishLive(pool,old,{result}),false)
    assert.equal(await finishLive(pool,fresh,{result:await read(fresh)}),true)
    assert.equal(await processed(),true)
    assert.equal((await pool.query('SELECT 1 FROM bridge_audit')).rowCount,1)
    assert.equal((await current()).book?.checks,1)
  })
}

test('工作文件 · 设备仍有效但等文件锁时租约过期，只有接管的调查可交付',async()=>{
  await create()
  const old=await claim(),result=await read(old)
  const accepted=await crossDeadline(pool,['job',old.job.id],['file',name],async lock=>{
    await lock()
    return finishLive(pool,old,{result})
  })
  assert.equal(accepted,false)
  assert.deepEqual(await current(),old.job)
  const fresh=await claim()
  assert.ok(fresh.job.rev>old.job.rev)
  assert.equal(await finishLive(pool,old,{result}),false)
  assert.ok(await finishLive(pool,fresh,{result:await read(fresh)}))
  assert.equal((await current()).book?.checks,1)
})

test('工作文件 · 同岗在线设备再次确认同一版本，旧任务与重放请求均不能夺回授权',async()=>{
  const {input,command}=await create()
  const replay=await applyLive(pool,spare,command)
  assert.ok(replay.replayed)
  const first=await claim()
  assert.equal(first.grant?.owner.device,owner.device)
  const previous=await read(first)
  const edit=()=>applyLive(pool,spare,{op:'update',...stamp(first.job),input})
  const attempts=await Promise.allSettled([edit(),edit()])
  assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1)
  assert.equal(attempts.find(a=>a.status==='rejected')?.reason.statusCode,409)
  assert.ok((await applyLive(pool,owner,command)).replayed)
  const replacement=await claim()
  assert.equal(replacement.grant?.owner.device,spare.device)
  assert.equal(replacement.work?.version,first.work?.version)
  assert.equal(await renewLive(pool,first,60_000),false)
  assert.equal(await finishLive(pool,first,{result:previous}),false)
  await pool.query('UPDATE team_devices SET expires_at=clock_timestamp() WHERE id=$1',[owner.device])
  assert.equal(await refreshWorkFiles(pool),0)
  assert.equal(await renewLive(pool,replacement,30_000),true)
  assert.ok(await finishLive(pool,replacement,{result:await read(replacement)}))
  assert.equal((await current()).book?.checks,1)
})
