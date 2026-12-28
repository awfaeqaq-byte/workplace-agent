import {after,before,beforeEach,test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,mkdir,open} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import type {Pool} from 'pg'
import {type Context,initSchema,scoped} from '../server/store.ts'
import {type LiveInput, type LiveJob, type LiveRun} from '../shared/live.ts'
import {initLiveStore,applyLive,claimLive,finishLive,readLive,renewLive,liveBadges,wakeForFile,monitoredFiles} from '../server/live/store.ts'
import {feedSampler} from '../server/live/changes.ts'
import {startLiveRuntime} from '../server/live/runtime.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {confirmFollowup,expireConfirmations} from '../server/meetings/followup.ts'
import {meetingProgressItem} from '../server/meetings/progress.ts'
import {identify,meetingDraft} from '../shared/meeting-desk.ts'
import {parseLive} from '../server/live/http.ts'
import {nextCalendarAt} from '../shared/live-calendar.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-live-'))
process.env.NEXUS_DATA_DIR=dir
const {openCluster,localRoot}=await import('../server/postgres.ts')
let db:Awaited<ReturnType<typeof openCluster>>,pool:Pool
const session:Context={tenant:randomUUID(),actor:'director',rev:1}
const other:Context={tenant:randomUUID(),actor:'director',rev:1}
const input:LiveInput={
  goal:'每天核对停机时间',urls:[],query:'',everyMinutes:1,
  notes:'日期,停机分钟\n2026-12-01,23\n2026-12-02,21\n2026-12-03,19\n2026-12-04,44'
}
const sample=(version:string):LiveRun=>({
  at:new Date().toISOString(),summary:version,metrics:[],warnings:[],changes:[],trace:[],
  findings:[],next:[],evidence:[],reused:false,
  tool:{name:'核查',version,kind:'table',fields:['停机分钟'],checks:[],rules:[],description:'核对停机时间'}
})
const current=async()=> (await readLive(pool,session)).jobs[0]!
const create=async()=> (await applyLive(pool,session,{op:'create',input})).jobs[0]!
const stamp=({id,rev}:LiveJob)=>({id,rev})

before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  pool=db.pool
  await initSchema(pool)
  await initLiveStore(pool)
})
beforeEach(async()=>{
  await pool.query('DELETE FROM sessions')
  await pool.query('INSERT INTO sessions(id) VALUES($1),($2)',[session.tenant,other.tenant])
})
after(async()=>{
  if(!db)return
  await db.stop()
  await rm(dir,{recursive:true,maxRetries:3})
})

test('日历调度 · 严格验证时区与有序星期，不能静默归为按分钟复查',()=>{
  const calendar={timeZone:'Asia/Shanghai',at:'09:30',weekdays:[1,2,3,4,5]}
  const command=(value:unknown,everyMinutes=1440)=>parseLive({op:'create',input:{...input,everyMinutes,calendar:value}})
  const parsed=command(calendar)
  assert.ok(parsed.op==='create')
  assert.deepEqual(parsed.input.calendar,calendar)
  assert.throws(()=>command(calendar,30),{statusCode:422})
  for(const bad of [{at:'9点'},{timeZone:'not/a-zone'},{weekdays:[0]},{weekdays:[2,1]},{weekdays:[1,1]},{secret:'no'}]){
    assert.throws(()=>command({...calendar,...bad}),{statusCode:422})
  }
  assert.equal(parseLive({op:'create',input}).op,'create')
})

test('日历调度 · 首次立即检查，手动执行、宕机补查和失败不推迟约定，重新编辑可回到固定间隔',async()=>{
  const twoDaysLater=new Date(Date.now()+2*86400000)
  const calendar={timeZone:'UTC',at:'09:30',weekdays:[twoDaysLater.getUTCDay()||7]}
  const timed={...input,everyMinutes:1440,calendar}
  const expected=new Date(nextCalendarAt(calendar,Date.now())).toISOString()
  const key=randomUUID()
  const job=(await applyLive(pool,session,{op:'create',input:timed,key})).jobs[0]
  await assert.rejects(applyLive(pool,session,{op:'create',input:{...timed,calendar:{...calendar,at:'09:31'}},key}),{statusCode:409})
  const run=async(name:string,ok=true)=>{
    const task=await claimLive(pool,30000)
    assert.ok(task)
    assert.equal(task.job.id,job.id)
    assert.ok(await finishLive(pool,task,ok?{result:sample(name)}:{error:name}))
    return current()
  }
  const first=await run('确认后立即查一次')
  assert.equal(first.periodAt,expected)
  assert.equal(first.nextAt,expected)
  await applyLive(pool,session,{op:'run',...stamp(first)})
  assert.equal((await run('额外手动复核')).nextAt,expected)
  await pool.query("UPDATE live_jobs SET ready_at=clock_timestamp()-interval '21 days'")
  await initLiveStore(pool)
  const caught=await run('已合并错过的检查')
  assert.equal(caught.runs.length,3)
  assert.equal(caught.nextAt,expected)
  assert.equal(await claimLive(pool,30000),null)
  await applyLive(pool,session,{op:'run',...stamp(caught)})
  const failed=await run('上游暂时不可用',false)
  assert.equal(failed.status,'failed')
  assert.equal(failed.nextAt,expected)
  await applyLive(pool,session,{op:'pause',...stamp(failed)})
  await applyLive(pool,session,{op:'update',...stamp(await current()),input})
  const edited=await current()
  assert.equal(edited.calendar,undefined)
  assert.equal(edited.periodAt,undefined)
  assert.equal(edited.nextAt,null)
  assert.equal(await claimLive(pool,30000),null)
  await applyLive(pool,session,{op:'resume',...stamp(edited)})
  const now=Date.now()
  const fixed=await run('重新按分钟跟踪')
  assert.ok(Date.parse(fixed.nextAt!)>=now+60_000&&Date.parse(fixed.nextAt!)<=Date.now()+60_000)
})

