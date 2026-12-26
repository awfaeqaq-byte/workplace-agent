import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {initSchema,type Context} from '../server/store.ts'
import {initTeams} from '../server/team/session.ts'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'
import type {LiveInput,LiveRun} from '../shared/live.ts'
import type {SavedFile} from '../shared/computer.ts'
import {parseLive} from '../server/live/http.ts'
import {initLiveStore,applyLive,claimLive,finishLive,readLive,refreshWorkFiles,liveBadges} from '../server/live/store.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {sampleFileSources} from '../server/live/changes.ts'

const name='生产记录.csv'
const csv=Buffer.from('机台,停机分钟\nA01,8\nA02,12')
const grant=(version:string):LiveInput=>({
  workFile:{name,version,confirmed:true},notes:'',query:'',urls:[],goal:'跟踪机台停机表现',onFileChange:true,everyMinutes:60
})
const sample=(summary:string):LiveRun=>({
  summary,at:new Date().toISOString(),evidence:[],next:[],findings:[],changes:[],metrics:[],trace:[],reused:false,warnings:[]
})
const code=(n:number)=>(e:unknown)=>(e as {statusCode?:number}).statusCode===n
test('文件采样 · 一路失败不会饿死另一路，也不会在另一项结束前提前退出',async()=>{
  for(const failing of ['os','work']){
    const seen:string[]=[]
    const sample=(key:string)=>async()=>{
      if(key===failing)throw Error('不外显具体来源')
      await new Promise(resolve=>setTimeout(resolve,15))
      seen.push(key)
    }
    await assert.rejects(sampleFileSources(sample('os'),sample('work')),/文件状态检查失败/)
    assert.deepEqual(seen,[failing==='work'?'os':'work'])
  }
})

test('工作区文件 · 授权须具体到文件和初始版本，多个内部入口不能同时使用',()=>{
  const good=grant(randomUUID())
  const parse=(input:unknown)=>parseLive({op:'create',input})
  assert.ok(parse(good))
  for(const overrides of [
    {workFile:{...good.workFile,confirmed:false}},{workFile:{...good.workFile,version:'now'}},
    {workFile:{...good.workFile,name:'../file.csv'}},{workFile:{...good.workFile,name:'.env'}},
    {feed:true},{notes:'其他表格'},{workFile:undefined}
  ])assert.throws(()=>parse({...good,...overrides}),code(422))
})

