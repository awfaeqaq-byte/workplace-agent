import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {after,before,test} from 'node:test'
import Fastify from 'fastify'
import type {LiveJob} from '../shared/live.ts'
import type {RuntimeOverview} from '../shared/runtime-overview.ts'
import {initSchema,type Context} from '../server/store.ts'
import {initTeams} from '../server/team/session.ts'
import {registerBridge} from '../server/bridge/index.ts'
import {initHandoffs} from '../server/live/handoff.ts'
import {initLiveStore} from '../server/live/store.ts'
import {initStudio} from '../server/kernel/store.ts'
import {markAutomaticMeeting,meetingReport} from '../server/meetings/followup.ts'
import {decideCase,rememberRun} from '../server/live/notebook.ts'
import {registerRuntimeOverview} from '../server/runtime/overview.ts'

const dir=await mkdtemp(join(resolve(tmpdir()),'nx-overview-'))
process.env.NEXUS_DATA_DIR=dir
delete process.env.NEXUS_BRIDGE_CONFIG
const {openCluster,localRoot}=await import('../server/postgres.ts')
let db:Awaited<ReturnType<typeof openCluster>>
const app=Fastify()
const user=():Context=>({tenant:randomUUID(),actor:'director',rev:1})
let current:Context
const query=(revision:string|undefined=String(current.rev))=>app.inject({
  method:'GET',url:'/v1/runtime/tasks',headers:revision?{'x-session-revision':revision}:{}
})
async function items(){
  const result=await query()
  assert.equal(result.statusCode,200,result.body)
  return result.json<RuntimeOverview>().items
}
async function session(){
  const s=user()
  await db.pool.query('INSERT INTO sessions(id) VALUES ($1)',[s.tenant])
  return s
}
async function job(s:Context,fields:Partial<LiveJob>={}){
  const body:LiveJob={id:randomUUID(),status:'active',nextAt:new Date(Date.now()+60000).toISOString(),
    createdAt:new Date().toISOString(),rev:1,goal:'私密职责',notes:'私密材料',query:'',urls:[],everyMinutes:60,runs:[],...fields}
  await db.pool.query('INSERT INTO live_jobs (id,tenant,scope,body) VALUES ($1,$2,$3,$4)',[body.id,s.tenant,'live-'+s.actor,body])
  return body
}
before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  assert.equal(db.reused,false)
  for(const init of [initSchema,initTeams,initLiveStore,initHandoffs,initStudio])await init(db.pool)
  await registerBridge(app,db.pool,async()=>current)
  registerRuntimeOverview(app,db.pool,async()=>current)
})
after(async()=>{
  await app.close()
  await db?.stop()
  await rm(dir,{recursive:true,maxRetries:4,retryDelay:180})
})

test('聚合必须核对当前身份版本、岗位和设备有效期，撤销与跨租户记录不出现',async()=>{
  current=await session()
  const allowed=await job(current)
  await job({...current,actor:'lin'})
  await job(await session())
  await job(current,{status:'revoked'})
  assert.equal((await query('')).statusCode,409)
  assert.equal((await query('2')).statusCode,409)
  const rows=await items()
  assert.deepEqual(rows.map(x=>x.href),['#/live?job='+allowed.id])
  assert.equal(rows[0].state,'waiting')
  assert.equal(rows[0].nextAt,Date.parse(allowed.nextAt!))
  assert.doesNotMatch(JSON.stringify(rows),/私密|tenant|device/)
  const {tenant}=current
  await db.pool.query("INSERT INTO team_spaces(tenant,name,owner_actor) VALUES ($1,'team','director')",[tenant])
  const device=randomUUID()
  const {rows:[{rev}]}=await db.pool.query("INSERT INTO team_devices(id,tenant,actor,label,secure) VALUES ($1,$2,'director','test',true) RETURNING rev",[device,tenant])
  current={...current,device,rev}
  assert.deepEqual(await items(),rows)
  await db.pool.query('UPDATE team_devices SET ended_at=now() WHERE id=$1',[device])
  assert.equal((await query()).statusCode,401)
  current={tenant,rev:1,actor:'guest'}
  assert.equal((await query()).statusCode,403)
  current={tenant,rev:1,actor:'director'}
  await db.pool.query('UPDATE sessions SET rev=2 WHERE id=$1',[tenant])
  assert.equal((await query()).statusCode,409)
})

