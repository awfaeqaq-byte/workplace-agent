import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {initSchema,scoped,tx} from '../server/store.ts'
import {initTeams} from '../server/team/session.ts'
import {initStudio} from '../server/kernel/store.ts'
import {initHandoffs} from '../server/live/handoff.ts'
import {initLiveStore} from '../server/live/store.ts'
import {initBridge} from '../server/bridge/store.ts'
import {initTaskChanges} from '../server/runtime/changes.ts'

test('任务变化只在事务提交后唤醒可见岗位，不发正文和无关心跳',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nx-runtime-events-'))
  process.env.NEXUS_DATA_DIR=dir.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const {pool,stop}=await openCluster()
  const listener=await pool.connect()
  try{
    for(const init of [initSchema,initTeams,initLiveStore,initHandoffs,initStudio,initBridge,initTaskChanges,initTaskChanges])await init(pool)
    const tenant=randomUUID(),job=randomUUID(),ticket=randomUUID()
    const s={tenant,actor:'lin' as const,rev:1}
    await pool.query("INSERT INTO sessions(id,actor) VALUES ($1,'lin')",[tenant])
    await listener.query('LISTEN nexus_changes')
    const sent:unknown[]=[]
    let marker=Promise.withResolvers<void>()
    listener.on('notification',message=>{
      if(message.payload==='marker')marker.resolve()
      else sent.push(JSON.parse(message.payload!))
    })
    // A second committed notification is a barrier. No sleeps or polling.
    const expect=async(...scopes:string[])=>{
      marker=Promise.withResolvers<void>()
      await pool.query("SELECT pg_notify('nexus_changes','marker')")
      const timeout=setTimeout(()=>marker.reject(Error('测试通知没有抵达')),3000)
      try{await marker.promise}finally{clearTimeout(timeout)}
      assert.deepEqual(sent.splice(0),scopes.map(scope=>({tenant,scope})))
    }
    const create="INSERT INTO live_jobs (id,tenant,scope,body) VALUES ($1,$2,'live-lin',$3)"
    const params=[job,tenant,{rev:1,status:'active',notes:'不得出现在通知中的材料'}]
    await t.test('回滚、批量变更、续租、版本和删除',async()=>{
      await assert.rejects(tx(pool,async c=>{
        await c.query(create,params)
        throw Error('rollback')
      }),/rollback/)
      await expect()
      await scoped(pool,s,'live-lin',async c=>{
        await c.query(create,params)
        await c.query(`UPDATE live_jobs SET body=body||'{"rev":2}'`)
      })
      await expect('runtime-lin')
      await pool.query('UPDATE live_jobs SET ready_at=clock_timestamp()')
      await pool.query(`UPDATE live_jobs SET body=body||'{"unchanged":true}'`)
      await expect()
      await pool.query(`UPDATE live_jobs SET body=body||'{"status":"paused"}'`)
      await expect('runtime-lin')
    })
    await t.test('交接预览、双方可见、发起人的私下复核、撤回与过期',async()=>{
      const add=`INSERT INTO live_handoffs(id,tenant,job,source_rev,sender,recipient,question,excerpt,expires)
        VALUES ($1,$2,$3,1,'lin','legal','不能披露的问题','私密摘录',clock_timestamp()+interval '2 minutes')`
      await pool.query(add,[ticket,tenant,job])
      await expect()
      await pool.query("UPDATE live_handoffs SET status='pending',rev=rev+1")
      await expect('runtime-legal','runtime-lin')
      await pool.query("UPDATE live_handoffs SET status='answered',reply='答复',rev=rev+1")
      await expect('runtime-legal','runtime-lin')
      await pool.query(`UPDATE live_handoffs SET review='{"state":"pending"}'`)
      await expect('runtime-lin')
      await pool.query("UPDATE live_handoffs SET review_until=clock_timestamp()")
      await expect()
      await pool.query("DELETE FROM live_handoffs")
      await expect('runtime-legal','runtime-lin')
      await pool.query(add,[ticket,tenant,job])
      await pool.query("UPDATE live_handoffs SET status='pending',expires=clock_timestamp()-interval '1 second'")
      await pool.query("DELETE FROM live_handoffs")
      await expect()
    })
    await t.test('执行、复算、回执的有效可见变化',async()=>{
      await pool.query(`INSERT INTO studio_runs(id,tenant,scope,key,digest,identity,body)
        VALUES($1,$2,'studio-lin',$3,'digest',$4,$5)`,[randomUUID(),tenant,randomUUID(),s,{rev:1}])
      await expect('runtime-lin')
      await pool.query(`INSERT INTO studio_watches(id,tenant,scope,request,version,digest,identity,body)
        VALUES($1,$2,'studio-legal','r',$3,'digest',$4,$5)`,[randomUUID(),tenant,randomUUID(),{...s,actor:'legal'},{rev:1}])
      await expect('runtime-legal')
      await pool.query("UPDATE studio_watches SET next_at=clock_timestamp()")
      await pool.query("UPDATE studio_runs SET due=clock_timestamp()")
      await expect()
      await pool.query(`INSERT INTO bridge_out(id,tenant,scope,source_rev,kind,target,message,digest,endpoint)
        VALUES ($1,$2,'live-lin',1,'draft','收件人','内部消息','digest','endpoint')`,[randomUUID(),tenant])
      await expect('runtime-lin')
      await pool.query('UPDATE bridge_out SET next_at=clock_timestamp()')
      await expect()
      await pool.query("UPDATE bridge_out SET message=''")
      await expect('runtime-lin')
      await pool.query('DELETE FROM bridge_out')
      await expect()
    })
    await t.test('云电脑进度保留会话版本，普通对话和操作心跳静默',async()=>{
      const add=`INSERT INTO runtime_turns(tenant,scope,id,boot,fingerprint,kind)
        VALUES($1,$2,$3,$4,'secret','visit')`
      await pool.query(add,[tenant,'turn-chat-lin-1',randomUUID(),randomUUID()])
      await expect()
      await pool.query(add,[tenant,'turn-desktop-lin-1',randomUUID(),randomUUID()])
      await expect('turn-desktop-lin-1')
      await pool.query('UPDATE runtime_turns SET updated_at=clock_timestamp()')
      await expect()
      await pool.query("UPDATE runtime_turns SET step='navigated'")
      await expect('turn-desktop-lin-1')
      await pool.query("DELETE FROM live_jobs")
      await expect('runtime-lin')
    })
  }finally{
    listener.release(true)
    await stop()
  }
})