test('持续调查 · 角色和浏览器互不访问，旧身份与旧版本不能写回',async()=>{
  const job=await create()
  assert.deepEqual(await readLive(pool,other),{jobs:[]})
  await assert.rejects(applyLive(pool,other,{op:'delete',...stamp(job)}),{statusCode:404})
  await pool.query("UPDATE sessions SET actor='lin',rev=2 WHERE id=$1",[session.tenant])
  const lin:Context={...session,actor:'lin',rev:2}
  await assert.rejects(readLive(pool,session),{statusCode:409})
  await assert.rejects(applyLive(pool,lin,{op:'revoke',...stamp(job)}),{statusCode:404})
  await scoped(pool,lin,'live-lin',async c=>{
    assert.equal((await c.query('SELECT * FROM live_jobs')).rowCount,0)
    assert.equal((await c.query('DELETE FROM live_jobs')).rowCount,0)
  })
  const created=(await applyLive(pool,lin,{op:'create',input})).jobs[0]
  assert.notEqual(created.id,job.id)
  await applyLive(pool,lin,{op:'pause',...stamp(created)})
  await assert.rejects(applyLive(pool,lin,{op:'delete',...stamp(created)}),{statusCode:409})
})

test('持续调查 · 并发领取唯一，租约失效后仅新一轮可以交付，重启不重复已完成时段',async()=>{
  const job=await create()
  const claims=(await Promise.all([claimLive(pool,30_000),claimLive(pool,30_000)])).filter(x=>x!==null)
  assert.equal(claims.length,1)
  const old=claims[0]
  assert.equal(old.job.id,job.id)
  assert(await renewLive(pool,old,30_000))
  await pool.query("UPDATE live_jobs SET ready_at=clock_timestamp()-interval '1 minute'")
  assert.equal(await renewLive(pool,old,30_000),false)
  assert.equal(await finishLive(pool,old,{result:sample('stale')}),false)
  const now=await claimLive(pool,30_000)
  assert(now)
  assert.equal(await finishLive(pool,old,{result:sample('late')}),false)
  assert(await finishLive(pool,now,{result:sample('new')}))
  await initLiveStore(pool)
  assert.equal(await claimLive(pool,30_000),null)
  const completed=await current()
  assert.equal(completed.status,'active')
  assert.deepEqual(completed.runs.map(x=>x.summary),['new'])
  assert(Date.parse(completed.nextAt!)>Date.now())
})

test('持续调查 · 审批只绑定工具版本，范围变化清空，失败保留上期，历史最多十轮',async()=>{
  await create()
  async function done(version:string){
    const claimed=await claimLive(pool,30_000)
    assert(claimed)
    assert(await finishLive(pool,claimed,{result:sample(version)}))
    return current()
  }
  const first=await done('v1')
  const approved=(await applyLive(pool,session,{op:'approve',...stamp(first)})).jobs[0]
  assert.equal(approved.approved,'v1')
  assert.equal(approved.status,'queued')
  const second=await done('v1')
  assert.equal(second.approved,'v1')
  const edit=async(job:LiveJob,changes:Partial<LiveInput>)=>
    (await applyLive(pool,session,{op:'update',...stamp(job),input:{...input,...changes}})).jobs[0]
  assert.equal((await edit(second,{notes:input.notes+'\n2026-12-05,80'})).approved,'v1')
  const third=await done('v2')
  assert.equal(third.approved,undefined)
  await applyLive(pool,session,{op:'approve',...stamp(third)})
  const changed=await edit(await done('v2'),{goal:'另一项职责'})
  assert.equal(changed.approved,undefined)
  const fail=await claimLive(pool,30_000)
  assert(fail)
  assert(await finishLive(pool,fail,{error:'资料读取失败'}))
  const failed=await current()
  assert.equal(failed.status,'failed')
  assert.equal(failed.runs[0].summary,'v2')
  for(let i=0;i<12;i++){
    await applyLive(pool,session,{op:'run',...stamp(await current())})
    await done(String(i))
  }
  const results=(await current()).runs
  assert.equal(results.length,10)
  assert.equal(results[0].summary,'11')
  assert.equal(results.at(-1)?.summary,'2')
})