test('已登记的会议职责只展示一次，到期复查后还需核实，凭证办结才算完成',async()=>{
  current=await session()
  const id=randomUUID(),now=Date.now(),due=new Date(now-5000).toISOString()
  const j=await job(current,{id,goal:'会议后核对许宁的合同事项。到约定时间提醒我核实进度和凭证。',
    notes:'会议核查 '+randomUUID()+'/'+id+'\n提醒时间（北京时间） 2030-01-03 15:00\n许宁　我明天下午三点前核对内部合同。',
    everyMinutes:1440,reviewAt:due,createdAt:due})
  const save=()=>db.pool.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[j,id])
  assert.equal((await items())[0].source,'live')
  markAutomaticMeeting(j)
  const report=meetingReport(j,now)!
  rememberRun(j,report)
  j.runs.push(report)
  await save()
  const before=await items()
  assert.equal(before.length,1)
  assert.equal(before[0].source,'meeting')
  assert.equal(before[0].state,'review')
  assert.doesNotMatch(JSON.stringify(before),/许宁|合同|会议核查 |meetingProof|notes/)
  decideCase(j,{op:'case',id,rev:j.rev,key:j.book!.cases[0].key,action:'close',receipt:'凭证记录 CV103 已确认签收'},now+1000)
  await save()
  const [done]=await items()
  assert.equal(done.state,'done')
  assert.equal(done.id,before[0].id)
  assert.equal(done.nextAt,undefined)
  assert.equal(done.updatedAt,now+1000)
  assert.doesNotMatch(JSON.stringify(done),/CV103/)
})

test('执行委托、复算、持续调查和企业操作只读汇总，回执不明不会自动重发',async()=>{
  current=await session()
  const {tenant}=current,updated=new Date().toISOString()
  const run=randomUUID(),watch=randomUUID(),action=randomUUID()
  const live=await job(current,{status:'running'})
  await db.pool.query(`INSERT INTO studio_runs(id,tenant,scope,key,digest,identity,body)
    VALUES ($1,$2,'studio-director',$3,'secret',$4,$5)`,[run,tenant,randomUUID(),current,
      {status:'done',mode:'summarize',updated,answer:'私密模型输出',goal:'私密委托'}])
  await db.pool.query(`INSERT INTO studio_watches(id,tenant,scope,request,digest,identity,version,body)
    VALUES ($1,$2,'studio-director','1','secret',$3,$4,$5)`,[watch,tenant,current,randomUUID(),
      {status:'waiting',updated,next:new Date(Date.now()+90000).toISOString(),output:'私密表格'}])
  await db.pool.query(`INSERT INTO bridge_out(id,tenant,scope,job,source_rev,kind,target,message,digest,endpoint,status)
    VALUES ($1,$2,'live-director',$3,1,'ticket_note','secret','私密内容','secret','secret','unknown')`,[action,tenant,live.id])
  const rows=await items()
  assert.deepEqual(rows.map(x=>[x.href,x.state]),[
    ['#/live?job='+live.id,'running'],['#/bridge?action='+action,'review'],
    ['#/studio?watch='+watch,'waiting'],['#/studio?run='+run,'done']
  ])
  assert.doesNotMatch(JSON.stringify(rows),/私密|secret|target|digest|receipt/)
  assert.deepEqual(await items(),rows)
  await db.pool.query("UPDATE live_jobs SET body=jsonb_set(body,'{status}','\"revoked\"') WHERE id=$1",[live.id])
  assert.deepEqual((await items()).map(x=>x.source),['studio','studio'])
})

test('只采用受控类别，待确认标出有效期，不把已过期或其他设备请求当成本机可批',async()=>{
  current=await session()
  await job(current,{research:{topic:'equipment',subject:'私密产品',provider:'bing',confirmed:true,domains:[],budget:3}})
  const updated=new Date().toISOString(),expires=new Date(Date.now()+60000).toISOString()
  for(const [rev,expiry] of [[1,expires],[2,expires],[1,updated]] as const){
    await db.pool.query(`INSERT INTO studio_runs(id,tenant,scope,key,digest,identity,body)
      VALUES ($1,$2,'studio-director',$3,'secret',$4,$5)`,[randomUUID(),current.tenant,randomUUID(),{...current,rev},
        {status:'approval',mode:'mcp',updated,approval:{expires:expiry,args:'私密参数'}}])
  }
  const result=await query()
  assert.match(String(result.headers['cache-control']),/no-store/)
  const {items:rows,truncated}=result.json<RuntimeOverview>()
  assert.equal(truncated,undefined)
  assert.match(rows.find(x=>x.source==='live')!.title,/设备/)
  const review=rows.filter(x=>x.state==='review')
  assert.equal(review.length,2)
  assert.ok(review.every(x=>x.expiresAt===Date.parse(expires)&&x.detail.includes('北京时间')))
  assert.equal(review.filter(x=>x.detail.includes('原设备')).length,1)
  assert.equal(rows.filter(x=>x.state==='stopped').length,1)
  assert.doesNotMatch(result.body,/私密|secret|args/)
})

