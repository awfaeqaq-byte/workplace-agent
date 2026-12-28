import { test, before, after } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import type { Pool } from 'pg'
import { initSchema, tx, setScope, scoped, type Context } from '../server/store.ts'
import { fresh, insertTask, load, execute, project, getDraft, type Task } from '../server/sales.ts'
import { claim, commit, runRound, workOnce } from '../server/runner.ts'
import { T, nextNine, type Scenario, type SalesView } from '../shared/sales.ts'
import { apply,initial,view } from '../server/flows/memory.ts'
import { changeFlow,flowView } from '../server/flows.ts'
import { answerProgress } from '../server/progress.ts'
import { permitted } from '../server/upstream/radar/review.ts'
import { createDefaultProactiveJob,claimSlot } from '../server/upstream/openclaw/schedule.ts'
import { investigate } from '../server/harness.ts'
import { configure, sourceData } from '../server/samples.ts'

process.env.NEXUS_DATA_DIR='.local/runtime-tests'
delete process.env.NEXUS_LOCAL_REVIEW
const {openCluster}=await import('../server/postgres.ts')
const {createApi}=await import('../server/api.ts')
let db:Awaited<ReturnType<typeof openCluster>>,pool:Pool
let s:Context
const scope=(session:Context=s)=>async<T>(fn:Parameters<typeof scoped<T>>[3])=>scoped(pool,session,'sales',fn)
const snapshot=async()=>await scope()(c=>project(c,s)) as SalesView
async function seed(mode:Scenario='normal'){
  s={tenant:randomUUID(),actor:'director',rev:1}
  await tx(pool,async c=>{
    await c.query('INSERT INTO sessions(id) VALUES($1)',[s.tenant])
    await setScope(c,s.tenant,'sales')
    await insertTask(c,fresh(s.tenant,mode))
  })
}
async function play(mode:Scenario='normal'){
  await seed(mode)
  assert.ok(await workOnce(pool,'A'))
  return snapshot()
}
async function move(op:string,additional:object={}){
  const t=await scope()(c=>load(c))
  await scope()(c=>execute(c,s,{op,generation:t.generation,revision:t.revision,...additional}))
}
async function tick(op:string) {
  await move(op)
  const did=await workOnce(pool,'A')
  return {...await snapshot(),did}
}
const outcome=(t:Task)=>runRound(pool,t,AbortSignal.timeout(10000))
const fault=(status:number)=>(e:any)=>e?.statusCode===status
before(async()=>{
  db=await openCluster();pool=db.pool;await initSchema(pool)
  // The dedicated test cluster contains only synthetic test workspaces.
  await pool.query('DELETE FROM sessions')
})
after(async()=>{await db?.stop()})

test('真实 PostgreSQL · RLS 隔离租户与工作区',async()=>{
  await play()
  const other={...s,tenant:randomUUID()}
  await pool.query('INSERT INTO sessions(id) VALUES($1)',[other.tenant])
  await scope(other)(async c=>assert.equal((await c.query('SELECT * FROM tasks')).rowCount,0))
  await scoped(pool,s,'legal',async c=>assert.equal((await c.query('SELECT * FROM evidence')).rowCount,0))
  await assert.rejects(scope(other)(c=>c.query("INSERT INTO activity(tenant,scope,kind,title,detail) VALUES($1,'sales','a','b','c')",[s.tenant])),e=>(e as any).code==='42501')
  await tx(pool,async c=>{await c.query('SET LOCAL ROLE nexus_desk');assert.equal((await c.query('SELECT * FROM tasks')).rowCount,0)})
})

