import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { iso, scenarios, T, type Scenario, type Access, type Settings, type SalesView, type Status, type Decision, type Draft, type Evidence } from '../shared/sales.ts'
import { fail, record, notify, type Client, type Context } from './store.ts'
import { scanFeed, configure } from './samples.ts'
import { claimSlot, createDefaultProactiveJob } from './upstream/openclaw/schedule.ts'
import { permitted } from './upstream/radar/review.ts'
import { isSalesReviewEnabled } from './eval/review.ts'
import { containsSecretLike } from './upstream/orca/support.ts'

export type Task={
  tenant:string;scope:string;case_id:string;generation:string;revision:number;lease_epoch:number;expires_at:Date|null
  status:Status; sim_min:number; due_at:number|null; pending:string[];playback_at:Date|null
  body:{
    scenario:Scenario;access:Access;config:Settings;noticeVersion:number;revisedAt?:number;result:Decision;
    runs:number;toolCalls:number;attempts:number;watch:SalesView['watch'];sourcePolls:number
    lastCallback?:string;versionCount:number;scope:'all'|'L2';job:ReturnType<typeof createDefaultProactiveJob>
    error?:string;webVersion:number;rosterReady:boolean;seen:string[];reply?:string;connectorRecovered?:boolean
    evidenceOnly?:true;manualDraftOnly?:true
  }
}
const settings=z.strictObject({subject:z.string().trim().max(32).regex(/^[A-Za-z0-9-]*$/),project:z.enum(['L1','L2','L4']),product:z.enum(['输送机','订书机','起重机']),material:z.enum(['conveyor','stapler','crane']),callback:z.boolean(),canDraft:z.boolean(),available:z.boolean()})
const stamp={revision:z.number().int().min(1),generation:z.uuid()}
export const command=z.discriminatedUnion('op',[
  z.strictObject({...stamp,op:z.literal('reset'),scenario:z.enum(Object.keys(scenarios) as [Scenario,...Scenario[]]),config:settings.optional()}),
  z.strictObject({...stamp,op:z.enum(['poll','early','due','timer','callback','play','pause','revoke','restore','stop','narrow','revise','again','retry','patrol'])}),
  z.strictObject({...stamp,op:z.literal('draftRight'),enabled:z.boolean()}),
  z.strictObject({...stamp,op:z.literal('save'),id:z.string().max(80),version:z.number().int().positive(),content:z.string().trim().min(1).max(4000),reviewed:z.boolean()}),
])
export type Command=z.infer<typeof command>

