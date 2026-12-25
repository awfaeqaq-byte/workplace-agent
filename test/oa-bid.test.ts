import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as oa from '../server/flows/oa.ts'
import * as bid from '../server/flows/bid.ts'

function refused(code: number, fn: () => unknown) {
  assert.throws(fn, (error: unknown) => error instanceof Error &&
    (error as Error & {statusCode: number}).statusCode === code)
}
// PostgreSQL jsonb does not promise object key order. Reorder all keys on
// restore so replay cannot accidentally depend on JSON.stringify(DB payload).
function restore<T>(input: T): T {
  return JSON.parse(JSON.stringify(input), (_key, value) => value !== null &&
    typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)))
      : value)
}
const event = {eventId:'oa-in-001',caseId:'OA-17',revision:1,customerId:'C-042',requestedDays:90}
const approval = {key:'approve-1',op:'approve',expectedRevision:6,artifactRevision:1}
function ticket(last=6) {
  let s = oa.ingest(null,event).state
  for (const [op, actor] of oa.workflow.slice(0,last-1)) {
    const saved = restore(s)
    const body = {key:op,op,expectedRevision:s.caseRevision,artifactRevision:1}
    const result = oa.step(s,body,actor)
    assert.equal(result.result.caseRevision,s.caseRevision + 1)
    assert.equal(result.state.event?.revision,1)
    assert.deepEqual(s,saved)
    s = restore(result.state)
  }
  return s
}
test('OA · 未建单对业务接口不可见，演示员和林岚保留接入入口',()=>{
  for (const role of ['director','lin','status','approver','finance','guest']) {
    assert.equal(oa.view(oa.initial(),role),null)
  }
  assert.equal(oa.desk(oa.initial(),'director')?.surface,'director')
  assert.equal(oa.desk(oa.initial(),'lin')?.surface,'single')
  assert.equal(oa.desk(oa.initial(),'guest'),null)
})
test('OA · 相同事件只建单一次，改参数或更换事件号不得顶替原票',()=>{
  const first=oa.ingest(null,event)
  assert.deepEqual(first.result,{eventId:event.eventId})
  const six=ticket()
  const replay=oa.ingest(six,restore(event))
  assert.deepEqual(replay.result,first.result)
  assert.deepEqual(replay.state,six)
  for(const changed of [{requestedDays:91},{revision:2},{customerId:'C-043'},{eventId:'new-01'}]) {
    refused(409,()=>oa.ingest(six,{...event,...changed}))
  }
  for(const invalid of [{requestedDays:0},{customerId:''},{eventId:' '},{actor:'approver'},{revision:'1'}]) {
    refused(400,()=>oa.ingest(null,{...event,...invalid}))
  }
})
test('OA · 单一工作台仅按部门和当前身份返回字段',()=>{
  const s=ticket()
  const sales=oa.view(s,'lin')!
  assert.equal(sales.status,'已核查')
  assert.equal(sales.adviceDays,60)
  assert.equal(sales.caseRevision,6)
  assert.equal(sales.artifactRevision,1)
  assert.equal(sales.requestedDays,90)
  assert.equal(sales.owner,'林岚')
  assert.ok(!('ledger' in sales) && !('approvedDays' in sales))
  const finance=oa.view(s,'finance')!
  assert.deepEqual(finance.ledger,[45,52,56])
  assert.ok(!('owner' in finance) && !('approvedDays' in finance))
  assert.deepEqual(oa.view(s,'status'),{status:'已核查'})
  for(const role of ['chen','zhou','boss','head','guest','legal','buyer']) {
    assert.equal(oa.view(s,role),null)
    assert.equal(oa.desk(s,role),null)
  }
  assert.ok(!JSON.stringify(oa.desk(s,'lin')).includes('ledger'))
  assert.ok(!JSON.stringify(oa.desk(s,'lin')).includes('approve-1'))
  refused(403,()=>oa.step(s,approval,'status'))
  refused(403,()=>oa.step(s,approval,'finance'))
  refused(403,()=>oa.step(s,approval,'lin'))
  refused(403,()=>oa.step(s,approval,'director'))
  refused(404,()=>oa.step(s,approval,'guest'))
})
test('OA · 批准 r6 的材料 v1 才生效，提交重试返回原签收，最新进度单独获取',()=>{
  const s=ticket()
  for(const bad of [{artifactRevision:6},{expectedRevision:5}]) {
    refused(409,()=>oa.step(s,{...approval,...bad},'approver'))
  }
  refused(400,()=>oa.step(s,{...approval,actor:'approver'},'approver'))
  const r=oa.step(s,approval,'approver')
  assert.equal(r.result.caseRevision,7)
  assert.equal(oa.view(r.state,'lin')?.approvedDays,90)
  assert.equal(oa.view(r.state,'lin')?.adviceDays,60)
  assert.equal(oa.view(r.state,'lin')?.notifiedCustomer,false)
  const moved=oa.step(r.state,{...approval,key:'move',op:'transfer',expectedRevision:7},'lin').state
  const retry=oa.step(restore(moved),restore(approval),'approver')
  assert.deepEqual(retry.result,r.result)
  assert.deepEqual(retry.state,moved)
  assert.equal(oa.view(retry.state,'approver')?.caseRevision,8)
  for(const bad of [{artifactRevision:6},{expectedRevision:8},{key:'other'},{op:'confirm'}]) {
    refused(409,()=>oa.step(moved,{...approval,...bad},'approver'))
  }
})
test('OA · 降权和撤权优先于旧操作的幂等回执，财务台账不受影响',()=>{
  let s=ticket()
  const old=s.log[0].request
  s=oa.apply(s,{type:'disclosure',level:'status'},'director')
  assert.deepEqual(oa.view(s,'lin'),{status:'已核查'})
  assert.deepEqual(oa.desk(s,'lin'),{surface:'status',card:{status:'已核查'}})
  refused(403,()=>oa.step(s,old,'lin'))
  s=oa.apply(s,{type:'disclosure',level:'revoked'},'director')
  assert.equal(oa.view(s,'lin'),null)
  assert.equal(oa.desk(s,'lin'),null)
  refused(404,()=>oa.step(s,old,'lin'))
  assert.deepEqual(oa.view(s,'finance')?.ledger,[45,52,56])
  refused(403,()=>oa.apply(s,{type:'disclosure',level:'full'},'lin'))
})
test('OA · 主管同意仍由林岚跟进，接收后陈远自行查阅，不继承私人笔记',()=>{
  const nine=ticket(9)
  assert.equal(oa.view(nine,'lin')?.owner,'林岚')
  assert.equal(oa.view(nine,'chen')?.owner,'林岚')
  const ten=ticket(10)
  assert.equal(oa.view(ten,'lin'),null)
  assert.equal(oa.view(ten,'chen')?.owner,'陈远')
  assert.equal(oa.view(ten,'chen')?.approvedRevision,1)
  assert.equal(oa.view(ten,'chen')?.notifiedCustomer,false)
  assert.ok(!JSON.stringify(oa.desk(ten,'chen')).includes('ledger'))
  refused(404,()=>oa.step(ten,nine.log[0].request,'lin'))
})
test('OA · 人工办理、补料、重复退回转人工、拒绝的分支不会悄悄审批',()=>{
  let s=oa.apply(oa.initial(),{type:'mode',mode:'human'},'director')
  s=oa.apply(s,{type:'toCheck',expectedRevision:0},'director')
  assert.equal(s.caseRevision,6)
  assert.equal(oa.view(s,'finance')?.mode,'human')
  refused(409,()=>oa.apply(s,{type:'toCheck',expectedRevision:0},'director'))
  refused(403,()=>oa.apply(oa.initial(),{type:'toCheck',expectedRevision:0},'lin'))
  let r=ticket(4)
  const op=(name:string,actor:string)=>oa.step(r,{op:name,key:name+r.caseRevision,expectedRevision:r.caseRevision,
    artifactRevision:1},actor).state
  assert.equal(op('reject','finance').phase,'rejected')
  r=op('requestInfo','finance')
  assert.equal(r.phase,'supplement')
  r=op('resubmit','lin')
  r=op('requestInfo','finance')
  assert.equal(r.phase,'manual')
  assert.equal(oa.view(r,'lin')?.approvedDays,undefined)
  assert.equal(oa.view(r,'lin')?.artifactRevision,1)
  refused(409,()=>oa.apply(r,{type:'toCheck',expectedRevision:r.caseRevision},'director'))
})

