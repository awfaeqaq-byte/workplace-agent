import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,beforeEach,test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {Pool} from 'pg'
import type {LiveInput,LiveJob} from '../shared/live.ts'
import {identify,meetingDraft} from '../shared/meeting-desk.ts'
import {initSchema,type Context} from '../server/store.ts'
import {initTeams} from '../server/team/session.ts'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'
import {initHandoffs} from '../server/live/handoff.ts'
import {reviewNextHandoff} from '../server/live/handoff-review.ts'
import {applyLive,claimLive,finishLive,initLiveStore,liveBadges,readLive} from '../server/live/store.ts'
import {startLiveRuntime} from '../server/live/runtime.ts'
import {recheckLocalSource} from '../server/live/investigate.ts'
import {confirmFollowup} from '../server/meetings/followup.ts'
import {meetingProgressItem} from '../server/meetings/progress.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-review-recovery-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
let db:Awaited<ReturnType<typeof openCluster>>,pool:Pool
const session:Context={tenant:randomUUID(),actor:'director',rev:1}
const at=(offset:number)=>new Date(Date.now()+offset).toISOString()
const input=():LiveInput=>({goal:'核对最新报价',urls:[],query:'',notes:'报价尚未收到',everyMinutes:60,reviewAt:at(-2000)})
const current=async()=>(await readLive(pool,session)).jobs[0]
const stamp=({id,rev}:LiveJob)=>({id,rev})
const create=async(data=input())=>applyLive(pool,session,{op:'create',input:data})
async function claim(){
  const result=await claimLive(pool,30_000)
  assert.ok(result)
  return result
}
async function failRun(){
  assert.ok(await finishLive(pool,await claim(),{error:'本机文件暂不可读'}))
  return current()
}
// Advance only this disposable cluster's next lease. Never change the system clock.
async function wake(job:LiveJob){
  const now=at(-100)
  await pool.query(`UPDATE live_jobs SET ready_at=$1::text::timestamptz,
    body=jsonb_set(jsonb_set(body,'{nextAt}',to_jsonb($1::text)),'{reviewRecovery,retryAt}',to_jsonb($1::text))
    WHERE id=$2`,[now,job.id])
}
before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  pool=db.pool
  await initSchema(pool)
  await initTeams(pool)
  await initWorkFiles(pool)
  await initLiveStore(pool)
  await initHandoffs(pool)
})
beforeEach(async()=>{
  await pool.query('DELETE FROM sessions')
  await pool.query('INSERT INTO sessions(id,actor,rev) VALUES($1,$2,1)',[session.tenant,session.actor])
})
after(async()=>{
  if(db)await db.stop()
  await rm(dir,{recursive:true,maxRetries:3})
})

test('会后约定到期读取失败，重启后本机补查原文，只提醒一次，不能直接办结',async()=>{
  const day=at(0).slice(0,10)
  const [item]=identify('林岚：我来核对报价，等待供应商确认。',day)
  const {goal,notes}=meetingDraft({...item,id:randomUUID()},randomUUID(),day)
  const saved=confirmFollowup(session,{goal,notes,confirmed:true})
  const data={...input(),goal,notes:saved.notes,reviewAt:at(800)}
  await create(data)
  const initial=await claim()
  await finishLive(pool,initial,{result:await recheckLocalSource(initial.job,new AbortController().signal)})
  await wait(Math.max(0,Date.parse(data.reviewAt)-Date.now()+5))
  const beforeFailure=Date.now()
  const failed=await failRun()
  const badge=await liveBadges(pool,session)
  assert.equal(failed.reviewRecovery?.state,'scheduled')
  assert.equal(failed.reviewRecovery?.attempts,0)
  assert.equal(failed.nextAt,failed.reviewRecovery.retryAt)
  assert.ok(Date.parse(failed.nextAt!)>=beforeFailure+60_000)
  assert.ok(Date.parse(failed.nextAt!)<=Date.now()+60_000)
  assert.equal(meetingProgressItem(failed,Date.now())?.checkedAt,undefined)
  assert.match(failed.pendingDue!.text,/读取失败/)
  assert.equal(await claimLive(pool,30_000),null)
  await db.stop()
  db=await openCluster()
  pool=db.pool
  assert.deepEqual((await current()).reviewRecovery,failed.reviewRecovery)
  await wake(failed)
  let normalCalls=0
  const worker=startLiveRuntime(pool,async()=>{normalCalls++;throw Error('补查禁止额外调用完整调查')})
  try{
    for(let i=0;i<80&&(await current()).status!=='active';i++)await wait(25)
  }finally{await worker.close()}
  const job=await current()
  assert.equal(normalCalls,0)
  assert.equal(job.status,'active')
  assert.equal(job.runs[0].reviewAt,data.reviewAt)
  assert.equal(job.runs[0].receipt,'quiet')
  assert.deepEqual(job.reviewRecovery,{state:'recovered',reviewAt:data.reviewAt,attempts:1,recoveredAt:job.runs[0].at})
  assert.equal(job.nextAt,failed.periodAt)
  assert.equal(meetingProgressItem(job,Date.now())?.state,'reviewed')
  assert.equal(meetingProgressItem(job,Date.now())?.checkedAt,job.runs[0].at)
  assert.equal(job.book?.cases.length,1)
  assert.equal(job.book?.cases[0].state,'tracking')
  assert.doesNotMatch(job.pendingDue!.text,/读取失败/)
  assert.deepEqual(await liveBadges(pool,session),badge)
  const changed=await applyLive(pool,session,{op:'case',...stamp(job),key:job.book!.cases[0].key,action:'reschedule',followAt:at(80_000)})
  assert.equal(changed.jobs[0].reviewRecovery,undefined)
  assert.equal(changed.jobs[0].pendingDue,undefined)
})