export function fresh(tenant:string,scenario:Scenario='normal',input?:Settings):Task{
  const config=configure(scenario,input)
  const job=createDefaultProactiveJob('lin',Date.parse(iso(T.monday-30)),30*60_000,{enabled:true})
  const retired=!claimSlot(job,Date.parse(iso(T.monday)),'lin',true)
  if(retired) fail(409,'岗位巡检未启用')
  const task:Task={
    tenant,scope:'sales',case_id:'sales-01',generation:randomUUID(),revision:1,lease_epoch:0,expires_at:null,
    status:'pending',sim_min:T.monday,due_at:null,pending:['岗位巡检'],playback_at:null,
    body:{scenario,config,job,access:{active:true,canRead:true,canDraft:config.canDraft},noticeVersion:1,webVersion:1,
      result:{status:'pending',reason:'正在回看近七天的公开项目动态。',evidence:[]},
      versionCount:0,runs:0,toolCalls:0,attempts:0,watch:[],scope:'all',sourcePolls:1,rosterReady:scenario!=='roster',seen:[]}
  }
  task.body.watch=scanFeed(task)
  task.body.seen=task.body.watch.map(n=>n.id+':v1')
  return task
}
export async function load(c:Client,lock:boolean|'share'=false):Promise<Task>{
  const r=await c.query<Task>("SELECT * FROM tasks WHERE case_id='sales-01'"+(lock==='share'?' FOR SHARE':lock?' FOR UPDATE':''))
  if(!r.rowCount)fail(404)
  return r.rows[0]
}
export async function mark(c:Client,t:Task,kind:string,title:string,detail:string,extra:object={}){
  await record(c,t.tenant,'sales',t.generation,t.sim_min,kind,title,detail,extra)
}
export async function insertTask(c:Client,t:Task) {
  await c.query(`INSERT INTO tasks (tenant,generation,sim_min,status,pending,body)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant,scope,case_id) DO UPDATE SET
    generation=excluded.generation,revision=tasks.revision+1,lease_epoch=tasks.lease_epoch+1,
    expires_at=NULL,sim_min=excluded.sim_min,due_at=NULL,status=excluded.status,pending=excluded.pending,playback_at=NULL,
    body=excluded.body,updated_at=clock_timestamp()`,[t.tenant,t.generation,t.sim_min,t.status,t.pending,t.body])
  await mark(c,t,'scan','巡检发现扩建公告','回看七天内的公开动态，筛选扩建项目，在企业内部匹配客户。',{feed:t.body.watch})
  await notify(c,t.tenant,'sales')
}
export async function write(c:Client,t:Task,leased=false){
  // The condition is evaluated again when writing, including on a worker that held
  // the lease when it started but has since been superseded or timed out.
  const q=await c.query(`UPDATE tasks SET body=$1,status=$2,sim_min=$3,due_at=$4,pending=$5,
    expires_at=NULL,playback_at=$6,revision=revision+1,updated_at=clock_timestamp()
    WHERE tenant=$7 AND scope='sales' AND case_id='sales-01' AND generation=$8
    AND revision=$9 AND lease_epoch=$10 ${leased?'AND expires_at>clock_timestamp()':''}`,
    [t.body,t.status,t.sim_min,t.due_at,t.pending,t.playback_at,t.tenant,t.generation,t.revision,t.lease_epoch])
  if(q.rowCount!==1) fail(409,'任务版本或领取资格已过期')
  await notify(c,t.tenant,'sales')
}
export async function invalidate(c:Client,t:Task) {
  await c.query('UPDATE drafts SET active=false WHERE generation=$1 AND active',[t.generation])
  delete t.body.result.draft
}
export const hasScope=(t:Task)=>t.body.access.active && t.body.access.canRead && t.status!=='stopped'
export const nextDraftId=(t:Task)=>'draft-sales-01-v'+t.body.noticeVersion+'-'+(t.body.versionCount+1)
export const sourceSignature=(decision:Decision)=>JSON.stringify(decision.evidence.map(e=>[e.id,e.version]))
// Do not derive the latest version from the last *displayed* decision. Missing
// data and failed rounds can legitimately omit a previously checked source.
export async function latestEvidence(c:Client,t:Task,id:string){
  const r=await c.query<{version:number;body:Evidence}>(
    'SELECT version,body FROM evidence WHERE generation=$1 AND id=$2 ORDER BY version DESC LIMIT 1 FOR SHARE',
    [t.generation,id])
  return r.rows[0]
}
export const enqueue=(t:Task,reason:string)=>{if(!t.pending.includes(reason)) t.pending.push(reason)}
export function advanceTime(t:Task,op:'poll'|'early'|'timer'|'due'|'callback'|'again'|'patrol'){
  const b=t.body
  const before=t.sim_min
  let note='未发现资料更新，原复查时间保持不变。'
  if(op==='poll'){
    t.sim_min=Math.max(before,T.poll)
    b.sourcePolls++
    if(!b.rosterReady){
      b.rosterReady=true
      b.watch=scanFeed(t)
      enqueue(t,'名册补齐')
      note='客户名册已同步，对待核公告重新匹配。'
    }
  }else if(op==='patrol'){
    if(claimSlot(b.job,Date.parse(iso(before)),'lin',hasScope(t))){
      b.sourcePolls++
      b.watch=scanFeed(t)
      note='已完成岗位巡检，暂无新的扩建项目。'
    }else note='本时段已巡检，无需重复调查。'
  }else{
    if(op==='early')t.sim_min=Math.max(before,T.early)
    if(op==='due'||op==='timer')t.sim_min=Math.max(before,T.due)
    if(op==='callback')t.sim_min=Math.max(before,T.poll)
    if(op==='again' && t.due_at!==null)t.sim_min=Math.max(before,t.due_at)
    if(!b.rosterReady && t.sim_min>=T.poll){b.rosterReady=true;b.watch=scanFeed(t);enqueue(t,'名册补齐')}
    const isCallback=(op==='early'||op==='callback'||(op==='due'&&b.config.callback))
    if(isCallback && b.config.available && t.sim_min>=T.poll){
      // The callback is a locator and change token, never a way around the subject check.
      const key='crm:inquiry:'+(b.scenario==='corrected' && t.sim_min>=T.due?'2':'1')
      if(!b.seen.includes(key)){
        b.seen.push(key)
        if(!['review','silent','manual'].includes(t.status))enqueue(t,'询价回调')
        note=t.pending.length?'客户系统报告变更，只传入变更编号。':'本轮已有结论，未重复备稿。'
      }else note='同一回调已处理，不重复调查或保存草稿。'
      b.lastCallback=key
    }
    if(t.due_at!==null && t.sim_min>=t.due_at && ['waiting','retry'].includes(t.status)){
      enqueue(t,'到期复查')
      note=t.pending.length>1?'多个原因合并为同一轮核查。':'已到复查时间，公告未变也会回查客户系统。'
    }
  }
  return note
}
export async function stopTask(c:Client,t:Task,revoke:boolean){
  const b=t.body
  await invalidate(c,t)
  if(revoke) b.access.canRead=false
  b.access.active=false
  b.job.enabled=false
  b.result={status:'stopped',reason:revoke?'查阅权已撤回。':'委托已撤销，后台已停止取数和备稿。',evidence:[]}
  b.watch=[]
  delete b.reply
  delete b.evidenceOnly
  delete b.manualDraftOnly
  t.pending=[];t.playback_at=null;t.due_at=null;t.status='stopped'
  await mark(c,t,'stop',revoke?'撤回查阅权限':'本人取消委托','停止复查、隔离旧结果并冻结未执行的动作。')
}
export async function execute(c:Client,s:Context,raw:unknown,mode?:'chat-evidence') {
  if(!['director','lin'].includes(s.actor))fail(404)
  const a=command.parse(raw),t=await load(c,true),b=t.body
  if(!b.access.canRead && s.actor!=='director')fail(404)
  if(a.revision!==t.revision || a.generation!==t.generation)fail(409,'事项已经更新，请核对最新版本')
  if(s.actor!=='director' && !['save','stop','narrow','draftRight','revoke'].includes(a.op))fail(403,'请切换到演示员来控制模拟时钟')
  if(a.op==='reset'){
    if(a.scenario==='custom'&&!a.config)fail(400,'自定义样本缺少资料')
    await invalidate(c,t)
    return insertTask(c,fresh(s.tenant,a.scenario,a.config))
  }
  if(a.op==='restore'){
    if(b.access.canRead || t.status!=='stopped') fail(409)
    b.access.canRead=true
    b.result.reason='查阅权已恢复，原委托保持停止。重新演示需要新建委托。'
    await mark(c,t,'grant','恢复查阅权','旧委托仍然停止，未重新调查。')
  }else if(!hasScope(t))fail(409,'原委托已停止，需重新委托')
  else if(a.op==='stop'||a.op==='revoke'){
    await stopTask(c,t,a.op==='revoke')
  }else if(a.op==='draftRight'){
    b.access.canDraft=a.enabled
    if(!a.enabled)await invalidate(c,t)
    await mark(c,t,'grant',a.enabled?'允许私下备稿':'撤销备稿权','读取与建议独立保留，未授予外发权限。')
  }else if(a.op==='narrow'){
    b.scope='L2'
    if(b.noticeVersion>1){
      await invalidate(c,t)
      b.result={status:'pending',reason:'已应用新范围，重新核对公告。',evidence:[]}
      t.status='pending'
    }
    enqueue(t,'委托范围缩小')
    await mark(c,t,'grant','缩小至二号线','已排除其他产线，旧领取不能覆盖本次要求。')
  }else if(a.op==='revise'){
    if(b.noticeVersion!==1) fail(409,'已是最新公告')
    b.noticeVersion=2;b.revisedAt=t.sim_min;b.webVersion=2;b.seen.push('N8:v2')
    b.watch=scanFeed(t)
    await invalidate(c,t)
    t.status='pending';b.result={status:'pending',reason:'新版公告到达，旧结论已失效。',evidence:[]}
    enqueue(t,'公告更正')
    await mark(c,t,'change','扩建调整为四号线','公告已更新至第 2 版，重新核对产线和询价。')
  }else if(a.op==='save'){
    if(!b.access.canDraft||!permitted('update_draft','local')||b.result.draft!==a.id||t.status!=='review')fail(404)
    if(containsSecretLike(a.content))fail(400,'请勿在草稿中保存凭据')
    const r=await c.query(`UPDATE drafts SET content=$1,reviewed=$2,version=version+1
      WHERE id=$3 AND generation=$4 AND owner_id='lin' AND version=$5 AND active`,[a.content,a.reviewed,a.id,t.generation,a.version])
    if(!r.rowCount)fail(409,'草稿已变化，请重新打开')
    await mark(c,t,'draft',a.reviewed?'本人完成草稿复核':'私有草稿已保存','仅更新本人工作区，没有发送邮件。',{version:a.version+1})
  }else if(a.op==='play'||a.op==='pause'){
    if(a.op==='play' && t.sim_min>=T.due)fail(409,'当前演示已到达周二九点')
    t.playback_at=a.op==='play'?new Date(Date.now()+1800):null
  }else if(a.op==='retry'){
    if(!['manual','retry'].includes(t.status)||!b.error)fail(409)
    b.attempts=0;delete b.error
    if(b.scenario==='timeout')b.connectorRecovered=true
    t.status='pending'
    enqueue(t,'人工恢复')
  }else{
    if(t.pending.length) fail(409,'正在调查，请等这一轮结束')
    t.playback_at=null
    const note=advanceTime(t,a.op)
    if(b.scenario==='revoked' && t.sim_min>=T.due)await stopTask(c,t,true)
    else if(mode==='chat-evidence' && a.op==='due' && t.pending.length) {
      // Only an internal caller may suppress the ordinary demo template.
      // Persist it on the queued work so a replacement worker sees it too.
      b.evidenceOnly=true
      await mark(c,t,'chat','按对话请求核查客户资料','本轮仅查证。草稿需经本人确认后保存。')
    }
    else if(!t.pending.length)await mark(c,t,a.op==='poll'?'poll':'dedup',a.op==='poll'?'来源检查 · 公告未变':'未重复执行',note)
  }
  await write(c,t)
}