test('持续调查 · 暂停、改动、撤权、删除均阻止迟到结果写入',async()=>{
  await create()
  const old=await claimLive(pool,30_000)
  assert(old)
  await applyLive(pool,session,{op:'pause',...stamp(old.job)})
  assert.equal(await finishLive(pool,old,{result:sample('late')}),false)
  await applyLive(pool,session,{op:'update',...stamp(await current()),input:{...input,goal:'暂停中改动'}})
  assert.equal(await claimLive(pool,30_000),null)
  await applyLive(pool,session,{op:'resume',...stamp(await current())})
  const second=await claimLive(pool,30_000)
  assert(second)
  await applyLive(pool,session,{op:'update',...stamp(second.job),input})
  assert.equal(await finishLive(pool,second,{result:sample('late')}),false)
  const pending=await claimLive(pool,30_000)
  assert(pending)
  await applyLive(pool,session,{op:'revoke',...stamp(pending.job)})
  assert.equal(await finishLive(pool,pending,{result:sample('late')}),false)
  const revoked=await current()
  await assert.rejects(applyLive(pool,session,{op:'resume',...stamp(revoked)}),{statusCode:409})
  await applyLive(pool,session,{op:'delete',...stamp(revoked)})
  await create()
  const last=await claimLive(pool,30_000)
  assert(last)
  await applyLive(pool,session,{op:'delete',...stamp(last.job)})
  assert.equal(await finishLive(pool,last,{result:sample('late')}),false)
  assert.deepEqual(await readLive(pool,session),{jobs:[]})
})

test('持续调查 · 暂停编辑不自动重启，移除本机资料立即撤销复用授权',async()=>{
  const mixed={...input,urls:['https://example.com/']}
  await applyLive(pool,session,{op:'create',input:mixed})
  const claim=await claimLive(pool,30_000)
  assert(claim)
  await finishLive(pool,claim,{result:sample('v1')})
  const approve=await applyLive(pool,session,{op:'approve',...stamp(await current())})
  const paused=await applyLive(pool,session,{op:'pause',...stamp(approve.jobs[0])})
  const update=async(job:LiveJob,notes:string)=>
    (await applyLive(pool,session,{op:'update',...stamp(job),input:{...mixed,notes}})).jobs[0]
  const corrected=await update(paused.jobs[0],mixed.notes+'\n2026-12-05,11')
  assert.equal(corrected.status,'paused')
  assert.equal(corrected.approved,'v1')
  assert.equal(await claimLive(pool,30_000),null)
  const removed=await update(corrected,'')
  assert.equal(removed.status,'paused')
  assert.equal(removed.nextAt,null)
  assert.equal(removed.approved,undefined)
  assert.equal(removed.runs.length,1)
  assert.equal(await claimLive(pool,30_000),null)
  const revoked=await applyLive(pool,session,{op:'revoke',...stamp(removed)})
  await assert.rejects(update(revoked.jobs[0],input.notes),{statusCode:409})
  assert.equal(await claimLive(pool,30_000),null)
})

test('持续调查 · 启停文件读取均清空旧授权，换成新材料不会复用旧职责',async()=>{
  const web={...input,notes:'',urls:['https://example.com/']}
  await applyLive(pool,session,{op:'create',input:web})
  async function approve(){
    const claim=await claimLive(pool,30_000)
    assert(claim)
    await finishLive(pool,claim,{result:sample('schema')})
    return (await applyLive(pool,session,{op:'approve',...stamp(await current())})).jobs[0]
  }
  const enabled=await applyLive(pool,session,{op:'update',...stamp(await approve()),input:{...web,feed:true}})
  assert.equal(enabled.jobs[0].approved,undefined)
  assert.equal(enabled.jobs[0].feed,true)
  const disabled=await applyLive(pool,session,{op:'update',...stamp(await approve()),input:web})
  assert.equal(disabled.jobs[0].approved,undefined)
  assert.equal(disabled.jobs[0].feed,undefined)
})

test('持续调查 · 复查时间与周期取早，在途到期只补一次，提醒记录独立于十轮历史',async()=>{
  const near=new Date(Date.now()+30_000).toISOString()
  await applyLive(pool,session,{op:'create',input:{...input,reviewAt:near}})
  const finish=async(reviewAt?:string)=>{
    const claim=await claimLive(pool,30_000)
    assert(claim)
    await finishLive(pool,claim,{result:{...sample('v1'),reviewAt}})
    return current()
  }
  const update=async(data:LiveInput)=>{
    await applyLive(pool,session,{op:'update',...stamp(await current()),input:data})
  }
  assert.equal((await finish()).nextAt,near)
  const far=new Date(Date.now()+120_000).toISOString()
  await update({...input,reviewAt:far})
  assert(Date.parse((await finish()).nextAt!)<Date.parse(far))
  const at=Date.now()+350,reviewAt=new Date(at).toISOString()
  await update({...input,reviewAt})
  const inFlight=await claimLive(pool,30_000)
  assert(inFlight&&inFlight.startedAt<at)
  await wait(at-Date.now()+10)
  await finishLive(pool,inFlight,{result:sample('pending')})
  assert(Date.parse((await current()).nextAt!)<=Date.now())
  const reminded=await finish(reviewAt)
  assert.equal(reminded.reviewedAt,reviewAt)
  assert(Date.parse(reminded.nextAt!)>Date.now())
  for(let i=0;i<10;i++){
    await applyLive(pool,session,{op:'run',...stamp(await current())})
    await finish()
  }
  const history=await current()
  assert.equal(history.reviewedAt,reviewAt)
  assert(!history.runs.some(r=>r.reviewAt))
  assert.equal(await claimLive(pool,30_000),null)
  await update({...input,reviewAt:''})
  assert.equal((await current()).reviewAt,undefined)
  assert.equal((await current()).reviewedAt,undefined)
  await update({...input,reviewAt:far})
  await update(input)
  assert.equal((await current()).reviewAt,undefined)
})