test('连续失败只追加两轮，耗尽后依旧允许原计划取证，不能空转或补发旧提醒',async()=>{
  await create()
  const first=await failRun()
  await wake(first)
  const start=Date.now()
  const second=await failRun()
  assert.equal(second.reviewRecovery?.attempts,1)
  assert.ok(Date.parse(second.nextAt!)>=start+300_000)
  assert.ok(Date.parse(second.nextAt!)<=Date.now()+300_000)
  await wake(second)
  const last=await failRun()
  assert.deepEqual(last.reviewRecovery,{state:'exhausted',attempts:2,reviewAt:first.reviewAt})
  assert.equal(last.nextAt,first.periodAt)
  assert.equal(last.book?.entries.length,1)
  assert.equal(await claimLive(pool,30_000),null)
  await applyLive(pool,session,{op:'run',...stamp(last)})
  const manual=await claim()
  await finishLive(pool,manual,{result:await recheckLocalSource(manual.job,new AbortController().signal)})
  const done=await current()
  assert.equal(done.reviewRecovery?.state,'recovered')
  assert.equal(done.runs[0].reviewAt,first.reviewAt)
  assert.equal(done.pendingDue?.at,first.pendingDue?.at)
})

test('有外部来源时只沿用原计划，空证据不算补查成功',async()=>{
  await create({...input(),urls:['https://example.org/price']})
  const failed=await failRun()
  assert.equal(failed.nextAt,failed.periodAt)
  assert.equal(failed.reviewRecovery?.state,'regular')
  assert.equal(failed.reviewRecovery?.retryAt,failed.periodAt)
  await applyLive(pool,session,{op:'run',...stamp(failed)})
  const manual=await claim()
  await finishLive(pool,manual,{result:{at:at(0),goal:manual.job.goal,summary:'未取到依据',evidence:[],
    next:[],findings:[],metrics:[],warnings:['无资料'],trace:[],changes:[],reused:false}})
  const empty=await current()
  assert.equal(empty.reviewRecovery?.state,'regular')
  assert.equal(empty.reviewRecovery?.attempts,1)
  assert.equal(empty.runs[0].reviewAt,undefined)
  assert.match(empty.pendingDue!.text,/读取失败/)
})

test('约定时间只收到缺证报告，不将本地摘录或旧网页充作最新外部核查结果',async()=>{
  const data={...input(),urls:['https://example.org/quote']}
  await create(data)
  const due=await claim()
  const result=await recheckLocalSource({...due.job,urls:[]},new AbortController().signal)
  result.reviewAt=data.reviewAt
  await finishLive(pool,due,{result})
  const failed=await current()
  assert.equal(failed.reviewRecovery?.state,'regular')
  assert.equal(failed.runs[0].reviewAt,undefined)
  assert.equal(failed.pendingDue?.at,result.at)
  for(const stale of [true,false]){
    await applyLive(pool,session,{op:'run',...stamp(await current())})
    const retry=await claim()
    const check=await recheckLocalSource({...retry.job,urls:[]},new AbortController().signal)
    check.evidence.push({title:'价格',url:data.urls[0],excerpt:'新报价',digest:'1',at:stale?at(-60_000):check.at})
    await finishLive(pool,retry,{result:check})
    const job=await current()
    assert.equal(job.reviewRecovery?.state,stale?'regular':'recovered')
    assert.equal(job.runs[0].reviewAt,stale?undefined:data.reviewAt)
  }
})

