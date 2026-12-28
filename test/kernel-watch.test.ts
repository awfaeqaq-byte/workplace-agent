import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {initSchema} from '../server/store.ts'
import {WorkFiles,initWorkFiles} from '../server/agent/files.ts'
import {initLiveStore} from '../server/live/store.ts'
import {checkNextWatch,manageWatch,watchDetail} from '../server/kernel/watches.ts'
import {change,enqueue,initStudio,readStudio} from '../server/kernel/store.ts'
import {claimOne,executeClaim} from '../server/kernel/runtime.ts'

test('持续工具 · 脱离网页、两进程竞争、同值静默、到期复查、更新重算、变化后停用及数据隔离',{timeout:60000},async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-check-'))
  process.env.NEXUS_DATA_DIR=dir.path
  process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
  const {openCluster}=await import('../server/postgres.ts')
  let db=await openCluster()
  try{
    const setup=async()=>{
      await initSchema(db.pool)
      await initLiveStore(db.pool)
      await initStudio(db.pool)
      await initWorkFiles(db.pool)
    }
    await setup()
    const s={tenant:randomUUID(),actor:'lin' as const,rev:1}
    const other={...s,tenant:randomUUID()}
    await db.pool.query('INSERT INTO sessions(id,actor,rev) VALUES($1,$3,1),($2,$3,1)',[s.tenant,other.tenant,s.actor])
    const data='货号,金额\nA,0.10\nB,0.20'
    const store=()=>new WorkFiles(db.pool,s)
    const file=(await store().put('cost.csv',Buffer.from(data)))[0]
    const id=await enqueue(db.pool,s,{op:'create',key:randomUUID(),input:{goal:'合计金额',mode:'agent',model:'rules',
      source:{kind:'file',name:file.name,version:file.version}}})
    const next=await claimOne(db.pool)
    assert.ok(next)
    const signal=AbortSignal.timeout(50000)
    await executeClaim(db.pool,next,signal)
    const read=()=>readStudio(db.pool,s)
    const r=(await read()).runs[0]
    assert.equal(r.status,'done',r.issue)
    assert.equal(JSON.parse(r.computed!)[0].合计,0.3)
    await change(db.pool,s,{op:'save',rev:r.rev,id,title:'汇总费用',description:''})
    const sk=(await read()).skills[0]
    const track={op:'track',key:randomUUID(),name:file.name,version:file.version,skill:sk.id,skillRev:sk.rev,
      interval:1440,due:new Date(Date.now()+6000).toISOString(),confirmed:true}
    await assert.rejects(manageWatch(db.pool,other,track))
    await assert.rejects(manageWatch(db.pool,s,{...track,confirmed:false}))
    const saved=await manageWatch(db.pool,s,track)
    assert.deepEqual(await manageWatch(db.pool,s,track),saved)
    await assert.rejects(manageWatch(db.pool,s,{...track,key:randomUUID()}))
    const run=()=>checkNextWatch(db.pool,signal)
    assert.equal((await Promise.all([run(),run()])).filter(Boolean).length,1)
    const watch=async()=>(await read()).watches[0]
    assert.equal((await watch()).checked,1)
    assert.equal((await watch()).unread,false)
    const detail=()=>watchDetail(db.pool,s,saved.id)
    const shown=await detail()
    assert.equal(shown.output,(await watch()).output)
    assert.equal(shown.awaitingSource,false)
    assert.equal(shown.history.length,1)
    assert.doesNotMatch(JSON.stringify(shown),/digest|version|request|identity/)
    assert.ok(!JSON.stringify(shown).includes(file.version))
    await assert.rejects(watchDetail(db.pool,other,saved.id),{statusCode:404})
    await assert.rejects(watchDetail(db.pool,{...s,rev:2},saved.id),{statusCode:409})
    await assert.rejects(watchDetail(db.pool,{...s,actor:'guest'},saved.id),{statusCode:403})
    const same=(await store().update(file.name,file.version,Buffer.from('货号,金额\nA,0.13\nB,0.17')))[0]
    assert.equal((await read()).runs[0].computed,undefined)
    assert.equal((await watch()).output,undefined)
    assert.equal((await detail()).output,undefined)
    assert.equal((await detail()).awaitingSource,true)
    assert.equal(await run(),true)
    assert.equal((await detail()).awaitingSource,false)
    assert.equal((await watch()).quiet,1)
    assert.equal((await watch()).unread,false)
    assert.equal(await run(),false)
    await db.stop()
    db=await openCluster()
    await setup()
    await sleep(Math.max(0,Date.parse(track.due)-Date.now()+40))
    assert.equal(await run(),true)
    const reminder=await watch()
    assert.equal(reminder.unread,true)
    assert.ok(reminder.dueChecked)
    assert.equal(reminder.history[0].trigger,'due')
    await manageWatch(db.pool,s,{op:'readWatch',id:reminder.id,rev:reminder.rev})
    assert.equal(await run(),false)
    const latest=(await store().update(same.name,same.version,Buffer.from('货号,金额\nA,1.32\nB,-0.12')))[0]
    assert.equal(await run(),true)
    const changed=await watch()
    assert.equal(JSON.parse(changed.output!)[0].合计,1.2)
    assert.equal(changed.changed,1)
    assert.equal(changed.unread,true)
    assert.equal((await readStudio(db.pool,other)).watches.length,0)
    const incompatible=(await store().update(latest.name,latest.version,Buffer.from('货号,单价\nA,8')))[0]
    await run()
    const paused=await watch()
    assert.equal(paused.status,'paused')
    assert.equal(paused.output,undefined)
    await manageWatch(db.pool,s,{op:'forgetWatch',id:paused.id,rev:paused.rev})
    await assert.rejects(detail(),{statusCode:404})
    const version=(await store().update(file.name,incompatible.version,Buffer.from(data)))[0].version
    await manageWatch(db.pool,s,{...track,version,key:randomUUID(),due:undefined})
    await run()
    await change(db.pool,s,{op:'toggle',id:sk.id,rev:sk.rev,enabled:false})
    assert.equal((await watch()).status,'stopped')
    await store().update(file.name,version,Buffer.from('货号,金额\nA,7'))
    assert.equal(await run(),false)
  }finally{await db.stop()}
})
