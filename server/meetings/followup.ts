import {createHash,randomUUID} from 'node:crypto'
import {z} from 'zod'
import type {LiveCommand,LiveJob,LiveRun,Mission} from '../../shared/live.ts'
import {identify,promiseText} from '../../shared/meeting-desk.ts'
import {meetingClaim,privateMeetingScope,reminderRoles} from '../../shared/meeting-minutes.ts'
import {sensitive} from '../chat/content.ts'
import {fail,type Client,type Context} from '../store.ts'

export {promiseText}

function quotedItems(quotes:string[],notes:string){
  const day=notes.split('\n',2)[1].slice(-10)
  return identify(quotes.map(q=>q.replace('　','：')).join('\n'),day)
}

// Automatic reminders keep the first and most recent quote. A manual
// review may also include the intervening revisions. A paused duty can
// only be replaced when its evidence is followed by a new correction.
function laterEvidence(previous:string,next:string,notes:string){
  const prior=previous.split('\n').map(promiseText),current=next.split('\n')
  if(current.length<=prior.length||promiseText(current.at(-1)!)===prior.at(-1))return false
  let matched=0
  for(const quote of current.slice(0,-1)){
    if(promiseText(quote)===prior[matched])matched++
  }
  if(matched!==prior.length)return false
  const [item]=quotedItems(current,notes)
  return item?.kind==='revised'&&item.quotes.length===current.length
}

// Both caption intake and manually confirmed drafts insert under the same
// room lock, with the current live role's RLS. Read in a separate statement
// after acquiring the lock so a concurrent commit is visible.
export async function meetingDutyExists(c:Client,s:Context,job:Pick<LiveJob,'id'|'notes'>){
  const claim=meetingClaim(job.notes,job.id)
  if(!claim)return false
  const {room,anchor,evidence}=claim
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[JSON.stringify([s.tenant,'live-'+s.actor,room])])
  const {rows}=await c.query<{id:string;notes:string;status:string}>(`
    SELECT id,body->>'notes' notes,body->>'status' status FROM live_jobs
    WHERE body->>'status'<>'revoked' AND (body->>'notes' LIKE $1 OR body->>'notes' LIKE $2)
  `,['会议跟进 '+room+'/%','会议核查 '+room+'/%'])
  return rows.some(old=>{
    const found=meetingClaim(old.notes,old.id)
    return found?.room===room&&promiseText(found.anchor)===promiseText(anchor)&&
      (old.status!=='paused'||!laterEvidence(found.evidence,evidence,job.notes))
  })
}

// A marker copied into a note is not an approval. The first, explicit
// confirmation stages only digests for a short time. The second click
// registers an ordinary, private duty under Live's transaction + retry key.
const approval='会议跟进范围　仅为本岗位记录核查和凭证，不代办，不通知他人。'
const lifetime=30*60_000
const prepared=new Map<string,{content:string;until:number;registration?:string}>()
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const actorKey=(s:Context,marker:string)=>hash([s.tenant,s.actor,s.rev,s.device,marker])
const evidence=(j:Pick<LiveJob,'goal'|'notes'>)=>hash([j.goal,j.notes])
const form=z.strictObject({
  confirmed:z.literal(true),goal:z.string().trim().min(2).max(300),notes:z.string().trim().min(1).max(30_000)
})
const expired='原会议核对已过期、内容已变或本机服务已重启。请回到会议跟进，重新核对原话后再登记。'
export function expireConfirmations(now:number){
  for(const [key,entry] of prepared)if(entry.until<=now)prepared.delete(key)
}
export function confirmFollowup(s:Context,body:unknown,now=Date.now()){
  if(s.actor==='guest'||s.actor==='status')fail(403,'当前岗位不可登记私人跟进。')
  const parsed=form.safeParse(body)
  if(!parsed.success)fail(422,'请先逐条确认需要跟进的会议原话。')
  const {goal,notes}=parsed.data
  const claim=meetingClaim(notes)
  const owner=notes.split('\n',3)[2]?.match(/^责任人　(.{1,46})$/)?.[1]
  if(!claim||!notes.startsWith('会议跟进 ')||notes.includes(approval)||sensitive(notes)||sensitive(goal)||
    /[\r\0]/.test(notes)||/[\r\n\0]/.test(goal)||notes.includes('\n会议跟进 ')||notes.includes('\n会议核查 ')||
    !notes.includes('\n建议先核对　')||!owner?.trim()||!goal.startsWith('跟进 '+owner+' 的事项。')||
    !goal.endsWith('。只提醒我核对进度和完成凭证，不代为执行或外发。'))
    fail(422,'请核对选中的一条原话、责任人和前置条件，移除敏感内容后重试。')
  const draft={goal,notes:notes+'\n'+approval}
  if(draft.notes.length>30_000)fail(422,'核对内容过长，请精简后再继续。')
  expireConfirmations(now)
  const key=actorKey(s,notes.split('\n',1)[0])
  if(prepared.size>=4096&&!prepared.has(key))fail(429,'待确认的会议较多，请稍后重试。')
  prepared.set(key,{content:evidence(draft),until:now+lifetime})
  return {notes:draft.notes}
}