export async function getDraft(c:Client,t:Task,id:string){
  if(!hasScope(t) || !t.body.access.canDraft || t.body.result.draft!==id) fail(404)
  const row=(await c.query<Draft>(`SELECT id,version,content,reviewed,active FROM drafts
    WHERE generation=$1 AND id=$2 AND active AND owner_id='lin'`,[t.generation,id])).rows[0]
  if(!row) fail(404)
  return row
}
export async function project(c:Client,s:Context):Promise<SalesView|object> {
  if(s.actor==='zhou')return {aggregate:true,title:'东区待跟进客户',total:12,breakdown:[['林岚',3],['其余成员',9]],note:'主管可看本组汇总进度，私人草稿仅经办人可见。'}
  if(s.actor==='head')return {aggregate:true,title:'销售部待跟进客户',total:27,breakdown:[['东区',12],['西区',15]],note:'总监获准查看部门汇总，未开放客户明细。'}
  if(!['director','lin'].includes(s.actor))fail(404)
  const t=await load(c,'share'), b=t.body
  if(!b.access.canRead || !b.access.active){
    if(!b.access.canRead && s.actor!=='director')fail(404)
    return {rev:t.revision,generation:t.generation,redacted:true,status:'stopped',canRead:b.access.canRead,reason:b.result.reason}
  }
  const rows=await c.query(`SELECT seq,at_min,kind,title,detail,extra FROM activity
    WHERE generation=$1 ORDER BY seq DESC LIMIT 60`,[t.generation])
  const result=structuredClone(b.result)
  const draft=result.draft && b.access.canDraft?await getDraft(c,t,result.draft):null
  const v:SalesView={
    caseId:t.case_id,rev:t.revision,epoch:t.lease_epoch,generation:t.generation,at:t.sim_min,status:t.status,
    waitingWorker:!!t.pending.length,playing:!!t.playback_at,scenario:b.scenario,
    nextReviewAt:t.due_at,nextReviewUtc:t.due_at!==null?iso(t.due_at):null,runs:b.runs,sourcePolls:b.sourcePolls,draft,result,activity:rows.rows,
    access:b.access,watch:b.watch,toolCalls:b.toolCalls,attempts:b.attempts,noticeVersion:b.noticeVersion,
    canEdit:b.access.canDraft,canAdmin:s.actor==='director',diagnostic:b.error,
    capabilities:{mode:isSalesReviewEnabled()?'本机模型复核':'本地规则',workspace:'销售部'},narrow:b.scope==='L2',newestCallback:!!b.lastCallback
  }
  // The scenario editor is a separate, explicit simulator surface. Do not
  // pre-load Tuesday's inquiry or the expected outcome into the client.
  return v
}
