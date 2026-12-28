import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as settle,setTimeout as wait} from 'node:timers/promises'
import type {Pool} from 'pg'
import {startLiveRuntime} from '../server/live/runtime.ts'
import {startStudio} from '../server/kernel/runtime.ts'
import {startWatches} from '../server/kernel/watches.ts'
import {startPolling} from '../server/runtime/polling.ts'
import {RuntimeHealth} from '../server/runtime/health.ts'

// Hold the first empty read after its snapshot. While it is still in flight a
// new request commits and signals a wake. There must be exactly one catch-up.
for(const name of ['live','studio','watches'] as const){
  test(name+' · 空查询尚未返回时收到多次登记，立即补查一次，停机后不再领取',async()=>{
    let polls=0,inflight=0,max=0
    const blocked=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
    const pool={connect:async()=>({
      query:async(sql:string)=>{
        // PostgreSQL returns a row with a null field even when the optional
        // team directory is absent. Only count reads of the actual queue.
        if(sql==="SELECT to_regclass('public.team_devices') AS devices")return {rows:[{devices:null}]}
        if(!['BEGIN','COMMIT','ROLLBACK'].includes(sql)){
          polls++
          max=Math.max(max,++inflight)
          if(polls===1){blocked.resolve();await release.promise}
          inflight--
        }
        return {rows:[]}
      },
      release(){}
    })} as unknown as Pool
    const health=new RuntimeHealth()
    const worker=name==='live'?startLiveRuntime(pool,async()=>assert.fail(),undefined,health):
      name==='studio'?startStudio(pool,health):startWatches(pool,health)
    try{
      await blocked.promise
      for(let i=0;i<100;i++)worker.kick()
      assert.equal(polls,1)
      assert.equal(health.snapshot().checks.find(c=>c.id===name)?.state,'starting')
      release.resolve()
      await wait(125)
      assert.equal(polls,2)
      assert.equal(max,1)
      assert.equal(health.snapshot().checks.find(c=>c.id===name)?.state,'ok')
    }finally{release.resolve();await worker.close()}
    worker.kick()
    await wait(12)
    assert.equal(polls,2)
  })
}

test('连续失败不会因为用户不断新建任务而绕过退避，恢复后重新接收即时唤醒',async t=>{
  const health=new RuntimeHealth()
  const state=()=>health.snapshot().checks.find(c=>c.id==='live')!.state
  t.mock.timers.enable({apis:['setTimeout']})
  let warnings=0,polls=0
  const worker=startPolling({health,id:'live',interval:1000,
    warn:()=>warnings++,scan:async(_signal,progress)=>{
      polls++
      progress()
      if(polls<=5||polls===7)throw Error('offline')
    }})
  try{
    await settle()
    for(const [index,ms] of [1000,2000,4000,8000,8000].entries()){
      assert.equal(state(),'retrying')
      assert.equal(warnings,1)
      for(let i=0;i<100;i++)worker.kick()
      t.mock.timers.tick(ms*0.8)
      await settle()
      assert.equal(polls,index+1)
      t.mock.timers.tick(ms*0.2+1)
      await settle()
      assert.equal(polls,index+2)
    }
    assert.equal(state(),'ok')
    worker.kick()
    await settle()
    assert.equal(state(),'retrying')
    assert.equal(warnings,2)
    t.mock.timers.tick(1000)
    await settle()
    assert.equal(polls,8)
    assert.equal(state(),'ok')
  }finally{await worker.close()}
  worker.kick()
  t.mock.timers.tick(60000)
  await settle()
  assert.equal(polls,8)
})

test('定时器晚醒只跑一次；主动关闭取消在途查询、等它收尾、丢弃唤醒',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let polls=0,exits=0,aborted=false
  const release=Promise.withResolvers<void>()
  const worker=startPolling({id:'handoff',interval:1000,warn:()=>assert.fail(),
    scan:async signal=>{
      if(++polls===1)return
      signal.addEventListener('abort',()=>aborted=true,{once:true})
      await release.promise
    }})
  await settle()
  t.mock.timers.tick(90000)
  await settle()
  assert.equal(polls,2)
  worker.kick()
  const stopping=Promise.all([worker.close(),worker.close()]).then(()=>exits++)
  await settle()
  assert.ok(aborted)
  assert.equal(exits,0)
  release.resolve()
  await stopping
  assert.equal(exits,1)
  t.mock.timers.tick(90000)
  await settle()
  assert.equal(polls,2)
})