test('工作区文件 · 绑定、仅本岗读取、变更唤醒、迟到报告、暂停、撤销及失去授权',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-work-feed-'))
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  const {pool}=db
  try{
    await initSchema(pool);await initTeams(pool);await initWorkFiles(pool);await initLiveStore(pool)
    const s:Context={tenant:randomUUID(),actor:'lin',rev:1}
    const other={...s,tenant:randomUUID()}
    await pool.query("INSERT INTO sessions (id,actor,rev) VALUES ($1,'lin',1),($2,'lin',1)",[s.tenant,other.tenant])
    const files=new WorkFiles(pool,s)
    const create=(file:SavedFile,actor=s,key=randomUUID())=>applyLive(pool,actor,{op:'create',key,input:grant(file.version)})
    const state=async()=>(await readLive(pool,s)).jobs[0]!
    const first=(await files.put(name,csv))[0]
    await assert.rejects(create(first,other),code(409))
    const replacement=(await files.update(name,first.version,csv))[0]
    await assert.rejects(create(first),code(409))
    const key=randomUUID()
    const created=await create(replacement,s,key)
    const id=created.createdId!
    assert.equal(created.jobs[0].notes,'')
    assert.doesNotMatch(JSON.stringify(created),/A01|live_file_id|bindingId|identity/)
    const initial=await claimLive(pool,30000)
    assert.ok(initial)
    assert.equal(initial.work?.text,csv.toString())
    await finishLive(pool,initial,{result:sample('首次检查')})
    const original=await state()
    assert.equal(original.runs[0].workVersion,replacement.version)
    assert.equal(original.notes,'')
    assert.equal(await refreshWorkFiles(pool),0)
    const version2=(await files.update(name,replacement.version,Buffer.from('机台,停机分钟\nA01,90')))[0]
    assert.equal((await create(replacement,s,key)).replayed,true)
    assert.equal(await refreshWorkFiles(pool),1)
    assert.equal(await refreshWorkFiles(pool),0)
    assert.equal((await state()).runs.length,1)
    const run=async()=>{
      await pool.query('UPDATE live_jobs SET ready_at=clock_timestamp() WHERE id=$1',[id])
      const task=await claimLive(pool,30000)
      assert.ok(task)
      return task
    }
    const stale=await run()
    assert.equal(stale.work?.version,version2.version)
    const version3=(await files.update(name,version2.version,Buffer.from('机台,停机分钟\nA01,23')))[0]
    await finishLive(pool,stale,{result:sample('旧版本禁止覆盖')})
    assert.equal((await state()).runs.length,1)
    const fresh=await run()
    assert.equal(fresh.work?.version,version3.version)
    await finishLive(pool,fresh,{result:sample('本轮结果')})
    assert.equal((await state()).runs[0].workVersion,version3.version)
    await applyLive(pool,s,{op:'pause',id,rev:(await state()).rev})
    const paused=(await files.update(name,version3.version,csv))[0]
    assert.equal(await refreshWorkFiles(pool),0)
    assert.equal(await claimLive(pool,30000),null)
    await applyLive(pool,s,{op:'resume',id,rev:(await state()).rev})
    const afterResume=await run()
    assert.equal(afterResume.work?.version,paused.version)
    await files.remove(name,paused.version)
    const recreated=(await files.put(name,Buffer.from('同名重建文件不可沿用旧授权')))[0]
    await finishLive(pool,afterResume,{result:sample('文件已删除')})
    const lost=await state()
    assert.equal(lost.status,'paused')
    assert.equal(lost.bindingLost,true)
    assert.ok(lost.bindingLostAt)
    assert.deepEqual(await liveBadges(pool,s),[{id,at:lost.bindingLostAt}])
    assert.deepEqual(await liveBadges(pool,other),[])
    assert.equal(lost.runs.length,2)
    await assert.rejects(applyLive(pool,s,{op:'resume',id,rev:lost.rev}),code(409))
    await applyLive(pool,s,{op:'update',id,rev:lost.rev,input:grant(recreated.version)})
    assert.equal((await state()).status,'paused')
    assert.deepEqual(await liveBadges(pool,s),[])
    await applyLive(pool,s,{op:'resume',id,rev:(await state()).rev})
    const active=await run()
    assert.match(active.work?.text??'',/同名/)
    assert.ok(active.job.sourceEpoch)
    assert.equal(active.job.runs.length,2)
    const recheck=await investigateLive({...active.job,notes:active.work!.text},new AbortController().signal)
    assert.deepEqual(recheck.changes,[])
    await applyLive(pool,s,{op:'revoke',id,rev:(await state()).rev})
    assert.equal(await finishLive(pool,active,{result:sample('撤权后不保留')}),false)
    assert.equal((await state()).runs.length,2)
    assert.equal(await refreshWorkFiles(pool),0)
    const another=await create(recreated)
    assert.ok(another.createdId)
    const beforePause=another.jobs.find(j=>j.id===another.createdId)!
    await applyLive(pool,s,{op:'pause',id:beforePause.id,rev:beforePause.rev})
    await files.remove(name,recreated.version)
    const last=(await files.put(name,csv))[0]
    assert.equal(await refreshWorkFiles(pool),1)
    assert.equal((await readLive(pool,s)).jobs.find(j=>j.id===beforePause.id)?.bindingLost,true)
    const periodic=await applyLive(pool,s,{op:'create',key:randomUUID(),input:{...grant(last.version),onFileChange:false}})
    const initialPeriodic=await claimLive(pool,30000)
    assert.equal(initialPeriodic?.job.id,periodic.createdId)
    await finishLive(pool,initialPeriodic!,{result:sample('按计划复查')})
    const revised=(await files.update(name,last.version,Buffer.from('机台,停机分钟\nA01,90')))[0]
    assert.equal(await refreshWorkFiles(pool),0)
    assert.equal(await claimLive(pool,30000),null)
    const next=await create(revised)
    await pool.query('UPDATE sessions SET rev=2 WHERE id=$1',[s.tenant])
    assert.equal(await claimLive(pool,30000),null)
    assert.equal(await refreshWorkFiles(pool),1,'未到日程的原授权也应尽快失效')
    const changed=await readLive(pool,{...s,rev:2})
    assert.equal(changed.jobs.find(j=>j.id===next.createdId)?.bindingLost,true)
    assert.equal(changed.jobs.find(j=>j.id===periodic.createdId)?.bindingLost,true)
    const bound=changed.jobs.find(j=>j.id===beforePause.id)!
    assert.equal((await liveBadges(pool,{...s,rev:2})).find(r=>r.id===bound.id)?.at,bound.bindingLostAt)
  }finally{await db.stop()}
})