test('岗位答复提前触发本机取证，抵消原补查但不打乱周期，也不复制答复原文',async()=>{
  await create()
  const failed=await failRun()
  const message='另一岗位的内部信息，不能成为本岗原文'
  await pool.query(`INSERT INTO live_handoffs(id,tenant,job,source_rev,sender,recipient,question,excerpt,reply,rev,status,expires,review)
    VALUES($1,$2,$3,$4,$5,'legal','报价范围？','',$6,4,'answered',clock_timestamp()+interval '1 hour',$7)`,
    [randomUUID(),session.tenant,failed.id,failed.rev,session.actor,message,{state:'pending'}])
  const signal=new AbortController().signal
  assert.equal(await reviewNextHandoff(pool,signal),true)
  const recovered=await current()
  assert.equal(recovered.reviewRecovery?.state,'recovered')
  assert.equal(recovered.runs[0].reviewAt,failed.reviewAt)
  assert.equal(recovered.nextAt,failed.periodAt)
  assert.equal(recovered.pendingDue?.at,failed.pendingDue?.at)
  assert.ok(!JSON.stringify(recovered).includes(message))
  assert.equal(await reviewNextHandoff(pool,signal),false)
  assert.equal(await claimLive(pool,30_000),null)
})

test('补查过程中授权文件换版，丢弃旧证据，避免反复领取过期租约',async()=>{
  const files=new WorkFiles(pool,session)
  const [first]=await files.put('报价.txt',Buffer.from('旧报价待确认'))
  await create({...input(),notes:'',workFile:{name:first.name,version:first.version,confirmed:true}})
  const failed=await failRun()
  await wake(failed)
  const read=await claim()
  assert.equal(read.localRecovery,true)
  const result=await recheckLocalSource({...read.job,notes:read.work!.text},new AbortController().signal)
  const [latest]=await files.update(first.name,first.version,Buffer.from('新报价待确认'))
  assert.equal(await finishLive(pool,read,{result}),false)
  const again=await current()
  assert.equal(again.runs.length,0)
  assert.equal(again.reviewRecovery?.attempts,1)
  assert.equal(await claimLive(pool,30_000),null)
  await wake(again)
  const retry=await claim()
  const fresh=await recheckLocalSource({...retry.job,notes:retry.work!.text},new AbortController().signal)
  await finishLive(pool,retry,{result:fresh})
  const done=await current()
  assert.equal(done.reviewRecovery?.state,'recovered')
  assert.equal(done.runs[0].workVersion,latest.version)
  assert.equal(done.runs[0].evidence[0].excerpt,'新报价待确认')
  assert.equal(done.notes,'')
})

test('暂停后不唤醒，改约、换源和撤权隔离旧回执，不能由迟到结果复活',async()=>{
  const data=input()
  await create(data)
  const failed=await failRun()
  await wake(failed)
  const pending=await claim()
  const result=await recheckLocalSource(pending.job,new AbortController().signal)
  const paused=(await applyLive(pool,session,{op:'pause',...stamp(pending.job)})).jobs[0]
  assert.equal(paused.nextAt,null)
  assert.equal(await finishLive(pool,pending,{result}),false)
  assert.equal(await claimLive(pool,30_000),null)
  const edited=(await applyLive(pool,session,{op:'update',...stamp(paused),input:{...data,reviewAt:at(300_000)}})).jobs[0]
  assert.equal(edited.reviewRecovery,undefined)
  assert.equal(edited.pendingDue,undefined)
  const restored=(await applyLive(pool,session,{op:'update',...stamp(edited),input:data})).jobs[0]
  await applyLive(pool,session,{op:'resume',...stamp(restored)})
  const again=await failRun()
  const switched=(await applyLive(pool,session,{op:'update',...stamp(again),input:{...data,notes:'另一份资料'}})).jobs[0]
  assert.equal(switched.reviewRecovery,undefined)
  const final=await failRun()
  assert.equal(final.reviewRecovery?.attempts,0)
  await wake(final)
  const late=await claim()
  const revoked=(await applyLive(pool,session,{op:'revoke',...stamp(late.job)})).jobs[0]
  assert.equal(revoked.reviewRecovery,undefined)
  assert.equal(await finishLive(pool,late,{result}),false)
  assert.equal(await claimLive(pool,30_000),null)
})