test('持续调查 · 服务停止立即中止在途读取并交还任务', {timeout:8000},async()=>{
  await create()
  const started=Promise.withResolvers<AbortSignal>()
  const runtime=startLiveRuntime(pool,async(_job,signal)=>{
    started.resolve(signal)
    return new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  })
  const signal=await started.promise
  await runtime.close()
  assert.equal(signal.aborted,true)
  assert.equal((await current()).status,'queued')
  assert(await claimLive(pool,30_000))
})

const afterMs=(delay:number)=>new Date(Date.now()+delay).toISOString()
async function completeSignal(signal:string){
  const claim=await claimLive(pool,30_000)
  assert(claim)
  await finishLive(pool,claim,{result:{...sample('same'),signal,summary:signal}})
  return current()
}
async function actCase(key:string,action:'accept'|'reschedule'|'close'|'reopen',followAt?:string){
  return (await applyLive(pool,session,{op:'case',...stamp(await current()),key,action,followAt,
    receipt:action==='close'?'记录 NO.8':undefined})).jobs[0]
}

test('持续调查 · 延期、提前和办结重新选择下次唤醒，不沿用已取消的到期点',async()=>{
  const reviewAt=afterMs(45_000)
  await applyLive(pool,session,{op:'create',input:{...input,reviewAt}})
  const done=await completeSignal('停机时长')
  const key=done.book!.cases[0].key
  const early=afterMs(5000),later=afterMs(20_000)
  assert.equal(done.nextAt,reviewAt)
  assert.equal((await actCase(key,'accept',early)).nextAt,early)
  assert.equal((await actCase(key,'reschedule',later)).nextAt,later)
  assert.equal((await actCase(key,'reschedule',early)).nextAt,early)
  assert.equal((await actCase(key,'close')).nextAt,reviewAt)
  assert.equal((await actCase(key,'reopen',afterMs(120_000))).nextAt,reviewAt)
  await applyLive(pool,session,{op:'update',...stamp(await current()),input})
  const updated=await completeSignal('停机时长')
  assert.equal(updated.nextAt,updated.periodAt)
  await actCase(key,'reschedule',early)
  assert.equal((await actCase(key,'close')).nextAt,updated.periodAt)
})

test('会后跟进 · 在途改期、停机跨过约定时间，恢复时只补查一次，原请求和旧结果均不重复提醒',async()=>{
  const day=new Date().toISOString().slice(0,10)
  const [item]=identify('林岚：我来核对报价，等待供应商确认。',day)
  const {goal,notes}=meetingDraft({...item,id:randomUUID()},randomUUID(),day)
  const saved=confirmFollowup(session,{goal,notes,confirmed:true})
  const original={goal,notes:saved.notes,reviewAt:afterMs(60_000),everyMinutes:60,query:'',urls:[]}
  const create={op:'create',key:randomUUID(),input:original} as const
  const [a,b]=await Promise.all([applyLive(pool,session,create),applyLive(pool,session,create)])
  assert.equal(a.createdId,b.createdId)
  assert.notEqual(a.replayed,b.replayed)
  await assert.rejects(applyLive(pool,session,{...create,key:randomUUID()}),{statusCode:409})

  // A late report for the old appointment cannot replace the edited one.
  const old=await claimLive(pool,30_000)
  assert.ok(old)
  const late=await investigateLive(old.job,new AbortController().signal)
  const updated={...original,reviewAt:afterMs(90_000)}
  await applyLive(pool,session,{op:'update',...stamp(old.job),input:updated})
  assert.equal(await renewLive(pool,old,30_000),false)
  assert.equal(await finishLive(pool,old,{result:late}),false)
  const fresh=await claimLive(pool,30_000)
  assert.ok(fresh)
  assert.ok(await finishLive(pool,fresh,{result:await investigateLive(fresh.job,new AbortController().signal)}))
  const active=await current()
  assert.equal(active.runs.length,1)
  assert.equal(active.nextAt,updated.reviewAt)
  const key=active.book!.cases[0].key
  const due=afterMs(1000)
  const scheduled=await actCase(key,'reschedule',due)
  assert.equal(scheduled.nextAt,due)
  assert.equal(scheduled.pendingDue,undefined)

  // Leave no open worker, UI, confirmation cache or database connection.
  expireConfirmations(Number.POSITIVE_INFINITY)
  await db.stop()
  await wait(Math.max(0,Date.parse(due)-Date.now()+5))
  db=await openCluster()
  pool=db.pool
  await initLiveStore(pool)
  const runtime=startLiveRuntime(pool,investigateLive)
  try{
    for(let i=0;i<200&&!(await current()).pendingDue;i++)await wait(25)
  }finally{await runtime.close()}
  const replay=await applyLive(pool,session,create)
  assert.equal(replay.replayed,true)
  assert.equal(replay.createdId,active.id)
  assert.equal(replay.jobs.length,1)
  const [reviewed]=replay.jobs
  assert.equal(reviewed.reviewedAt,due)
  assert.equal(meetingProgressItem(reviewed,Date.now())?.state,'reviewed')
  assert.deepEqual(reviewed.runs.map(run=>run.receipt),['notice','initial'])
  assert.equal(reviewed.runs[0].model,undefined)
  assert.deepEqual(reviewed.book?.cases.map(c=>[c.key,c.state,c.reminded,c.receipt]),[[key,'tracking',true,undefined]])
  assert.deepEqual(await liveBadges(pool,session),[{id:active.id,at:reviewed.pendingDue!.at}])
  assert.equal(await claimLive(pool,30_000),null)
  const done=await actCase(key,'close')
  assert.equal(meetingProgressItem(done,Date.now())?.state,'closed')
  assert.equal(done.nextAt,null)
  assert.deepEqual(await liveBadges(pool,session),[])
})