test('周一只读当时可见材料，不展示未来询价或原始配置',async()=>{
  const v=await play()
  assert.equal(v.runs,1);assert.equal(v.status,'waiting');assert.equal(v.nextReviewAt,T.due)
  assert.deepEqual(v.result.evidence.map(e=>e.id),['N8','C17'])
  assert.ok(!JSON.stringify(v).includes('Q17'))
  assert.ok(!('config' in v))
  assert.deepEqual(v.watch.map(n=>n.decision),['已过回看期','无扩建依据','核对候选 C17','不在本人范围'])
  assert.equal((await snapshot()).rev,v.rev)
  assert.equal((await snapshot()).nextReviewUtc,'2026-12-22T01:00:00.000Z')
})
test('R3a · 08:55 未到期不触发，09:00 无回调仍查到 Q17',async()=>{
  await play()
  const a=await tick('poll')
  assert.equal(a.at,T.poll);assert.equal(a.runs,1);assert.equal(a.did,false)
  const b=await tick('timer')
  assert.equal(b.runs,2);assert.equal(b.status,'review');assert.equal(b.draft?.id,'draft-sales-01-v1-1')
  assert.deepEqual(b.activity[0].extra.triggers,['到期复查'])
  assert.equal(b.nextReviewAt,null)
  assert.equal((await tick('callback')).runs,2)
})
test('R2 · 新回调与到期合并，再投两次也只有一稿',async()=>{
  await play()
  const a=await tick('due')
  assert.equal(a.runs,2)
  assert.deepEqual(a.activity[0].extra.triggers,['询价回调','到期复查'])
  assert.equal((await tick('callback')).draft?.id,a.draft?.id)
  assert.equal((await tick('callback')).runs,2)
  await scope()(async c=>assert.equal((await c.query('SELECT * FROM drafts')).rowCount,1))
})
test('H3a · 同名异主体静默，不读询价',async()=>{
  const v=await play('namesake')
  assert.equal(v.status,'silent');assert.equal(v.nextReviewAt,null);assert.ok(!v.draft)
  assert.equal(v.activity[0].extra.tools?.length,2)
  assert.equal((await tick('due')).runs,1)
})
test('H3a · 缺主体持续等待，早于原计划的回调不推迟预约',async()=>{
  await play('missing')
  const a=await tick('early')
  assert.equal(a.nextReviewAt,T.due); assert.equal(a.runs,2)
  assert.equal(a.result.evidence.length,2)
  const b=await tick('timer')
  assert.equal(b.runs,3);assert.equal(b.nextReviewAt,T.due+1440)
  assert.equal(b.activity[0].extra.tools?.some(x=>x.tool.includes('inquiry')),false)
})
test('R3b · 08:58 提前查到有效询价，禁备稿，九点不增加调查',async()=>{
  await play('noDraft')
  const a=await tick('early')
  assert.equal(a.status,'review');assert.ok(a.result.suggestion);assert.equal(a.draft,null)
  assert.equal(a.nextReviewAt,null)
  assert.equal(a.activity[0].extra.tools?.some(x=>x.tool==='saveDraft'),false)
  assert.equal((await tick('due')).runs,2)
})
for(const mode of ['wrong','corrected'] as const)test('R3b · 早到品名冲突后按原时刻再查 · '+mode,async()=>{
  await play(mode)
  const a=await tick('early')
  assert.equal(a.runs,2);assert.equal(a.result.evidence[2].id,'Q17');assert.equal(a.result.evidence[2].confirmed,false)
  assert.equal(a.nextReviewAt,T.due)
  const b=await tick('timer')
  assert.equal(b.runs,3);assert.equal(b.nextReviewAt,mode==='corrected'?null:T.due+1440)
  assert.equal(!!b.draft,mode==='corrected')
})
test('名册晚到仍可重核旧公告，只交付一次',async()=>{
  const a=await play('roster')
  assert.deepEqual(a.result.evidence.map(e=>e.id),['N8'])
  const b=await tick('poll');assert.equal(b.runs,2);assert.ok(b.draft)
  assert.equal((await tick('poll')).runs,2)
  assert.equal((await tick('due')).runs,2)
})
test('公告 v2 覆盖旧事实，不暴露作废稿与旧附件',async()=>{
  await play()
  const a=await tick('due')
  const b=await tick('revise')
  assert.equal(b.status,'waiting');assert.equal(b.result.evidence[0].version,2);assert.equal(b.draft,null)
  assert.equal(b.nextReviewAt,T.due+1440)
  await assert.rejects(scope()(async c=>getDraft(c,await load(c),a.draft!.id)),fault(404))
})
test('只改物料目录或产线均不能备稿',async()=>{
  for(const patch of [{material:'stapler'},{project:'L4'},{available:false}]){
    await play()
    await move('reset',{scenario:'custom',config:{...configure('normal'),...patch}})
    await workOnce(pool,'A')
    const b=await tick('due')
    assert.equal(b.status,'waiting');assert.equal(b.draft,null)
  }
})
test('权限撤回优先于到期和回调，恢复查阅不复活旧委托',async()=>{
  await play('revoked')
  await move('due')
  const v=await snapshot()
  assert.ok(!('runs' in v));assert.ok(!('draft' in v))
  assert.equal(await workOnce(pool,'A'),false)
  assert.equal((await scope()(c=>load(c))).body.runs,1)
  await assert.rejects(scope()(c=>project(c,{...s,actor:'lin'})),fault(404))
  await move('restore')
  await assert.rejects(move('callback'),fault(409))
})
test('技术错误单独记录，第三次交人工，恢复后重查',async()=>{
  await play('timeout')
  const a=await tick('due');assert.equal(a.status,'retry');assert.ok(a.diagnostic);assert.equal(a.attempts,1)
  const b=await tick('again');assert.equal(b.attempts,2);assert.equal(b.nextReviewAt,T.due+15)
  const c=await tick('again');assert.equal(c.status,'manual');assert.equal(c.nextReviewAt,null)
  const d=await tick('retry');assert.ok(d.draft);assert.equal(d.attempts,0)
  assert.equal(d.scenario,'timeout')
})
test('R3b · 样例的到期操作不模拟第二次回调',async()=>{
  await play('corrected')
  const a=await tick('early')
  assert.deepEqual(a.activity[0].extra.triggers,['询价回调'])
  const b=await tick('due')
  assert.deepEqual(b.activity[0].extra.triggers,['到期复查'])
  assert.equal(b.result.evidence[2].version,2)
  assert.ok(b.draft)
})
test('自定义四号线报价匹配更正公告，并且不沿用二号线建议',async()=>{
  await play()
  await move('reset',{scenario:'custom',config:{...configure('normal'),project:'L4'}})
  await workOnce(pool,'A')
  assert.equal((await tick('due')).draft,null)
  const b=await tick('revise')
  assert.match(b.draft!.content,/四号线/)
  assert.doesNotMatch(b.result.suggestion!,/二号线/)
})
test('两连接争抢同一工作，只有一个领取者',async()=>{
  await play();await move('due')
  const results=await Promise.all([claim(pool),claim(pool)])
  assert.equal(results.filter(Boolean).length,1)
  const t=results.find(Boolean)!
  await commit(pool,t,await outcome(t),'A')
  assert.equal((await snapshot()).runs,2)
})
for(const order of ['stale-first','stale-last'])test('J4a · 租约过期、重新领取、写回顺序 '+order,async()=>{
  await play();await move('due')
  const a=(await claim(pool))!,ao=await outcome(a)
  // Expire the first lease from a separate connection; no clock sleeps.
  await pool.query("UPDATE tasks SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant=$1",[s.tenant])
  await assert.rejects(commit(pool,a,ao,'A'),fault(409))
  const b=(await claim(pool))!,bo=await outcome(b)
  assert.equal(a.lease_epoch+1,b.lease_epoch)
  if(order==='stale-first')await assert.rejects(commit(pool,a,ao,'A'),fault(409))
  await commit(pool,b,bo,'B')
  if(order==='stale-last')await assert.rejects(commit(pool,a,ao,'A'),fault(409))
  const v=await snapshot()
  assert.equal(v.activity[0].extra.worker,'B')
  await scope()(async c=>assert.equal((await c.query('SELECT * FROM drafts')).rowCount,1))
})
test('调查中改变范围，旧版本和旧领取均不得回写',async()=>{
  await play();await move('due')
  const a=(await claim(pool))!,ao=await outcome(a)
  await move('narrow')
  await assert.rejects(commit(pool,a,ao,'A'),fault(409))
  const b=(await claim(pool))!
  assert.ok(b.revision>a.revision)
  await assert.rejects(commit(pool,{...a,revision:b.revision},ao,'A'),fault(409))
  await commit(pool,b,await outcome(b),'B')
  assert.equal((await snapshot()).narrow,true)
})
test('投递前撤权后，已计算的结果不能存入草稿',async()=>{
  await play();await move('due')
  const a=(await claim(pool))!,ao=await outcome(a)
  assert.ok(ao.draft)
  await move('revoke')
  await assert.rejects(commit(pool,a,ao,'A'),fault(409))
  await scope()(async c=>assert.equal((await c.query('SELECT * FROM drafts')).rowCount,0))
})
test('原文不符整笔回滚，不残留无来源草稿',async()=>{
  await play();await move('due')
  const a=(await claim(pool))!,ao=await outcome(a)
  ao.result.evidence.at(-1)!.quote='虚构订单'
  await assert.rejects(commit(pool,a,ao,'A'),fault(409))
  await scope()(async c=>assert.equal((await c.query('SELECT * FROM drafts')).rowCount,0))
  await move('stop')
})
test('写回前重新校验授权对象、完整证据链、建议和私稿，任一变化都不留半份记录',async()=>{
  await play();await move('due')
  const task=(await claim(pool))!
  const good=await outcome(task)
  const initial=await scope()(c=>c.query('SELECT id FROM evidence ORDER BY id'))
  assert.equal(good.result.status,'review')
  const changes:((x:typeof good)=>void)[]=[
    x=>{x.result.evidence=[]},
    x=>{x.result.evidence.pop()},
    x=>{x.result.evidence[1]=x.result.evidence[0]},
    x=>{x.result.evidence.reverse()},
    x=>{x.result.evidence[2].subject='OTHER'},
    x=>{x.result.evidence[0].project='L3'},
    x=>{x.result.evidence[2].confirmed=false},
    x=>{x.result.verification='model'},
    x=>{x.result.suggestion='已成交'},
    x=>{x.result.draft='unrelated'},
    x=>{x.draft='确认下单'},
    x=>{delete x.draft},
  ]
  for(const mutate of changes){
    const bad=structuredClone(good)
    mutate(bad)
    await assert.rejects(commit(pool,task,bad,'invalid'),fault(409))
  }
  await scope()(async c=>{
    assert.deepEqual((await c.query('SELECT id FROM evidence ORDER BY id')).rows,initial.rows)
    assert.equal((await c.query('SELECT id FROM drafts')).rowCount,0)
  })
  await commit(pool,task,good,'original')
  assert.equal((await snapshot()).draft?.content,good.draft)
})

