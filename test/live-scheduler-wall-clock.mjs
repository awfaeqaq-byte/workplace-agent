// A real calendar boundary and several 10s renewal periods, with two competing
// runtimes. Run separately from the fast tests. No browser, provider or network.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {initSchema} from '../server/store.ts'
import {applyLive,initLiveStore,readLive} from '../server/live/store.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {startLiveRuntime} from '../server/live/runtime.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-scheduler-clock-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
assert.equal(localRoot,dir)
const session={tenant:randomUUID(),actor:'director',rev:1}
let db
const workers=[]
const current=async()=> (await readLive(db.pool,session)).jobs[0]
const stop=async()=>{
  await Promise.all(workers.splice(0).map(w=>w.close()))
  if(db)await db.stop()
}
async function until(predicate){
  for(let i=0;i<100;i++){
    const job=await current()
    if(predicate(job))return job
    await wait(50)
  }
  assert.fail('未按时完成本机复查')
}

try{
  db=await openCluster()
  await initSchema(db.pool)
  await initLiveStore(db.pool)
  await db.pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
  const slot=Math.ceil((Date.now()+40_000)/60_000)*60_000
  const local=new Date(slot+345*60_000)
  const calendar={timeZone:'Asia/Kathmandu',at:local.toISOString().slice(11,16),weekdays:[local.getUTCDay()||7]}
  const input={goal:'每周核对设备停机分钟',notes:'设备,停机分钟\nA01,15\nA01,12\nA01,13\nA01,10',
    query:'',urls:[],everyMinutes:1440,calendar}
  await applyLive(db.pool,session,{op:'create',input})
  const starts=[]
  async function investigate(job,signal){
    starts.push(Date.now())
    const report=await investigateLive(job,signal)
    // The manual read has collected its evidence before the slot, but has
    // not returned it yet. It must renew its lease without consuming the slot.
    if(starts.length===2)await wait(slot+250-Date.now(),undefined,{signal})
    return report
  }
  workers.push(startLiveRuntime(db.pool,investigate),startLiveRuntime(db.pool,investigate))
  const first=await until(j=>j.status==='active'&&j.runs.length===1)
  assert.equal(first.nextAt,new Date(slot).toISOString())
  await applyLive(db.pool,session,{op:'run',id:first.id,rev:first.rev})
  workers.forEach(w=>w.kick())
  const manual=await until(j=>j.status==='running'&&starts.length===2)
  assert.ok(slot-starts[1]>32_000,'测试需覆盖 30 秒原租期')
  const lease=async()=> (await db.pool.query('SELECT ready_at FROM live_jobs WHERE id=$1',[first.id])).rows[0].ready_at.getTime()
  const initial=await lease()
  console.log('手动复查已取证，等待跨过原租期及周计划',first.nextAt)
  await wait(initial-Date.now()+500)
  assert.equal((await current()).rev,manual.rev)
  assert.equal(starts.length,2)
  assert.ok(await lease()>Date.now())
  console.log('PASS 两个运行实例竞争，超过原 30 秒租期仍只有一次在途读取。')
  await wait(slot+4000-Date.now())
  const completed=await current()
  assert.equal(completed.status,'active')
  assert.equal(completed.runs.length,3,'手动检查跨过周计划后应立即补查一次')
  assert.equal(starts.length,3)
  assert.ok(Date.parse(completed.runs[1].at)<slot)
  assert.ok(Date.parse(completed.runs[0].at)>=slot)
  assert.ok(completed.runs.every(r=>r.evidence.length&&r.metrics.length&&!r.model))
  assert.equal(completed.nextAt,new Date(slot+7*86_400_000).toISOString())
  console.log('PASS 周计划补查延迟',starts[2]-slot,'ms，下次复查',completed.nextAt)
  await stop()
  db=await openCluster()
  await initLiveStore(db.pool)
  workers.push(startLiveRuntime(db.pool,investigate))
  await wait(1500)
  assert.equal(starts.length,3)
  assert.deepEqual(await current(),completed)
  console.log('PASS PostgreSQL 和运行实例重启后没有重播已保存的周计划。')
}finally{
  await stop()
  await rm(dir,{recursive:true,maxRetries:3})
}