test('持续调查 · 到期跨静默轮和失败保留同一提醒，新异常推进时间，关闭旧事项不吞新异常',async()=>{
  await create()
  const pending=await completeSignal('停机时长')
  const key=pending.book!.cases[0].key
  await actCase(key,'accept',afterMs(200))
  await wait(220)
  const due=await completeSignal('停机时长')
  assert.match(due.pendingDue!.text,/跟进到期/)
  const expected=[{id:due.id,at:due.pendingDue!.at}]
  assert.deepEqual(await liveBadges(pool,session),expected)
  assert.deepEqual(await liveBadges(pool,other),[])
  await applyLive(pool,session,{op:'run',...stamp(due)})
  const quiet=await completeSignal('停机时长')
  assert.equal(quiet.runs[0].attention,undefined)
  assert.deepEqual(quiet.pendingDue,due.pendingDue)
  await applyLive(pool,session,{op:'run',...stamp(quiet)})
  const failed=await claimLive(pool,30_000)
  assert(failed)
  await finishLive(pool,failed,{error:'资料读取失败'})
  assert.deepEqual(await liveBadges(pool,session),expected)
  await applyLive(pool,session,{op:'run',...stamp(await current())})
  const changed=await completeSignal('新报价')
  assert.notEqual(changed.pendingDue!.at,due.pendingDue!.at)
  assert.match(changed.pendingDue!.text,/新报价/)
  assert.match(changed.pendingDue!.text,/跟进到期/)
  assert.deepEqual(await liveBadges(pool,session),[{id:due.id,at:changed.runs[0].at}])
  const closed=await actCase(key,'close')
  assert.equal(closed.pendingDue,undefined)
  assert.equal(closed.runs[0].attention!.text,'新报价')
})

test('持续调查 · 到期当轮失败仍能提醒，避免连续空转，改约和撤权立即移除旧提醒',async()=>{
  const reviewAt=afterMs(-1000)
  await applyLive(pool,session,{op:'create',input:{...input,reviewAt}})
  const failed=await claimLive(pool,30_000)
  assert(failed)
  await finishLive(pool,failed,{error:'资料无法取得'})
  const initial=await current()
  assert.equal(initial.status,'failed')
  assert.equal(initial.reviewedAt,reviewAt)
  assert.match(initial.pendingDue!.text,/读取失败/)
  assert.equal((await liveBadges(pool,session)).length,1)
  assert.equal(await claimLive(pool,30_000),null)
  await applyLive(pool,session,{op:'update',...stamp(initial),input})
  assert.equal((await current()).pendingDue,undefined)
  const job=await completeSignal('成本')
  const key=job.book!.cases[0].key
  await actCase(key,'accept',afterMs(200))
  await wait(220)
  const retry=await claimLive(pool,30_000)
  assert(retry)
  await finishLive(pool,retry,{error:'数据未到达'})
  const due=await current()
  assert.match(due.pendingDue!.text,/跟进到期/)
  assert.equal(await claimLive(pool,30_000),null)
  const reset=await actCase(key,'reschedule',afterMs(20_000))
  assert.equal(reset.pendingDue,undefined)
  assert.deepEqual(await liveBadges(pool,session),[])
  await actCase(key,'reschedule',afterMs(200))
  await wait(220)
  const final=await completeSignal('成本')
  assert(final.pendingDue)
  await applyLive(pool,session,{op:'revoke',...stamp(final)})
  assert.equal((await current()).pendingDue,undefined)
  assert.deepEqual(await liveBadges(pool,session),[])
})

