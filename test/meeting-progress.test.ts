import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import type {LiveJob} from '../shared/live.ts'
import {identify,meetingDraft} from '../shared/meeting-desk.ts'
import {decideCase,rememberFailure,rememberRun} from '../server/live/notebook.ts'
import {confirmFollowup,markAutomaticMeeting,markConfirmedMeeting,meetingReport} from '../server/meetings/followup.ts'
import {meetingProgressItem} from '../server/meetings/progress.ts'
import {recoveryLabel} from '../shared/recovery-label.ts'

const due=Date.parse('2030-01-03T07:00:00.000Z')
const iso=(n:number)=>new Date(n).toISOString()
const job=():LiveJob=>{
  const id=randomUUID()
  return {id,goal:'会议后核对许宁的合同事项。到约定时间提醒我核实进度和凭证。',urls:[],query:'',
    notes:'会议核查 '+randomUUID()+'/'+id+'\n提醒时间（北京时间） 2030-01-03 15:00\n许宁　我明天下午三点前核对内部合同。',
    everyMinutes:1440,status:'active',reviewAt:iso(due),nextAt:iso(due),createdAt:iso(due-86_400_000),runs:[],rev:1}
}
function check(j:LiveJob,now:number){
  const run=meetingReport(j,now)!
  rememberRun(j,run)
  j.runs.unshift(run)
}
test('会后进度只认本岗已登记的会议职责，撤销、伪造标记、替换来源或修改目标后没有旧回执',()=>{
  const j=job()
  assert.equal(meetingProgressItem(j,due),undefined)
  markAutomaticMeeting(j)
  check(j,due-10_000)
  assert.equal(meetingProgressItem(j,due-500)?.state,'scheduled')
  for(const changed of [{status:'revoked' as const},{id:randomUUID()},{notes:j.notes+'。'},{goal:'另建调查'},
    {query:'无关资料'},{workFile:{name:'资料.txt',version:randomUUID(),confirmed:true as const}}]){
    assert.equal(meetingProgressItem({...j,...changed},due),undefined)
  }
})
test('到期、真正完成到点复查、只收到失败提醒和本人办结分开；不返回原话、凭证和旧来源',()=>{
  const j=job()
  markAutomaticMeeting(j)
  check(j,due-5000)
  assert.equal(meetingProgressItem(j,due+1)?.state,'due')
  const broken=structuredClone(j)
  rememberFailure(broken,due+1)
  assert.equal(broken.reviewedAt,j.reviewAt)
  assert.equal(meetingProgressItem({...broken,status:'failed'},due+5)?.state,'failed')
  assert.equal(meetingProgressItem(broken,due+5)?.checkedAt,undefined)
  check(j,due+500)
  const result=meetingProgressItem(j,due+501)!
  assert.equal(result.state,'reviewed')
  assert.equal(result.checkedAt,iso(due+500))
  assert.doesNotMatch(JSON.stringify(result),/内部合同|原话|meetingProof|book|notes|evidence|signal/)
  assert.equal(meetingProgressItem({...j,sourceEpoch:randomUUID()},due+600)?.checkedAt,undefined)
  assert.equal(meetingProgressItem({...j,status:'paused'},due+600)?.state,'paused')
  assert.equal(meetingProgressItem({...j,status:'paused'},due+600)?.checkedAt,undefined)
  const receipt='法务档案号 CV103 已确认签收'
  decideCase(j,{op:'case',id:j.id,rev:j.rev,key:j.book!.cases[0].key,action:'close',receipt},due+3000)
  const done=meetingProgressItem(j,due+3500)!
  assert.equal(done.state,'closed')
  assert.equal(done.closedAt,iso(due+3000))
  assert.equal(done.reviewAt,undefined)
  assert.ok(!JSON.stringify(done).includes('CV103'))
})

test('手工核实的职责可在原会议清除后继续跟进，只有当前约定匹配的成功轮次可以定位',()=>{
  const day='2030-01-02'
  const actor={tenant:randomUUID(),actor:'lin' as const,rev:1}
  const [item]=identify('林岚：我明天下午三点前核对报价。',day)
  const {goal,notes}=meetingDraft({...item,id:randomUUID()},randomUUID(),day)
  const confirmed=confirmFollowup(actor,{goal,notes,confirmed:true},due-2000)
  const j={...job(),goal,notes:confirmed.notes}
  markConfirmedMeeting(actor,j,randomUUID(),due-1500)
  check(j,due-1000)
  check(j,due+1000)
  check(j,due+2000)
  const report=meetingProgressItem(j,due+3000)!
  assert.equal(report.checkedAt,iso(due+1000))
  assert.match(report.title,/林岚.*报价/)
  assert.equal(meetingProgressItem({...j,runs:j.runs.slice(0,1)},due+3500)?.checkedAt,undefined)
  const updated=meetingProgressItem({...j,reviewAt:iso(due+5000)},due+3500)!
  assert.equal(updated.state,'scheduled')
  assert.equal(updated.checkedAt,undefined)
})

test('会议补查只显示当前约定的时间和次数，失败提醒、缺证、已补查与办结分别核对',()=>{
  const j=job()
  markAutomaticMeeting(j)
  check(j,due-2000)
  j.status='failed'
  rememberFailure(j,due)
  const current=()=>meetingProgressItem(j,due+20)!
  const pending=current()
  assert.equal(pending.state,'failed')
  assert.equal(pending.checkedAt,undefined)
  assert.ok(pending.recovery)
  assert.match(recoveryLabel(pending.recovery)!,/第 1 次本机补查/)
  assert.equal(pending.recovery.reviewRecovery?.retryAt,iso(due+60_000))
  Object.assign(j.reviewRecovery!,{privateNotes:'此字段只在原职责保留'})
  assert.doesNotMatch(JSON.stringify(current()),/内部合同|原话|privateNotes|只在原职责|meetingProof|notes|book|evidence/)
  rememberFailure(j,due+5000)
  assert.match(recoveryLabel(current().recovery!)!,/第 2 次本机补查/)
  rememberFailure(j,due+6000)
  assert.equal(current().recovery?.reviewRecovery?.state,'exhausted')
  assert.equal(current().recovery?.reviewRecovery?.retryAt,undefined)
  for(const status of ['paused','queued','running'] as const)
    assert.equal(meetingProgressItem({...j,status},due+6500)?.recovery,undefined)
  assert.equal(meetingProgressItem({...j,reviewAt:iso(due+9999)},due+6500)?.recovery,undefined)
  j.status='active'
  check(j,due+7000)
  const recovered=meetingProgressItem(j,due+8000)!
  assert.equal(recovered.state,'reviewed')
  assert.equal(recovered.closedAt,undefined)
  assert.equal(recovered.recovery?.reviewRecovery?.recoveredAt,recovered.checkedAt)
  assert.ok(recovered.recovery)
  assert.match(recoveryLabel(recovered.recovery)!,/仍需核实/)
  assert.equal(meetingProgressItem({...j,runs:[]},due+8000)?.recovery,undefined)
  assert.equal(meetingProgressItem({...j,sourceEpoch:randomUUID()},due+8000)?.recovery,undefined)
  decideCase(j,{op:'case',id:j.id,rev:j.rev,key:j.book!.cases[0].key,action:'close',receipt:'档案内部签收记录'},due+9000)
  const closed=meetingProgressItem(j,due+10_000)!
  assert.equal(closed.state,'closed')
  assert.equal(closed.recovery,undefined)
  assert.doesNotMatch(JSON.stringify(closed),/档案内部签收记录|内部合同/)
})
