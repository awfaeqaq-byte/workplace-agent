import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {initSchema,type Context} from '../server/store.ts'
import {applyLive,claimLive,finishLive,initLiveStore,liveBadges,readLive} from '../server/live/store.ts'
import {recheckLocalSource} from '../server/live/investigate.ts'
import type {LiveJob} from '../shared/live.ts'

test('到期跟进的本地补查受租约、暂停、来源和撤权约束，恢复时不推迟原计划',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'nexus-follow-lease-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir)
  const db=await openCluster()
  t.after(async()=>{await db.stop();await rm(dir,{recursive:true,maxRetries:3})})
  const pool=db.pool
  await initSchema(pool)
  await initLiveStore(pool)
  const input={goal:'停机分钟超过 10 分钟',notes:'设备,停机分钟\nA01,15',urls:[],query:'',everyMinutes:60}
  const read=(job:LiveJob)=>recheckLocalSource(job,new AbortController().signal)
  const stamp=({id,rev}:LiveJob)=>({id,rev})
  const at=Date.now()-10_000
  t.mock.timers.enable({apis:['Date'],now:at})
  for(const scenario of ['resume','edit','revoke']){
    const session:Context={tenant:randomUUID(),actor:'director',rev:1}
    const current=async()=>(await readLive(pool,session)).jobs[0]
    await pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
    t.mock.timers.setTime(at)
    await applyLive(pool,session,{op:'create',input})
    const initial=await claimLive(pool,30_000)
    assert.ok(initial)
    await finishLive(pool,initial,{result:await read(initial.job)})
    const job=await current()
    const key=job.book!.cases[0].key
    await applyLive(pool,session,{op:'case',...stamp(job),key,action:'accept',followAt:new Date(at+3000).toISOString()})
    t.mock.timers.setTime(at+3000)
    const due=await claimLive(pool,30_000)
    assert.ok(due)
    await finishLive(pool,due,{error:'暂无法读取'})
    const failed=await current()
    const unread=await liveBadges(pool,session)
    assert.equal(failed.nextAt,new Date(at+63_000).toISOString())
    assert.equal(await claimLive(pool,30_000),null)
    // Advance only this disposable job. The DB lease itself stays on real time.
    t.mock.timers.setTime(at+63_000)
    await pool.query('UPDATE live_jobs SET ready_at=clock_timestamp() WHERE id=$1',[job.id])
    const trial=await claimLive(pool,30_000)
    assert.ok(trial?.localRecovery)
    const stale=await read(trial.job)
    const [paused]=(await applyLive(pool,session,{op:'pause',...stamp(trial.job)})).jobs
    assert.equal(await finishLive(pool,trial,{result:stale}),false)
    assert.equal(await claimLive(pool,30_000),null)
    assert.deepEqual(await liveBadges(pool,session),[])
    if(scenario==='resume'){
      await applyLive(pool,session,{op:'resume',...stamp(paused)})
      // The queued timestamp is on the test clock, PostgreSQL's is not.
      await pool.query('UPDATE live_jobs SET ready_at=clock_timestamp() WHERE id=$1',[job.id])
      const retry=await claimLive(pool,30_000)
      assert.ok(retry?.localRecovery)
      assert.equal(retry.job.book!.cases[0].followRecovery?.attempts,0)
      await finishLive(pool,retry,{result:await read(retry.job)})
      const recovered=await current()
      assert.equal(recovered.nextAt,failed.periodAt)
      assert.equal(recovered.runs[0].receipt,'quiet')
      assert.doesNotMatch(recovered.pendingDue!.text,/读取失败/)
      assert.deepEqual(await liveBadges(pool,session),unread)
    }else if(scenario==='edit'){
      await applyLive(pool,session,{op:'update',...stamp(paused),input:{...input,notes:'已更换资料'}})
      assert.match((await current()).pendingDue!.text,/跟进到期/)
    }else{
      await applyLive(pool,session,{op:'revoke',...stamp(paused)})
      assert.equal((await current()).pendingDue,undefined)
    }
    assert.equal((await current()).book!.cases[0].followRecovery,undefined)
    assert.equal(await claimLive(pool,30_000),null)
  }
})