test('同版证据已入库但原文冲突，拒绝提交后续建议及备稿',async()=>{
  await play();await move('due')
  const task=(await claim(pool))!
  const good=await outcome(task)
  await scope()(c=>c.query("UPDATE evidence SET body=body-'quote' WHERE generation=$1 AND id='N8'",[task.generation]))
  await assert.rejects(commit(pool,task,good,'stale'),fault(409))
  await scope()(async c=>assert.equal((await c.query('SELECT id FROM drafts')).rowCount,0))
  await move('stop')
})

test('公告超出委托时，真实的后续来源也不能随静默结论写入',async()=>{
  await play()
  await move('due');await move('revise');await move('narrow')
  const task=(await claim(pool))!
  const good=await outcome(task)
  assert.equal(good.result.status,'silent')
  assert.deepEqual(good.result.evidence.map(row=>row.id),['N8'])
  const more=structuredClone(good)
  more.result.evidence.push(sourceData(task,'C17')!,sourceData(task,'Q17')!)
  await assert.rejects(commit(pool,task,more,'unrequested'),fault(409))
  for(const patch of [{reason:'已确认下单'},{status:'waiting' as const},{evidence:[]},{verification:'model' as const}]){
    const bad=structuredClone(good)
    Object.assign(bad.result,patch)
    await assert.rejects(commit(pool,task,bad,'modified'),fault(409))
  }
  await commit(pool,task,good,'original')
  await scope()(async c=>assert.equal((await c.query("SELECT * FROM evidence WHERE id='Q17'")).rowCount,0))
})
test('连接器异常只接受已完成的授权前缀和受控错误信息',async()=>{
  await play('timeout');await move('due')
  const task=(await claim(pool))!
  const good=await outcome(task)
  assert.equal(good.result.status,'retry')
  const changed=structuredClone(good)
  changed.result.reason='已核实，可以直接保存。'
  await assert.rejects(commit(pool,task,changed,'modified'),fault(409))
  changed.result.reason=good.result.reason
  changed.result.evidence.reverse()
  await assert.rejects(commit(pool,task,changed,'reordered'),fault(409))
  await commit(pool,task,good,'original')
  assert.equal((await snapshot()).attempts,1)
})
for(const problem of ['older','same'] as const)test('已有更新版本或同版冲突会转人工且不再循环领取 · '+problem,async()=>{
  await play()
  await move('due')
  await scope()(async c=>{
    const t=await load(c)
    const src=sourceData(t,'Q17')!
    const version=problem==='older'?src.version+1:src.version
    await c.query('INSERT INTO evidence(tenant,generation,id,version,body) VALUES($1,$2,$3,$4,$5)',
      [t.tenant,t.generation,src.id,version,{...src,version,quote:'此前复核的另一份原文'}])
    assert.ok(!t.body.result.evidence.some(e=>e.id==='Q17'))
  })
  assert.equal(await workOnce(pool,'on-duty'),true)
  const view=await snapshot()
  assert.equal(view.status,'manual')
  assert.match(view.result.reason,/人工核实/)
  assert.equal(view.nextReviewAt,null)
  assert.equal(view.draft,null)
  assert.equal(await workOnce(pool,'second-worker'),false)
  await scope()(async c=>{
    const {rows}=await c.query("SELECT body FROM evidence WHERE id='Q17'")
    assert.equal(rows.length,1)
    assert.equal(rows[0].body.quote,'此前复核的另一份原文')
  })
})