test('持续调查 · 在途暂停立即取消，异常网页字符不会卡住数据库写入',{timeout:8000},async()=>{
  await create()
  const started=Promise.withResolvers<AbortSignal>()
  const runtime=startLiveRuntime(pool,async(_job,signal)=>{
    started.resolve(signal)
    return new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  })
  try{
    const signal=await started.promise
    const working=await current()
    await applyLive(pool,session,{op:'pause',...stamp(working)})
    runtime.cancel(working.id,working.rev)
    assert(signal.aborted)
  }finally{await runtime.close()}
  const paused=await current()
  assert.equal(paused.status,'paused')
  assert.deepEqual(paused.runs,[])
  await applyLive(pool,session,{op:'resume',...stamp(paused)})
  const claim=await claimLive(pool,30_000)
  assert(claim)
  assert(await finishLive(pool,claim,{result:{...sample('v1'),summary:'抓取\0正文\ud800'}}))
  assert.equal((await current()).runs[0].summary,'抓取正文\ufffd')
})

test('持续调查 · HTTP 验证输入、实际回查本地表格，角色切换和服务重启后读取',async t=>{
  // This is an integration test for persisted jobs, not model availability.
  const model=process.env.NEXUS_LIVE_MODEL
  process.env.NEXUS_LIVE_MODEL='0'
  t.after(()=>{if(model===undefined)delete process.env.NEXUS_LIVE_MODEL;else process.env.NEXUS_LIVE_MODEL=model})
  const {createApi}=await import('../server/api.ts')
  let app=await createApi(pool,0)
  try{
    const url='/v1/live'
    assert.equal((await app.inject({method:'GET',url})).statusCode,401)
    const cookie=(await app.inject({method:'GET',url:'/v1/session'})).cookies[0]
    const cookies={[cookie.name]:cookie.value}
    let revision='1'
    const api=(payload?:object,path=url)=>app.inject({method:payload?'POST':'GET',url:path,
      cookies,headers:{'x-session-revision':revision},payload})
    const newJob={op:'create',input}
    assert.equal((await app.inject({method:'POST',url,cookies,payload:newJob})).statusCode,409)
    for(const invalid of [
      {goal:'a'},{query:'',urls:[],notes:' '},{notes:'x'.repeat(30001)},
      {everyMinutes:0},{everyMinutes:10081},{query:'api_key=abcde'},
      {feed:true},{feed:'true'},{feed:false,notes:''},{feed:'../private.csv',notes:''},
      {reviewAt:'noon'},{reviewAt:'2026-12-25T08:00:00'},{reviewAt:'2026-02-30T12:00:00Z'},
      {reviewAt:'2026-12-25T08:00:00+08:00'},{reviewedAt:'2026-12-25T08:00:00Z'},
      {urls:['http://127.0.0.1/private']},{urls:['https://u:p@example.org/']},
      {urls:['https://example.org/checkout']},
      {urls:['https://example.org/read?token=x']},{urls:Array(5).fill('https://example.org')},
      {urls:['file:///etc/hosts']},{approved:'tamper'}
    ])assert.equal((await api({op:'create',input:{...input,...invalid}})).statusCode,422)
    assert.deepEqual((await api()).json(),{jobs:[]})
    const queued=await api(newJob)
    assert.equal(queued.statusCode,200)
    const id=queued.json().jobs[0].id
    async function completed(round:number){
      for(let i=0;i<200;i++){
        const job=(await api()).json().jobs[0] as LiveJob
        assert.equal(job.id,id)
        if(job.status==='active'&&job.runs.length>=round)return job
        assert.notEqual(job.status,'failed',job.error)
        await wait(30)
      }
      assert.fail('未能按时完成本机表格调查')
    }
    const first=await completed(1)
    assert.equal(first.runs.length,1)
    assert(first.runs[0].summary.length>0)
    assert(first.runs[0].tool?.version)
    assert.equal((await api({op:'approve',...stamp(first)})).statusCode,200)
    const second=await completed(2)
    assert.equal(second.approved,first.runs[0].tool.version)
    assert.equal(second.runs[0].reused,true)
    assert.equal((await api({actor:'lin'},'/v1/demo/actor')).statusCode,200)
    assert.equal((await api()).statusCode,409)
    revision='2'
    assert.deepEqual((await api()).json(),{jobs:[]})
    assert.equal((await api({op:'delete',...stamp(second)})).statusCode,404)
    assert.equal((await api({actor:'director'},'/v1/demo/actor')).statusCode,200)
    revision='3'
    await app.close()
    // The timer should discover the missed slot even without a connected UI.
    await pool.query("UPDATE live_jobs SET ready_at=clock_timestamp()-interval '12 hours' WHERE id=$1",[id])
    app=await createApi(pool,0)
    const third=await completed(3)
    assert.equal(third.runs.length,3)
    assert.equal(third.runs[0].reused,true)
    assert.equal((await api({op:'delete',...stamp(third)})).statusCode,200)
    assert.deepEqual((await api()).json(),{jobs:[]})
    const feed=await api({op:'create',input:{...input,notes:'',feed:true,reviewAt:''}})
    assert.equal(feed.statusCode,200)
    assert.equal(feed.json().jobs[0].feed,true)
    assert.equal(feed.json().jobs[0].reviewAt,undefined)
  }finally{await app.close()}
})

