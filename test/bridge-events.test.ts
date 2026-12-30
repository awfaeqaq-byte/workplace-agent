import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import Fastify from 'fastify'
import {initSchema,type Context} from '../server/store.ts'
import {applyLive,claimLive,finishLive,initLiveStore,readLive,type Claim} from '../server/live/store.ts'
import type {Incoming} from '../shared/bridge.ts'
import type {LiveRun} from '../shared/live.ts'

test('企业回调 · 领取边界、版本顺序和换绑对象',{timeout:45_000},async t=>{
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  const dir=await mkdtemp(join(tmpdir(),'nexus-bridge-events-'))
  Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {registerBridge}=await import('../server/bridge/index.ts')
  assert.equal(localRoot,dir)
  const {pool,stop}=await openCluster()
  const app=Fastify()
  t.after(async()=>{await app.close();await stop();await rm(dir,{recursive:true,maxRetries:3})})
  const owner:Context={tenant:randomUUID(),actor:'director',rev:1}
  await initSchema(pool)
  await initLiveStore(pool)
  await registerBridge(app,pool,async()=>owner)
  await pool.query('INSERT INTO sessions(id) VALUES($1)',[owner.tenant])
  const current=async()=>(await readLive(pool,owner)).jobs[0]
  const create=async()=>{
    const input={goal:'核对生产记录',notes:'仅供本地复核。',query:'',urls:[],everyMinutes:1440}
    const {jobs:[job]}=await applyLive(pool,owner,{op:'create',input})
    return job.id
  }
  const claim=async()=>{
    const item=await claimLive(pool,30000)
    assert.ok(item)
    return item
  }
  const finish=async(item:Claim)=>{
    const result:LiveRun={at:new Date(item.startedAt).toISOString(),summary:'本地复核',findings:[],trace:[],
      changes:[],next:[],warnings:[],evidence:[],metrics:[],reused:false}
    assert.ok(await finishLive(pool,item,{result}))
    return (await current()).runs[0]
  }
  const issue=async(target:string)=>{
    const {id,rev}=await current()
    const response=await app.inject({method:'POST',url:'/v1/bridge',headers:{'x-session-revision':'1'},
      payload:{op:'issue',job:id,rev,target,confirmed:true}})
    assert.equal(response.statusCode,200)
    const authorization='Bearer '+response.json().issued.secret
    return async(version:number,state:Incoming['state'],code=200)=>{
      const result=await app.inject({method:'POST',url:'/v1/bridge/events',headers:{authorization},
        payload:{target,event:'ev-'+version,version,state}})
      assert.equal(result.statusCode,code,result.body)
      return result.json().status
    }
  }

  await t.test('在途新版本时间戳更早，仍需按领取修订补查一次，重复事件不再唤醒',async()=>{
    const id=await create()
    const push=await issue('T-A')
    assert.equal(await push(1,'accepted'),'accepted')
    const running=await claim()
    assert.deepEqual((await Promise.all([push(2,'blocked'),push(2,'blocked')])).sort(),['accepted','duplicate'])
    await pool.query("UPDATE bridge_events SET at=at-interval '1 hour' WHERE job=$1 AND version=2",[id])
    assert.deepEqual((await finish(running)).findings,[])
    assert.equal((await pool.query('SELECT 1 FROM bridge_events WHERE job=$1 AND processed',[id])).rowCount,0)
    const checked=await finish(await claim())
    assert.equal(checked.findings.length,1)
    assert.match(checked.findings[0],/T-A 处理受阻（版本 2）/)
    assert.match(checked.trace[0],/合并 2 条通知/)
    assert.equal(await push(2,'blocked'),'duplicate')
    assert.equal(await claimLive(pool,30000),null)
  })

  await t.test('换绑前后的同号事件分别复查，各自仅附上最高版本，旧令牌失效',async()=>{
    const id=await create()
    const first=await issue('T-B')
    await first(1,'accepted')
    await first(2,'blocked')
    const second=await issue('T-C')
    await first(3,'resolved',401)
    await second(1,'resolved')
    await pool.query('UPDATE bridge_events SET at=statement_timestamp() WHERE job=$1',[id])
    const checked=await finish(await claim())
    assert.equal(checked.findings.length,2)
    assert.match(checked.findings.join(''),/T-B 处理受阻（版本 2）/)
    assert.match(checked.findings.join(''),/T-C 报告已处理（版本 1）/)
    assert.equal((await pool.query('SELECT 1 FROM bridge_events WHERE job=$1 AND processed',[id])).rowCount,3)
    assert.equal(await claimLive(pool,30000),null)
  })
})