// This field can only be stamped by the server. Live's strict input schema
// rejects it on create/update. A different job or a changed source cannot
// inherit the trust of the original. No external action is authorised here.
type Marked=LiveJob&{meetingProof?:string;meetingOriginalAt?:string}
const proof=(j:Pick<LiveJob,'id'|'goal'|'notes'>)=>hash(['meeting-v1',j.id,evidence(j)])
export function confirmedPersonalMeeting(job:Pick<Marked,'id'|'goal'|'notes'|'meetingProof'>){
  if(!job.meetingProof||job.meetingProof!==proof(job)||!job.notes.startsWith('会议跟进 '))return false
  const fields=job.notes.split('\n')
  return fields[2]==='责任人　我本人'&&fields.at(-2)===reminderRoles.mine&&fields.at(-1)===approval&&
    !fields.includes(reminderRoles.other)&&!!meetingClaim(job.notes,job.id)
}
function mark(job:Marked){
  if(job.reviewAt&&!job.meetingProof)job.meetingOriginalAt=job.reviewAt
  job.meetingProof=proof(job)
}
export function markConfirmedMeeting(s:Context,job:Marked,request?:string,now=Date.now()){
  if(!job.notes.startsWith('会议跟进 ')&&!job.notes.includes(approval))return
  const key=actorKey(s,job.notes.split('\n',1)[0])
  const pending=prepared.get(key)
  if(!pending&&!job.notes.includes(approval))return // unverified or legacy text
  if(!pending||pending.until<=now||pending.content!==evidence(job))fail(422,expired)
  if(!privateMeetingScope(job))fail(422,'会议核对只支持原话和固定间隔提醒。请移除其他来源、日历计划，或另建调查。')
  // The selected excerpts may themselves include a withdrawal even when
  // there is no previous automatic job to catch it in the duplicate check.
  const claim=meetingClaim(job.notes)
  if(!claim||quotedItems(claim.evidence.split('\n'),job.notes).some(item=>item.kind==='cancelled'))
    fail(422,'这项承诺已撤回或取消。请核对新的安排后重新登记。')
  if(job.reviewAt&&Date.parse(job.reviewAt)<=now)fail(422,'核查时间已过，请改到未来或清空时间后再登记。')
  // Allow a retry when the original transaction failed to commit. A fresh
  // request must not revive a deleted or revoked duty using the old approval.
  const registration=hash([request??job.id,job.everyMinutes,job.reviewAt])
  if(pending.registration&&pending.registration!==registration)
    fail(422,'这次会议确认已用于登记。请查看原职责。如需重新登记，请回到会议核对原话。')
  pending.registration=registration
  mark(job)
}
export function markAutomaticMeeting(job:Marked){
  mark(job)
}

function subject(job:Marked){
  if(!privateMeetingScope(job)||!job.meetingProof||job.meetingProof!==proof(job))return
  const claim=meetingClaim(job.notes,job.id)
  if(!claim)return
  const fields=job.notes.split('\n')
  const auto=fields[0].startsWith('会议核查 ')
  const owner=auto?claim.anchor.split('　')[0]:fields[2].slice('责任人　'.length)
  const condition=auto?'':fields.find(line=>line.startsWith('等待条件或限制　'))?.slice('等待条件或限制　'.length)??''
  const advice=auto?'核对最终交付物和验收凭证。':fields.find(line=>line.startsWith('建议先核对　'))?.slice('建议先核对　'.length)
  const quotes=claim.evidence.split('\n')
  const origin='meeting:'+hash([job.id,claim.room,claim.anchor]).slice(0,32)
  const task=job.book?.cases.find(c=>c.origin===origin)
  const action=(auto?job.goal.split('。')[0]:job.goal.slice(('跟进 '+owner+' 的事项。').length).split(' 条件与限制为')[0]
    .replace(/。只提醒我核对进度和完成凭证，不代为执行或外发。$/,'')).trim().replace(/[。！]+$/,'')
  const title=auto?action:owner+' · '+(action.startsWith('我')?'「'+action+'」':action)
  return {owner,condition,advice,quotes,origin,task,title}
}
export {subject as verifiedMeetingSubject}
const clock=(at:string)=>new Date(at).toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'})+'（北京时间）'
const shorten=(s:string,n:number)=>s.length>n?s.slice(0,n-1)+'…':s