test('文件唤醒 · 串行合并运行中写入，不覆盖租约，暂停撤权不会重新激活',async()=>{
  const opted={...input,notes:'',feed:true,onFileChange:true}
  const {id}=(await applyLive(pool,session,{op:'create',input:opted})).jobs[0]
  assert.equal(await wakeForFile(pool,id),false) // already queued
  const claim=await claimLive(pool,30000)
  assert.ok(claim)
  assert.equal(await wakeForFile(pool,id),true)
  assert.equal(await wakeForFile(pool,id),false)
  assert.equal(await renewLive(pool,claim,30000),true)
  assert.equal(await claimLive(pool,30000),null)
  assert.equal(await finishLive(pool,claim,{result:sample('first')}),true)
  const seen=await current()
  assert.equal(seen.fileCheckAt,seen.nextAt)
  assert.equal(Date.parse(seen.nextAt!)-claim.startedAt,10000)
  assert.equal(await wakeForFile(pool,id),false)
  await pool.query("UPDATE live_jobs SET ready_at=clock_timestamp()-interval '1 second' WHERE id=$1",[id])
  const next=await claimLive(pool,30000)
  assert.ok(next?.fileChange)
  assert.equal(next.job.fileCheckAt,undefined)
  assert.ok(await finishLive(pool,next,{result:sample('second')}))
  assert.match((await current()).runs[0].trace[0],/文件变更/)
  assert.ok(await wakeForFile(pool,id))
  const scheduled=await current()
  await applyLive(pool,session,{op:'pause',...stamp(scheduled)})
  assert.equal(await wakeForFile(pool,id),false)
  assert.equal((await current()).nextAt,null)
  await applyLive(pool,session,{op:'resume',...stamp(await current())})
  const active=await claimLive(pool,30000)
  assert.ok(active)
  await wakeForFile(pool,id)
  await applyLive(pool,session,{op:'revoke',...stamp(await current())})
  assert.equal(await finishLive(pool,active,{result:sample('late')}),false)
  assert.equal(await wakeForFile(pool,id),false)
  assert.equal((await current()).fileCheckAt,undefined)
  assert.equal(await claimLive(pool,30000),null)
})
test('文件唤醒 · 未另行勾选的文件来源维持原来周期',async()=>{
  const j=(await applyLive(pool,session,{op:'create',input:{...input,notes:'',feed:true}})).jobs[0]
  const task=await claimLive(pool,30000)
  assert.ok(task)
  await finishLive(pool,task,{error:'等待文件'})
  const due=(await current()).nextAt
  assert.equal(await wakeForFile(pool,j.id),false)
  assert.equal((await current()).nextAt,due)
  assert.equal(await wakeForFile(pool,randomUUID()),false)
})

test('文件唤醒 · 办结更早到期的事项后，保留等待中的文件检查',async()=>{
  const opted={...input,notes:'',feed:true,onFileChange:true,everyMinutes:1440}
  const {id}=(await applyLive(pool,session,{op:'create',input:opted})).jobs[0]
  assert.deepEqual(await monitoredFiles(pool),[id])
  const claim=await claimLive(pool,30000)
  assert.ok(claim)
  await finishLive(pool,claim,{result:{...sample('设备复核'),signal:'device'}})
  const job=await current()
  const key=job.book!.cases[0].key
  const earlier=new Date(claim.startedAt+6000).toISOString()
  await applyLive(pool,session,{op:'case',...stamp(job),key,action:'accept',followAt:earlier})
  assert.equal(await wakeForFile(pool,id,Date.now(),claim.startedAt-100),false)
  assert.equal(await wakeForFile(pool,id),true)
  assert.equal((await current()).nextAt,earlier)
  await applyLive(pool,session,{op:'case',...stamp(await current()),key,action:'close',receipt:'回执已核'})
  assert.equal(Date.parse((await current()).nextAt!),claim.startedAt+10000)
  await applyLive(pool,session,{op:'pause',...stamp(await current())})
  assert.deepEqual(await monitoredFiles(pool),[])
})

test('文件唤醒 · 同一文件保持打开并反复追加也能被发现，重复采样不唤醒',async t=>{
  const base=await mkdtemp(join(tmpdir(),'nx-metadata-'))
  t.after(()=>rm(base,{recursive:true,force:true}))
  const id=randomUUID(),another=randomUUID(),seen:string[]=[]
  const sample=feedSampler(async()=>[id,'not-a-uuid'],async value=>{seen.push(value)},base)
  await mkdir(join(base,'feeds'))
  await sample()
  const file=await open(join(base,'feeds',id+'.csv'),'wx')
  try{
    await file.writeFile('a,b\n')
    await sample()
    await sample()
    await file.appendFile('c,d\n')
    await sample()
    await (await open(join(base,'feeds',another+'.csv'),'wx')).close()
    await sample()
    assert.deepEqual(seen,[id,id])
  }finally{await file.close()}
})