test('超过窗口时仍能打开正在提交的旧动作，受限历史不进入总览也不触发截断提示',async()=>{
  current=await session()
  const {tenant}=current
  const {rows}=await db.pool.query<{id:string;status:string}>(`
    INSERT INTO bridge_out(id,tenant,scope,source_rev,kind,target,message,digest,endpoint,status,updated)
    SELECT gen_random_uuid(),$1,'live-director',0,'ticket_note','secret',
      CASE WHEN n=1 THEN '' ELSE '私密' END,n::text,'secret',CASE WHEN n=0 THEN 'sending' ELSE 'confirmed' END,
      now()+n*interval '1 second' FROM generate_series(0,61) n RETURNING id,status`,[tenant])
  const active=rows.find(x=>x.status==='sending')!.id
  const response=(await query()).json<RuntimeOverview>()
  assert.equal(response.items.length,61)
  assert.equal(response.truncated,undefined)
  assert.equal(response.items[0].href,'#/bridge?action='+active)
  const view=await app.inject({method:'GET',url:'/v1/bridge',headers:{'x-session-revision':'1'}})
  assert.equal(view.statusCode,200)
  assert.deepEqual(new Set(view.json().outbox.map((v:{id:string})=>v.id)),
    new Set(response.items.map(v=>v.id.slice('action:'.length))))
  await db.pool.query("UPDATE bridge_out SET message='可见记录' WHERE tenant=$1 AND message=''",[tenant])
  const expanded=(await query()).json<RuntimeOverview>()
  assert.equal(expanded.truncated,true)
  assert.deepEqual(expanded.items,response.items)
})

test('历史刷新不会挤掉仍可处理的预览和回执，撤权记录也不挤占可见名额',async()=>{
  current=await session()
  const {tenant}=current
  const {rows}=await db.pool.query<{id:string;digest:string}>(`
    INSERT INTO bridge_out(id,tenant,scope,source_rev,kind,target,message,digest,endpoint,status,expires,updated)
    SELECT gen_random_uuid(),$1,'live-director',0,'ticket_note','secret',
      CASE WHEN n>64 THEN '' ELSE '私密' END,n::text,'secret',
      CASE n WHEN 0 THEN 'pending' WHEN 1 THEN 'unknown' WHEN 2 THEN 'preview'
        WHEN 3 THEN 'preview' ELSE 'confirmed' END,
      now()+CASE WHEN n=3 THEN -1 ELSE 1 END * interval '1 hour',
      now()+n*interval '1 second' FROM generate_series(0,125) n RETURNING id,digest`,[tenant])
  const idOf=(n:number)=>rows.find(r=>r.digest===String(n))!.id
  const result=await query()
  assert.equal(result.statusCode,200)
  assert.doesNotMatch(result.body,/私密|secret/)
  const overview=result.json<RuntimeOverview>()
  assert.equal(overview.truncated,true)
  const visible=new Map(overview.items.map(it=>[it.href,it.state]))
  assert.equal(visible.size,63)
  assert.equal(visible.get('#/bridge?action='+idOf(0)),'review') // no live connector or automatic check
  assert.equal(visible.get('#/bridge?action='+idOf(1)),'review')
  assert.equal(visible.get('#/bridge?action='+idOf(2)),'review')
  for(const n of [3,4,65,125])assert.ok(!visible.has('#/bridge?action='+idOf(n)))
  const detail=await app.inject({method:'GET',url:'/v1/bridge',headers:{'x-session-revision':'1'}})
  assert.equal(detail.statusCode,200)
  const readable=detail.json().outbox.filter((row:{message:string})=>row.message)
  assert.deepEqual(new Set(readable.map((row:{id:string})=>'#/bridge?action='+row.id)),new Set(visible.keys()))
  await db.pool.query("UPDATE bridge_out SET status='confirmed' WHERE tenant=$1 AND digest='0'",[tenant])
  assert.ok(!(await items()).some(row=>row.href==='#/bridge?action='+idOf(0)))
})