// Dates, line numbers, quantities and prices in speech are evidence, never a
// spreadsheet. Neither quoted commitments nor a clock tick prove delivery.
export function meetingReport(job:LiveJob,now=Date.now()):LiveRun|undefined{
  if(!privateMeetingScope(job)||!(job.notes.startsWith('会议跟进 ')||job.notes.startsWith('会议核查 ')))return
  if(!meetingClaim(job.notes,job.id))return
  const at=new Date(now).toISOString()
  const info=subject(job)
  const due=!!job.reviewAt&&Date.parse(job.reviewAt)<=now
  const reviewAt=due&&job.reviewAt!==job.reviewedAt?job.reviewAt:undefined
  const report:LiveRun={goal:job.goal,at,summary:'',findings:[],changes:[],metrics:[],next:[],trace:[],warnings:[],reused:false,
    evidence:[{title:info?'会后核查依据':'本岗位留存的会议文字',url:'',excerpt:job.notes,digest:hash(job.notes),at}],
    ...reviewAt&&{reviewAt}}
  if(!info){
    report.summary=(due?'已到原约定核查时间。':'')+'这份会议文字未关联当前确认，不能据此认定事项已完成。'
    report.next.push('核对原职责和会议记录。新建带凭证的跟进前，先处理原有提醒，避免重复。')
    report.trace.push('保留原有时间安排，未按表格复算，未建立新的会议跟进。')
    return report
  }
  const {owner,condition,advice,quotes,origin,task,title}=info
  const closed=task?.state==='closed'
  const status=closed?'本人已登记核查凭证':due?'已到核查时间，待核实凭证':condition?'先核对前置条件':'等待核对完成凭证'
  report.steps=['核对原话与更正','检查提醒时间',status]
  report.signal=origin
  report.summary=shorten(title,120)+'。'+status+'。'
  report.findings.push('核查对象　'+owner+' [1]','原话　'+shorten(quotes[0],220)+' [1]')
  if(quotes.length>1)report.findings.push('后续更正　'+shorten(quotes.at(-1)!,220)+' [1]')
  if(condition)report.findings.push('前置条件　'+condition+' [1]')
  if(!closed){
    report.findings.push(job.reviewAt?'当前核查时间　'+clock(job.reviewAt):'未设置具体时间，按职责周期核查。')
    if(condition)report.next.push('先确认「'+condition+'」是否满足。未确认前，不能据此认定已履约。')
    if(advice)report.next.push(advice)
    report.next.push('核实后在「待跟进」登记凭证并办结，本条将暂停复查。时间有变可选择改期。')
  }else report.next.push('本条已有本人核对的凭证。若要再次跟进，请到「已处理」重新安排时间。')
  report.trace.push('只核对本岗位已确认的会议原话、条件和提醒时间。未联网、未通知他人，也未代表责任人办理业务。')
  if(job.runs[0]?.signal===origin)report.trace.push('沿用原核查事项，未另建待办。')
  return report
}

// The user already confirmed this one private reminder. Keep the single
// deadline in reviewAt, without a duplicate case timer or three-day expiry.
export function rememberMeeting(job:LiveJob,run:LiveRun){
  if(!run.signal?.startsWith('meeting:')||!job.book)return false
  const info=subject(job)
  if(!info||run.signal!==info.origin)return false
  // Current time belongs to the duty, not the immutable quotation. The case
  // and its export must reflect a reschedule made after this report.
  const basis=run.findings.filter(line=>line.endsWith(' [1]')).slice(0,5).map(s=>shorten(s,240))
  const caseDetails={title:shorten(info.title,195),basis}
  const task:Mission=info.task??{key:randomUUID(),origin:info.origin,goal:job.goal,...caseDetails,proposedAt:run.at,
    changedAt:run.at,expiresAt:run.at,state:'tracking' as const}
  if(!info.task)job.book.cases.unshift(task)
  if(task.state==='tracking'){
    Object.assign(task,caseDetails)
    task.reminded=!!job.reviewAt&&job.reviewedAt===job.reviewAt
  }
  return true
}
export function untouchedReminder(job:LiveJob,item:Mission){
  return item.origin.startsWith('meeting:')&&item.state==='tracking'&&item.changedAt===item.proposedAt&&!item.reminded&&
    !item.receipt&&subject(job)?.origin===item.origin
}
export function changeMeetingDeadline(job:LiveJob,item:Mission,action:Extract<LiveCommand,{op:'case'}>['action']){
  if(!item.origin.startsWith('meeting:')||subject(job)?.origin!==item.origin)return
  if(action==='close'){
    delete job.reviewAt
    delete job.reviewedAt
    job.status='paused'
    job.nextAt=null
    delete job.error
  }else if(action==='reschedule'||action==='reopen'){
    job.reviewAt=item.followAt
    delete item.followAt
    delete job.reviewedAt
  }
}