test('同一创建操作并发重投、重启后查单、改稿重放和删除后迟到，均不重复授权',async()=>{
  const key=randomUUID()
  const command={op:'create' as const,key,input}
  const states=await Promise.all(Array.from({length:8},()=>applyLive(pool,session,command)))
  assert.equal(states.filter(s=>s.replayed===false).length,1)
  assert.equal(states.filter(s=>s.replayed===true).length,7)
  const first=await current()
  assert.ok(states.every(s=>s.jobs.length===1&&s.createdId===first.id))
  assert.equal((await readLive(pool,session)).createdId,undefined)
  await initLiveStore(pool)
  assert.equal((await readLive(pool,session,key)).createdId,first.id)
  assert.equal((await readLive(pool,other,key)).createdId,undefined)
  await assert.rejects(applyLive(pool,session,{...command,input:{...input,everyMinutes:4}}),{statusCode:409})
  const paused=(await applyLive(pool,session,{...stamp(first),op:'pause'})).jobs[0]
  const {goal,...rest}=input
  const retry=await applyLive(pool,session,{...command,input:{...rest,goal}})
  assert.deepEqual(retry.jobs,[paused])
  assert.equal(retry.jobs[0].nextAt,null)
  const separate=await applyLive(pool,other,command)
  assert.equal(separate.replayed,false)
  assert.notEqual(separate.createdId,first.id)
  const revoked=(await applyLive(pool,session,{...stamp(paused),op:'revoke'})).jobs[0]
  assert.deepEqual((await applyLive(pool,session,command)).jobs,[revoked])
  await applyLive(pool,session,{op:'delete',...stamp(revoked)})
  await assert.rejects(applyLive(pool,session,command),{statusCode:409})
  assert.equal((await readLive(pool,session,key)).jobs.length,0)
  assert.equal((await readLive(pool,session,key)).createdId,undefined)
  const row=(await pool.query('SELECT fingerprint FROM live_creates WHERE job=$1',[first.id])).rows
  assert.deepEqual(row,[{fingerprint:null}])
  const second=await applyLive(pool,session,{...command,key:randomUUID()})
  assert.equal(second.jobs.length,1)
  assert.notEqual(second.createdId,first.id)
})

test('相同操作号按岗位隔离，未登记的职责不能凭旧操作号被查到',async()=>{
  const key=randomUUID()
  const cmd={op:'create' as const,key,input}
  const first=await applyLive(pool,session,cmd)
  await pool.query("UPDATE sessions SET actor='lin',rev=rev+1 WHERE id=$1",[session.tenant])
  const lin:Context={...session,actor:'lin',rev:2}
  assert.equal((await readLive(pool,lin,key)).createdId,undefined)
  await assert.rejects(readLive(pool,session,key),{statusCode:409})
  const second=await applyLive(pool,lin,cmd)
  assert.equal(second.replayed,false)
  assert.notEqual(first.createdId,second.createdId)
  assert.equal(second.jobs.length,1)
})

test('持续调查 · 已被接管的旧租约还在收尾时，关闭必须等所有版本退出',{timeout:8000},async()=>{
  const created=await create()
  const old=Promise.withResolvers<{rev:number;signal:AbortSignal}>()
  const newer=Promise.withResolvers<AbortSignal>()
  const finishing=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  let stalled=false,first=true,closed=false
  const delayed={connect:async()=>{
    const client=await pool.connect()
    return {
      async query(sql:string,args?:unknown[]){
        if(!stalled&&sql.includes('SELECT body FROM held WHERE ready_at')){
          stalled=true
          finishing.resolve()
          await release.promise
        }
        return client.query(sql,args)
      },
      release:()=>client.release()
    }
  }} as unknown as Pool
  const service=startLiveRuntime(delayed,async(job,signal)=>{
    if(first){first=false;old.resolve({rev:job.rev,signal})}
    else newer.resolve(signal)
    return new Promise<LiveRun>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  })
  try{
    const earlier=await old.promise
    await pool.query("UPDATE live_jobs SET ready_at=clock_timestamp()-interval '1 second' WHERE id=$1",[created.id])
    service.kick()
    const current=await newer.promise
    await finishing.promise
    assert.ok(earlier.signal.aborted)
    service.cancel(created.id,earlier.rev)
    assert.equal(current.aborted,false,'过时取消不能停止新一轮')
    const stopping=service.close().then(()=>{closed=true})
    await wait(100)
    assert.equal(current.aborted,true)
    assert.equal(closed,false,'旧事务仍在等待交付检查，不能提前报告关闭成功')
    release.resolve()
    await stopping
    assert.equal(closed,true)
    const job=(await readLive(pool,session)).jobs[0]
    assert.equal(job.status,'queued')
    assert.deepEqual(job.runs,[])
  }finally{
    release.resolve()
    await service.close()
  }
})