test('已编辑的私稿不被重复回调覆盖，撤回备稿权后不再提供',async()=>{
  await play()
  const a=await tick('due')
  const edit={id:a.draft!.id,version:1,reviewed:true,content:'核对新规格'}
  await move('save',edit)
  await assert.rejects(move('save',edit),fault(409))
  const b=await tick('callback')
  assert.equal(b.draft?.content,edit.content)
  await move('draftRight',{enabled:false})
  const c=await snapshot()
  assert.equal(c.draft,null)
  assert.ok(c.result.suggestion)
  await assert.rejects(scope()(async q=>getDraft(q,await load(q),a.draft!.id)),fault(404))
})
test('真实数据库重启保留进度且只生成一稿',async()=>{
  const a=await play()
  await db.stop()
  db=await openCluster();pool=db.pool;await initSchema(pool)
  const b=await snapshot()
  assert.equal(a.rev,b.rev);assert.deepEqual(b.result,a.result);assert.equal(a.nextReviewAt,b.nextReviewAt)
  await move('due')
  await Promise.all([workOnce(pool,'A'),workOnce(pool,'B')])
  assert.equal((await snapshot()).runs,2)
  assert.equal((await tick('callback')).draft?.id,'draft-sales-01-v1-1')
})
test('取消信号在查询前生效，不启动工具',async()=>{
  let calls=0
  const input={caseId:'a',caseRevision:1,at:0,goal:'a',previous:[],scope:'all',triggers:[]}
  const read=async()=>{calls++;return undefined}
  await assert.rejects(investigate(input,{readPublic:read,readOwn:read},AbortSignal.abort()))
  assert.equal(calls,0)
})
test('OpenClaw 任务开关、Orca 只读限制与 Radar 私稿范围',()=>{
  const job=createDefaultProactiveJob('a',0,300)
  assert.equal(claimSlot(job,301,'a',true),false)
  job.enabled=true
  assert.equal(claimSlot(job,301,'b',true),false)
  assert.equal(claimSlot(job,301,'a',false),false)
  assert.equal(claimSlot(job,301,'a',true),true)
  assert.equal(claimSlot(job,302,'a',true),false)
  assert.ok(!permitted('read','read',{download:true}));assert.ok(!permitted('check','read',{join:true}))
  assert.ok(!permitted('create_draft','read'));assert.ok(permitted('create_draft','local'))
  assert.ok(!permitted('send_email','local'));assert.equal(nextNine(T.due),T.due+1440)
})
test('H5 · 有效来源可合并，版本冲突或撤权优先',()=>{
  const proposed=apply(initial(),{op:'propose'},'director')
  const merged=apply(proposed,{op:'merge'},'director')
  assert.equal(merged.pref.duplicates,1)
  assert.equal(merged.pref.sources.length,2)
  const changed=apply(proposed,{op:'change',hour:10},'lin')
  assert.equal(apply(changed,{op:'merge'},'director').pref.hour,10)
  const revoked=apply(proposed,{op:'disable'},'lin')
  assert.ok(!JSON.stringify(view(revoked,'lin')).includes('早九点'))
  assert.equal(view(apply(revoked,{op:'merge'},'director'),'lin')?.pref.hour,null)
})
test('H6 · Orca 去重和原事项互不干扰',async()=>{
  const a=await play()
  const ignored=apply(initial(),{op:'ignore'},'lin')
  const again=apply(ignored,{op:'rescan'},'lin')
  assert.ok(!view(again,'lin')?.suggestion)
  assert.ok(view(apply(again,{op:'after30'},'director'),'lin')?.suggestion)
  assert.equal((await snapshot()).nextReviewAt,a.nextReviewAt)
})
const prompt={op:'ask',text:'本周每天查远川。'}
test('R4 · 同一条问题按身份投影，查询不修改销售任务',async()=>{
  const start=await play()
  const ask=(desk:string,text:string)=>answerProgress(pool,s,{desk,text})
  const question='最近客户跟进情况怎么样？'
  assert.match((await ask('sales',question)).answer,/3 家客户/)
  const proof=await ask('sales','给我看看依据')
  assert.match(proof.answer,/N8/);assert.doesNotMatch(proof.answer,/Q17/)
  assert.equal((await snapshot()).rev,start.rev)
  await tick('due')
  assert.match((await ask('sales',question)).answer,/私有草稿/)
  assert.match((await ask('sales','发给客户')).answer,/无法执行/)
  for(const [actor,count] of [['zhou',12],['head',27],['guest',null]] as const){
    const {rows:[who]}=await pool.query('UPDATE sessions SET actor=$1,rev=rev+1 WHERE id=$2 RETURNING actor,rev,id AS tenant',[actor,s.tenant])
    const other=await answerProgress(pool,who,{desk:'sales',text:question})
    if(count)assert.match(other.answer,new RegExp(String(count)))
    else assert.doesNotMatch(other.answer,/[0-9]/)
    assert.doesNotMatch(JSON.stringify(other),/远川|Q17|N8|草稿|二号线/)
  }
})
test('H4 · 个人管家只用共享摘要，两件待办先请人选择，分享关闭即时失效',async()=>{
  const before=await play()
  const ask=()=>answerProgress(pool,s,{desk:'personal',text:'帮我接着昨天那件事。'})
  assert.match((await ask()).answer,/历史询价/)
  await remember(prompt)
  assert.equal((await ask()).options?.length,2)
  await remember({op:'share',value:false})
  assert.deepEqual((await ask()).basis,[])
  assert.equal((await snapshot()).nextReviewAt,before.nextReviewAt)
  assert.ok((await tick('due')).draft)
  assert.doesNotMatch(JSON.stringify(await ask()),/远川|询价|销售|二号线|已保存/)
})
const memoryView=async()=>await flowView(pool,s,'memory') as {rev:number;data:any}
const remember=async(cmd:object)=>{
  const {rev}=await memoryView()
  await changeFlow(pool,s,'memory',{rev,cmd})
  return (await memoryView()).data
}
test('H2 · 限期委托分离于下一轮样例，恢复查阅不重新订阅',async()=>{
  await play()
  assert.equal((await remember(prompt)).tracker,true)
  await move('revoke')
  assert.equal((await memoryView()).data.tracker,false)
  await move('restore')
  assert.equal((await memoryView()).data.lastPrompt,'')
  await move('reset',{scenario:'namesake'})
  await workOnce(pool,'A')
  const d=(await memoryView()).data
  assert.equal(d.tracker,false);assert.equal(d.lastPrompt,'');assert.equal(d.progress,null)
  assert.equal(d.readonlyShare,false);assert.equal(d.answer,'')
  assert.match((await remember(prompt)).answer,/不启动/)
  await move('reset',{scenario:'normal'});await workOnce(pool,'A')
  assert.equal((await memoryView()).data.tracker,false)
})
test('H2 · 限期委托逐日核对当前公告，过期结束，31天不会复活',async()=>{
  await play()
  await remember(prompt)
  await tick('revise')
  const read=await remember({op:'nextDay'})
  assert.match(read.answer,/第 2 版/)
  assert.equal(read.checks,2)
  assert.match((await remember({op:'nextDay'})).answer,/未发现/)
  await remember({op:'nextDay'})
  assert.equal((await remember({op:'nextDay'})).remaining,0)
  assert.equal((await remember({op:'nextDay'})).tracker,false)
  assert.equal((await remember(prompt)).tracker,false)
  await play();await remember(prompt);await remember({op:'ignore'})
  assert.equal((await remember({op:'after30'})).tracker,false)
  for(const op of ['nextDay','after30','propose','merge'])assert.throws(()=>apply(initial(),{op},'lin'),fault(403))
})
test('H2 · 明确请求、兴趣、转述与权属各自检查',()=>{
  for(const text of ['远川最近挺热闹','小张想每天查远川','这周每天帮我查远川吗？','不要每天查远川','“这周每天帮我查远川”']){
    assert.equal(apply(initial(),{op:'ask',text},'lin').tracker,false)
  }
  const cmd={op:'ask',text:'这周每天帮我查远川的扩建进展。'}
  assert.equal(apply(initial(),cmd,'lin',false).tracker,false)
  assert.equal(apply(initial(),cmd,'lin',true).tracker,true)
})

