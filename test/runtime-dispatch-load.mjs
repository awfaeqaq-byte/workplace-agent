// Disposable PostgreSQL queues. A "role" here means a workspace+actor pair.
// This measures admission and storage, not model throughput or API capacity.
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {initSchema} from '../server/store.ts'
import {initLiveStore,claimLive} from '../server/live/store.ts'
import {initStudio} from '../server/kernel/store.ts'
import {claimOne} from '../server/kernel/runtime.ts'
import {createHistogram} from 'node:perf_hooks'

const roles=128,each=8,future=20_000
await using temporary=await mkdtempDisposable(join(tmpdir(),'nx-dispatch-load-'))
process.env.NEXUS_DATA_DIR=temporary.path
const {openCluster,localRoot}=await import('../server/postgres.ts')
assert.equal(localRoot,temporary.path)
const db=await openCluster()
const {pool}=db
try{
  for(const init of [initSchema,initLiveStore,initStudio])await init(pool)
  await pool.query(`INSERT INTO sessions(id, actor) SELECT 'test-'||s, 'lin' FROM generate_series(1,$1::int) s`,[roles])
  const seed=async (count,later)=>{
    // Keep a long history ready in the first workspace before others arrive.
    const when=later?"interval '1 day'":"interval '-1 day'"
    const seed=`SELECT 'test-'||(1+((n-1)%${roles})) AS tenant, gen_random_uuid() AS id,
        statement_timestamp()+${when}+(((n-1)%${roles})*${each}+(n-1)/${roles})*interval '1 second' AS due
      FROM generate_series(1,$1::int) n`
    await pool.query(`INSERT INTO live_jobs(id, tenant, scope, ready_at, body)
      SELECT id,tenant,'live-lin',due,jsonb_build_object('id',id,'status','queued','rev',1,'goal','合成指标',
        'runs','[]'::jsonb,'notes',repeat('材料',64),'everyMinutes',60) FROM (${seed}) sample`,[count])
    await pool.query(`INSERT INTO studio_runs(id,tenant,scope,key,digest,identity,body,input,due)
      SELECT id,tenant,'studio-lin',gen_random_uuid(),'fixture',jsonb_build_object('tenant',tenant,'rev',1,'actor','lin'),
        jsonb_build_object('id',id,'rev',1,'status','queued','trace','[]'::jsonb),
        jsonb_build_object('mode','agent','model','rules','source',jsonb_build_object('kind','note','text',repeat('合成',128))),due
        FROM (${seed}) sample`,[count])
    await pool.query('ANALYZE studio_runs; ANALYZE live_jobs')
  }
  const live=()=>claimLive(pool,90_000)
  const studio=()=>claimOne(pool)
  const measure=async(histogram,work)=>{
    const start=process.hrtime.bigint()
    const result=await work()
    histogram.record(process.hrtime.bigint()-start)
    return result
  }
  const stats=h=>Object.fromEntries([50,95,100].map(n=>['p'+n+'Ms',Number((h.percentile(n)/1e6).toFixed(2))]))
  const idle=createHistogram(),busy=createHistogram()
  await seed(future,true)
  for(let i=0;i<50;i++){
    assert.equal(await measure(idle,live),null)
    assert.equal(await measure(idle,studio),undefined)
  }
  await seed(roles*each,false)
  const take=async lane=>{
    const work=lane==='live'?live:studio
    const jobs=new Set()
    for(let round=0;round<2;round++){
      const tenants=new Set()
      for(let i=0;i<roles/2;i++){
        const pair=await Promise.all([measure(busy,work),measure(busy,work)])
        for(const task of pair){
          assert.ok(task)
          const id=task.job?.id??task.id
          assert.ok(!jobs.has(id),'同一任务被领取两次')
          jobs.add(id)
          tenants.add(task.tenant??task.identity.tenant)
        }
      }
      assert.equal(tenants.size,roles,lane+' 领取一轮后每个工作区都应有机会')
    }
    return jobs.size
  }
  const [liveCount,studioCount]=await Promise.all([take('live'),take('studio')])
  const count=await pool.query('SELECT count(*)::int AS n FROM runtime_dispatch')
  assert.equal(count.rows[0].n,roles*2)
  console.log(JSON.stringify({roles,futurePerQueue:future,duePerQueue:roles*each,rounds:2,
    liveCount,studioCount,idle:stats(idle),busy:stats(busy),duplicates:0,omissions:0}))
}finally{await db.stop()}
