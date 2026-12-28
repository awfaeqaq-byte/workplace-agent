import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {initSchema,scoped,type Context} from '../server/store.ts'
import type {ReplyReview} from '../shared/handoff.ts'

test('岗位核查按双方权限显示，原职责复核、暂停和依据过期仅发起方可见',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-handoff-tasks-'))
  process.env.NEXUS_DATA_DIR=dir.path
  const {localRoot,openCluster}=await import('../server/postgres.ts')
  const {initLiveStore}=await import('../server/live/store.ts')
  const {initHandoffs}=await import('../server/live/handoff.ts')
  const {handoffTasks}=await import('../server/peers/overview.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  assert.equal(db.reused,false)
  try{
    const {pool}=db
    for(const init of [initSchema,initLiveStore,initHandoffs])await init(pool)
    const tenant=randomUUID(),other=randomUUID(),job=randomUUID(),ticket=randomUUID()
    const at=new Date().toISOString()
    const body={status:'active',goal:'原职责私有目标',runs:[{at,summary:'原职责私有材料'}]}
    await pool.query("INSERT INTO sessions(id,actor) VALUES($1,'lin'),($2,'lin')",[tenant,other])
    await pool.query("INSERT INTO live_jobs(id,tenant,scope,body) VALUES($1,$2,'live-lin',$3)",[job,tenant,body])
    const tasks=async(actor:Context['actor']='lin',space=tenant)=>{
      const s={actor,tenant:space,rev:1}
      await pool.query('UPDATE sessions SET actor=$1 WHERE id=$2',[actor,space])
      return scoped(pool,s,'live-'+actor,c=>handoffTasks(c,s))
    }
    await pool.query(`INSERT INTO live_handoffs(id,tenant,job,source_rev,sender,recipient,question,excerpt,status,expires)
      VALUES ($1,$2,$3,1,'lin','legal','核查原文','私有摘录','preview',now()+interval '1 hour')`,[ticket,tenant,job])
    assert.deepEqual(await tasks(),[])
    assert.deepEqual(await tasks('legal'),[])
    await pool.query("UPDATE live_handoffs SET status='pending'")
    const [out]=await tasks()
    assert.equal(out.state,'waiting')
    assert.equal(out.href,'#/handoff?ticket='+ticket)
    assert.equal(out.source,'handoff')
    assert.equal((await tasks('legal'))[0].state,'review')
    assert.deepEqual(await tasks('finance'),[])
    assert.deepEqual(await tasks('lin',other),[])
    const update=async(review?:ReplyReview)=>{
      await pool.query("UPDATE live_handoffs SET status='answered',reply='答复原文',review=$1",[review])
      return (await tasks())[0]
    }
    assert.match((await update()).detail,/人工核实/)
    assert.match((await update({state:'pending'})).detail,/等待原职责/)
    assert.equal((await update({state:'checking'})).state,'running')
    assert.match((await update({state:'mismatch'})).detail,/编号不一致/)
    assert.equal((await update({state:'failed',at})).state,'failed')
    const review=await update({state:'done',mode:'local',at,runAt:at,check:'delivery'})
    assert.equal(review.state,'review')
    assert.match(review.detail,/已复核/)
    const [recipient]=await tasks('legal')
    assert.equal(recipient.state,'done')
    assert.doesNotMatch(JSON.stringify(recipient),/原职责|复核|delivery|私有|原文/)
    assert(!JSON.stringify([recipient,review]).includes(job))
    await pool.query('UPDATE live_jobs SET body=$1',[{...body,status:'paused'}])
    assert.match((await tasks())[0].detail,/暂停/)
    await pool.query('UPDATE live_jobs SET body=$1',[{...body,runs:[]}])
    assert.match((await tasks())[0].detail,/保留期/)
    assert.deepEqual((await tasks('legal'))[0],recipient)
    await pool.query("UPDATE live_handoffs SET expires=now()-interval '1 hour'")
    assert.deepEqual(await tasks(),[])
    assert.deepEqual(await tasks('legal'),[])
    await pool.query("UPDATE live_handoffs SET expires=now()+interval '1 hour'")
    await pool.query('UPDATE live_jobs SET body=$1',[{...body,status:'revoked'}])
    assert.deepEqual(await tasks(),[])
    assert.deepEqual(await tasks('legal'),[])
  }finally{await db.stop()}
})