test('Fastify 会话、模拟登录、J5a 接口契约，拒绝跨站访问',async()=>{
  const app=await createApi(pool,0)
  try{
    const anon=await app.inject({method:'GET',url:'/v1/sales'})
    assert.equal(anon.statusCode,401)
    const lab=await app.inject({method:'GET',url:'/v1/session'})
    const cc=lab.cookies[0];const cookies={[cc.name]:cc.value}
    const api=(url:string,payload?:object)=>app.inject({method:payload?'POST':'GET',url:'/v1/'+url,cookies,payload})
    const actor=async(name:string)=>assert.equal((await api('demo/actor',{actor:name})).statusCode,200)
    const event={eventId:'event-1',caseId:'OA-17',revision:1,customerId:'C-042',requestedDays:90}
    assert.equal((await api('events',event)).statusCode,202)
    assert.equal((await api('events',event)).statusCode,202)
    assert.equal((await api('events',{...event,requestedDays:110})).statusCode,409)
    const current=(await api('flows/oa')).json()
    const cmd={type:'toCheck',expectedRevision:1}
    assert.equal((await api('flows/oa/command',{rev:current.rev,cmd})).statusCode,200)
    await actor('lin')
    const response=(await api('cases/OA-17')).json()
    assert.equal(response.adviceDays,60);assert.equal(response.ledger,undefined)
    await actor('approver')
    const step={op:'approve',key:'approve-once',expectedRevision:6,artifactRevision:1}
    const steps=(data:object)=>api('cases/OA-17/steps',data)
    assert.equal((await steps({...step,artifactRevision:6})).statusCode,409)
    assert.equal((await steps(step)).json().caseRevision,7)
    assert.equal((await steps(step)).json().caseRevision,7)
    assert.equal((await steps({...step,key:'new'})).statusCode,409)
    await actor('status')
    assert.deepEqual((await api('cases/OA-17')).json(),{status:'已核查'})
    assert.deepEqual((await api('flows/oa')).json(),{rev:0,data:{surface:'status',card:{status:'已核查'}}})
    assert.equal((await api('flows/oa/command',{rev:12,cmd:{type:'toCheck'}})).statusCode,403)
    assert.equal((await steps(step)).statusCode,403)
    await actor('guest')
    const blocked=await api('cases/OA-17')
    assert.equal(blocked.statusCode,404)
    assert.deepEqual(blocked.json(),(await api('cases/other')).json())
    assert.deepEqual((await api('sales')).json(),{})
    assert.equal((await api('demo/actor',{actor:'director',user:'admin'})).statusCode,400)
    assert.equal((await app.inject({method:'GET',url:'/v1/session',headers:{origin:'http://other.invalid'}})).statusCode,403)
    await actor('director')
    assert.equal((await api('flows/toString')).statusCode,404)
    assert.equal((await api('flows/oa/command',{rev:current.rev,cmd})).statusCode,409)
  }finally{await app.close()}
})