const route = ['register','friday','formal','submit','approve','authorize','queue','dispatch']
function send(s: bid.State, type: string, more: Record<string,unknown> = {}, actor='director') {
  const cmd = {type, expectedRevision:s.revision, controlEpoch:s.controlEpoch,
    ...(s.version ? {version:s.version}:{}), ...more}
  const before=restore(s)
  const next=bid.apply(s,cmd,actor)
  assert.deepEqual(s,before)
  return restore(next)
}
function run(end='dispatch') {
  let s=bid.initial()
  for (const type of route) {
    s=send(s,type)
    if(type===end)break
  }
  return s
}
test('投标 · 没有业务依据的口述、抄送和忽略推断都不触发外查，回执到后重验原委托',()=>{
  let s=bid.initial()
  for (const type of ['verbal','other','dismiss']) s=send(s,type)
  assert.equal(s.readCount,0)
  assert.equal(s.dismissed,true)
  assert.equal(s.nextReviewAt,null)
  const checked=send(s,'register')
  assert.equal(checked.cursor,83)
  assert.equal(checked.sources.length,1)
  assert.equal(checked.sources[0].lot,'01')
  assert.equal(checked.sources[0].version,2)
  assert.equal(checked.version,0)
  assert.equal(checked.nextReviewAt,'2026-12-18T01:00:00.000Z')
  const revoked=send(s,'stop')
  refused(409,()=>send(revoked,'register'))
  assert.deepEqual(bid.view(revoked,'lin'),{surface:'stopped',status:'已停止'})
})
test('投标 · 林岚可忽略推断或撤销委托，停止时取消排队，未知回执转人工',()=>{
  const dismissed=send(bid.initial(),'dismiss',{},'lin')
  assert.equal(dismissed.readCount,0)
  assert.equal(send(dismissed,'register',{},'lin').phase,'watch')
  for (const before of [dismissed,run('register'),run('queue'),run('dispatch')]) {
    refused(403,()=>send(before,'stop',{},'approver'))
    const stopped=send(before,'stop',{},'lin')
    assert.equal(stopped.phase,'stopped')
    assert.equal(stopped.permit,null)
    assert.equal(stopped.nextReviewAt,null)
    assert.equal(stopped.responseDueAt,null)
    assert.deepEqual(bid.view(stopped,'lin'),{surface:'stopped',status:'已停止'})
    assert.equal(bid.view(stopped,'approver'),null)
    if (before.phase==='queued') assert.equal(stopped.outbox.at(-1)?.status,'cancelled')
    if (before.phase==='unknown') assert.equal(stopped.outbox.at(-1)?.status,'manual')
    refused(409,()=>send(stopped,'register',{},'lin'))
    refused(409,()=>send(stopped,'dispatch',{},'lin'))
  }
})
test('投标 · 候选公示不能结案，周一假期顺延至当地周二九点',()=>{
  const baseline=run('friday')
  assert.equal(baseline.nextReviewAt,'2026-12-21T01:00:00.000Z')
  assert.equal(baseline.phase,'candidate')
  assert.equal(baseline.version,0)
  assert.equal(baseline.responseDueAt,null)
  const holiday=send(send(run('register'),'calendar'),'friday')
  assert.equal(holiday.nextReviewAt,'2026-12-22T01:00:00.000Z')
  const result=send(holiday,'formal')
  assert.equal(result.phase,'draft')
  assert.equal(result.version,1)
  assert.equal(result.nextReviewAt,null)
  assert.equal(result.responseDueAt,'2026-12-23T09:00:00.000Z')
  assert.equal(result.permit,null)
  assert.equal(result.outbox.length,0)
  assert.equal(bid.view(result,'approver'),null)
})
test('投标 · 同一公告乱序送达保持最新版本，独立标段互不覆盖',()=>{
  const row=run('register').sources[0]
  const other={...row,lot:'02',version:1}
  const all=bid.mergeSources([row],[other,{...row,version:1},row])
  assert.equal(all.length,2)
  assert.equal(all.find(r=>r.lot==='01')?.version,2)
  assert.ok(all.some(r=>r.lot==='02' && r.version===1))
})
test('投标 · 三次平台异常转人工，不能当作未中标',()=>{
  let s=run('register')
  for (let i=0;i<3;i++) s=send(s,'error')
  assert.equal(s.phase,'manual')
  assert.equal(s.nextReviewAt,null)
  assert.equal(s.errors,3)
  assert.equal(s.version,0)
  refused(409,()=>send(s,'reconcile',{outcome:'match'}))
})
test('投标 · 审批、单次代交、事务待发、平台回执分离',()=>{
  const drafted=run('formal')
  assert.equal(bid.view(drafted,'finance'),null)
  assert.equal(bid.view(drafted,'guest'),null)
  const submitted=send(drafted,'submit',{},'lin')
  assert.equal(bid.view(submitted,'approver')?.surface,'approval')
  refused(403,()=>send(submitted,'approve',{},'lin'))
  const reviewed=send(submitted,'approve',{},'approver')
  assert.equal(reviewed.permit,null)
  refused(409,()=>send(reviewed,'dispatch'))
  refused(409,()=>send(reviewed,'queue'))
  refused(403,()=>send(reviewed,'authorize',{},'approver'))
  const permitted=send(reviewed,'authorize',{},'lin')
  assert.equal(permitted.outbox.length,0)
  refused(409,()=>send(permitted,'dispatch'))
  const pending=send(permitted,'queue')
  assert.equal(pending.outbox.length,1)
  assert.equal(pending.outbox[0].attempts,0)
  assert.equal(pending.receipt,null)
  refused(409,()=>send(pending,'queue'))
  const sent=send(pending,'dispatch')
  assert.equal(sent.outbox[0].attempts,1)
  assert.equal(sent.phase,'unknown')
  refused(409,()=>send(sent,'dispatch'))
  refused(409,()=>send(sent,'edit'))
  refused(409,()=>send(sent,'queue'))
  const complete=send(sent,'reconcile',{outcome:'match'})
  assert.equal(complete.phase,'closed')
  assert.equal(complete.receipt?.actionId,'R-21')
  assert.equal(complete.responseDueAt,null)
  assert.equal(complete.permit,null)
  refused(409,()=>send(complete,'dispatch'))
})
for (const outcome of ['wrongVersion','wrongLot','wrongAction','wrongCompany','wrongProject','email','bidReceipt','unknown']) {
  test('投标 · '+outcome+' 不结案、不重发，原动作可继续对账',()=>{
    const s=send(run(),'reconcile',{outcome})
    assert.equal(s.phase,'unknown')
    assert.ok(s.responseDueAt)
    assert.equal(s.receipt,null)
    assert.equal(s.outbox[0].attempts,1)
    const complete=send(s,'reconcile',{outcome:'match'})
    assert.equal(complete.phase,'closed')
    assert.equal(complete.outbox[0].attempts,1)
    assert.equal(complete.outbox[0].checks,2)
  })
}
test('投标 · 多次不明转人工，确认未收且可防重才允许原编号重试一次',()=>{
  let s=run()
  for(let i=0;i<3;i++)s=send(s,'reconcile',{outcome:'unknown'})
  assert.equal(s.phase,'manual')
  assert.equal(s.outbox[0].attempts,1)
  refused(409,()=>send(s,'dispatch'))
  assert.equal(send(s,'reconcile',{outcome:'match'}).phase,'closed')
  assert.equal(send(run(),'reconcile',{outcome:'unsupported'}).phase,'manual')
  const again=send(run(),'reconcile',{outcome:'absent'})
  assert.equal(again.phase,'queued')
  const sent=send(again,'dispatch')
  assert.equal(sent.outbox.length,1)
  assert.equal(sent.outbox[0].actionId,'R-21')
  assert.equal(sent.outbox[0].attempts,2)
  assert.equal(send(sent,'reconcile',{outcome:'absent'}).phase,'manual')
})
test('投标 · 换稿后旧版本、旧控制编号及旧业务修订均不可投递',()=>{
  const pending=run('queue')
  const v2=send(pending,'edit',{draftBody:'确认函内容已更新'})
  assert.equal(v2.version,2)
  assert.equal(v2.approval,null)
  assert.equal(v2.permit,null)
  assert.equal(v2.outbox[0].status,'cancelled')
  assert.equal(v2.draftBody,'确认函内容已更新')
  refused(409,()=>send(v2,'dispatch'))
  refused(409,()=>send(v2,'submit',{version:1}))
  refused(409,()=>send(v2,'submit',{expectedRevision:pending.revision}))
  let next=v2
  for(const type of ['submit','approve','authorize','queue','dispatch'])next=send(next,type)
  assert.equal(next.outbox.length,2)
  assert.equal(next.outbox[1].actionId,'R-22')
  assert.equal(next.outbox[1].version,2)
  assert.equal(next.outbox[0].attempts,0)
})
test('投标 · 接管、换号、核验、休眠、重开后均拦截迟到的自动输入',()=>{
  const pending=run('queue')
  const handed=send(pending,'takeover')
  refused(409,()=>send(handed,'dispatch'))
  const blocked=send(handed,'oldClick',{controlEpoch:pending.controlEpoch})
  assert.equal(blocked.blocked,1)
  assert.equal(blocked.outbox[0].attempts,0)
  const changed=send(blocked,'differentAccount')
  refused(409,()=>send(changed,'dispatch'))
  const verified=send(changed,'verify')
  refused(409,()=>send(verified,'dispatch',{controlEpoch:pending.controlEpoch}))
  const slept=send(verified,'sleep')
  assert.equal(slept.accountVerified,false)
  const resumed=send(slept,'resume')
  refused(409,()=>send(resumed,'dispatch'))
  const restored=send(resumed,'verify')
  assert.equal(restored.version,1)
  assert.equal(restored.outbox.length,1)
  assert.equal(send(restored,'dispatch').phase,'unknown')
})
test('投标 · 本人已办理后取消待发，登录无法补足代交权',()=>{
  const self=send(send(run('queue'),'takeover'),'selfSubmit')
  assert.equal(self.outbox[0].status,'cancelled')
  assert.equal(self.outbox[0].attempts,0)
  assert.match(self.receipt!.actionId,/^MANUAL-/)
  refused(409,()=>send(self,'dispatch'))
  const approved=send(send(send(run('approve'),'takeover'),'return'),'verify')
  refused(409,()=>send(approved,'dispatch'))
  assert.equal(approved.permit,null)
})
test('投标 · 到期、撤权、伪造身份、错版、重放和不完整输入均无法驱动原请求',()=>{
  const pending=run('queue')
  const expired=send(pending,'expire')
  assert.equal(expired.outbox[0].status,'cancelled')
  refused(409,()=>send(expired,'dispatch'))
  const stopped=send(pending,'stop')
  refused(409,()=>send(stopped,'dispatch'))
  refused(400,()=>send(pending,'dispatch',{actor:'lin'}))
  refused(409,()=>send(pending,'dispatch',{version:2}))
  refused(409,()=>send(pending,'dispatch',{controlEpoch:2}))
  refused(403,()=>send(pending,'dispatch',{},'guest'))
  refused(400,()=>bid.apply(pending,{type:'dispatch'},'director'))
  refused(409,()=>send(send(pending,'dispatch'),'dispatch',{expectedRevision:pending.revision}))
  assert.equal(pending.outbox[0].attempts,0)
})