test('超过两百条运行中事项时仍保留未决回执和等待核对的事项',async()=>{
  current=await session()
  await db.pool.query(`INSERT INTO live_jobs(id,tenant,scope,body)
    SELECT gen_random_uuid(),$1,'live-director',jsonb_build_object('status','running','createdAt',now())
      FROM generate_series(1,201)`,[current.tenant])
  await db.pool.query(`INSERT INTO bridge_out(id,tenant,scope,source_rev,kind,target,message,digest,endpoint,status)
    SELECT gen_random_uuid(),$1,'live-director',0,'ticket_note','x','私密',value,'a',value
      FROM unnest(ARRAY['unknown','pending','confirmed']) value`,[current.tenant])
  const result=(await query()).json<RuntimeOverview>()
  assert.equal(result.truncated,true)
  assert.equal(result.items.length,203)
  assert.deepEqual(result.items.slice(-2).map(it=>it.state),['review','review'])
})

test('历史过多时优先展示正在运行的职责，不静默截断',async()=>{
  current=await session()
  const {tenant}=current
  await db.pool.query(`INSERT INTO live_jobs(id,tenant,scope,body)
    SELECT gen_random_uuid(),$1,'live-director',jsonb_build_object('status','paused','createdAt',now())
    FROM generate_series(1,201)`,[tenant])
  const running=await job(current,{status:'running',createdAt:'2000-01-01T00:00:00.000Z'})
  const result=(await query()).json<RuntimeOverview>()
  assert.equal(result.items[0].href,'#/live?job='+running.id)
  assert.equal(result.items.length,200)
  assert.equal(result.truncated,true)
  await db.pool.query(`UPDATE live_jobs SET body=jsonb_set(body,'{status}','"running"') WHERE tenant=$1`,[tenant])
  const active=(await query()).json<RuntimeOverview>()
  assert.equal(active.items.length,202)
  assert.equal(active.truncated,undefined)
  assert.ok(active.items.every(x=>x.state==='running'))
})

test('补查沿用约定，展示下一次核查时刻，改约和暂停后不展示旧安排',async()=>{
  current=await session()
  const reviewAt=new Date(Date.now()-3000).toISOString()
  const retryAt=new Date(Date.now()+15000).toISOString()
  const reviewRecovery={state:'scheduled' as const,reviewAt,attempts:0,retryAt}
  const entry=await job(current,{status:'failed',reviewAt,reviewRecovery})
  const row=(await items())[0]
  assert.match(row.detail,/补查/)
  assert.equal(row.nextAt,Date.parse(retryAt))
  assert.equal(row.state,'review')
  await job(current,{reviewAt:retryAt,reviewRecovery})
  await job(current,{status:'paused',reviewAt,reviewRecovery})
  await job(current,{status:'failed',reviewAt,reviewRecovery:{state:'exhausted',attempts:2,reviewAt}})
  const other=(await items()).filter(r=>r.id!=='job:'+entry.id)
  assert.equal(other.filter(r=>r.detail.includes('补查')).length,1)
  assert.ok(other.some(r=>r.state==='failed'&&r.detail.includes('补查')))
})

test('已取得补查记录时保留原提醒和待核对状态，后续独立失败不显示旧成功',async()=>{
  current=await session()
  const reviewAt=new Date(Date.now()-60000).toISOString()
  const recoveredAt=new Date(Date.now()-500).toISOString()
  const pendingDue={at:reviewAt,text:'原提醒仅留在明细'}
  const reviewRecovery={state:'recovered' as const,reviewAt,attempts:1,recoveredAt}
  await job(current,{reviewAt,reviewedAt:reviewAt,reviewRecovery,pendingDue,createdAt:new Date(1).toISOString()})
  const row=(await items())[0]
  assert.equal(row.state,'review')
  assert.equal(row.updatedAt,Date.parse(reviewAt))
  assert.match(row.detail,/补查已取得记录/)
  assert.doesNotMatch(JSON.stringify(row),/原提醒仅留在明细/)
  const second=await job(current,{status:'failed',reviewAt,reviewedAt:reviewAt,reviewRecovery,pendingDue})
  assert.doesNotMatch((await items()).find(r=>r.id==='job:'+second.id)!.detail,/已取得/)
})
