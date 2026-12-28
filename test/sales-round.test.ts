import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {after,before,test} from 'node:test'
import {investigate} from '../server/harness.ts'
import {claim,commit,runRound,workOnce} from '../server/runner.ts'
import {execute,fresh,insertTask,load} from '../server/sales.ts'
import {sourceData} from '../server/samples.ts'
import {initSchema,scoped,type Context} from '../server/store.ts'
import {T,type Scenario} from '../shared/sales.ts'

const dir=await mkdtemp(join(resolve(tmpdir()),'nexus-sales-round-'))
process.env.NEXUS_DATA_DIR=dir
delete process.env.NEXUS_LOCAL_REVIEW
const {openCluster,localRoot}=await import('../server/postgres.ts')
let db:Awaited<ReturnType<typeof openCluster>>
before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  assert.equal(db.reused,false)
  await initSchema(db.pool)
})
after(async()=>{
  await db?.stop()
  await rm(dir,{recursive:true,maxRetries:4,retryDelay:180})
})

async function start(scenario:Scenario){
  const {pool}=db
  const s:Context={tenant:randomUUID(),actor:'director',rev:1}
  await pool.query('INSERT INTO sessions(id) VALUES ($1)',[s.tenant])
  await scoped(pool,s,'sales',c=>insertTask(c,fresh(s.tenant,scenario)))
  assert.ok(await workOnce(pool,'initial'))
  return {
    get:()=>scoped(pool,s,'sales',c=>load(c)),
    drafts:()=>scoped(pool,s,'sales',async c=>(await c.query('SELECT id FROM drafts')).rowCount),
    move:(op:string,fields:object={},mode?:'chat-evidence')=>scoped(pool,s,'sales',async c=>{
      const {generation,revision}=await load(c)
      await execute(c,s,{op,generation,revision,...fields},mode)
    })
  }
}

test('查证请求遇到连续超时，恢复后仍只读证据，不代为备稿',async()=>{
  const {pool}=db
  const sales=await start('timeout')
  await sales.move('due',{},'chat-evidence')
  for(const status of ['retry','retry','manual']){
    assert.ok(await workOnce(pool,'retry'))
    const {body}=await sales.get()
    assert.equal(body.result.status,status)
    assert.equal(body.result.missing,undefined)
    assert.equal(body.error,'CRM 连接器超时')
    if(status==='retry')await sales.move('again')
  }
  await sales.move('retry')
  assert.ok(await workOnce(pool,'recovery'))
  const {body}=await sales.get()
  assert.equal(body.result.status,'review')
  assert.equal(body.result.evidence.at(-1)?.id,'Q17')
  assert.ok(body.result.suggestion)
  assert.equal(body.result.draft,undefined)
  assert.equal(await sales.drafts(),0)
  assert.equal(body.evidenceOnly,undefined)
})

test('拟稿权在写回前撤回，新一轮仍可查证，两个触发原因都保留',async()=>{
  const {pool}=db
  const sales=await start('normal')
  await sales.move('due')
  const old=await claim(pool)
  assert.ok(old)
  const out=await runRound(pool,old,AbortSignal.timeout(5000))
  assert.ok(out.draft)
  await sales.move('draftRight',{enabled:false})
  await assert.rejects(commit(pool,old,out,'late'),{statusCode:409})
  const current=await claim(pool)
  assert.ok(current)
  assert.deepEqual(current.pending,['询价回调','到期复查'])
  const next=await runRound(pool,current,AbortSignal.timeout(5000))
  assert.deepEqual(next.trace.map(t=>t.tool),['readPublic','readOwn(customer)','readOwn(inquiry)'])
  assert.ok(next.result.suggestion)
  await commit(pool,current,next,'replacement')
  await sales.move('callback')
  assert.equal(await claim(pool),null)
  assert.equal((await sales.get()).body.runs,2)
  assert.equal(await sales.drafts(),0)
})

test('读取工具在取消后迟到，Harness 不再调下个工具或交付结论',async()=>{
  const task=fresh('synthetic')
  task.sim_min=T.due
  const input={caseId:task.case_id,caseRevision:task.revision,at:T.due,goal:'查证',previous:[],scope:'all',triggers:[]}
  for(const stage of ['N8','C17','Q17','draft']){
    const ctrl=new AbortController()
    const seen:string[]=[]
    const finish=(name:string)=>{
      seen.push(name)
      if(name===stage)ctrl.abort()
    }
    await assert.rejects(investigate(input,{
      readPublic:async()=>{finish('N8');return sourceData(task,'N8')},
      readOwn:async kind=>{
        const id=kind==='customer'?'C17':'Q17'
        finish(id)
        return sourceData(task,id)
      },
      saveDraft:async()=>{finish('draft');return 'pending'}
    },ctrl.signal),{name:'AbortError'})
    assert.equal(seen.at(-1),stage)
  }
})
