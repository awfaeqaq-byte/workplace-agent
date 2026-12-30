import {createHash,randomUUID} from 'node:crypto'
import {fail,type Client,type Context} from '../store.ts'
import type {LiveJob} from '../../shared/live.ts'
import {ownLocalJob} from '../../shared/meeting-guests.ts'
import {matchesPreviousTime,meetingObjectLabel,namedSpeaker,sameMeetingObject} from '../../shared/meeting-desk.ts'
import type {Sharing} from './guests.ts'
import type {FeishuLine} from './feishu.ts'
import type {TranscriptLine} from '../../shared/meeting-minutes.ts'
import {markAutomaticMeeting,meetingDutyExists,promiseText,untouchedReminder} from './followup.ts'
import {dayAt,hasTranscript,roomLimits,statements,wall,type RoomInvite,type RoomView,type RoomNote,type Statement} from '../../shared/meeting-room.ts'

type RecordRef={id:string;owner:string;subject:string;quote:string;due:string;stamp:string;rev:number;active:boolean;fromAudio?:true}
export type Room={
  view:RoomView;events:Map<string,string>;holds:Set<string>;jobs:RecordRef[]
  permit?:{value:string;expires:number}
  transcript?:TranscriptLine[]
  feishuRows?:Map<string,{index:number;end?:number}>
  speechHolds?:Set<string>
  deliveryId?:string
  sharing?:Sharing
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
// Caption, speech and verification use the same UUID namespace even when
// one transport serializes an identifier with upper-case hex digits.
const remember=(r:Room,id:string,value:unknown)=>r.events.set(id.toLowerCase(),hash(value))
const stamp=(j:LiveJob)=>hash([j.goal,j.notes,j.reviewAt,j.everyMinutes,j.feed,j.urls,j.query,j.research,j.crm,j.policy,j.bid,j.onFileChange,
  j.onSignal,j.approved,j.book?.pinned||'',j.book?.cases.some(c=>c.state!=='suggested'&&c.state!=='expired'&&!untouchedReminder(j,c))??false,
  ...j.workFile?[['workFile',j.workFile]]:[],...j.calendar?[['calendar',j.calendar]]:[]])
const readable=(j?:LiveJob)=>ownLocalJob(j)
const scope=(s:Context)=>'live-'+s.actor
async function lock(c:Client,id:string){
  const {rows}=await c.query<{body:LiveJob}>('SELECT body FROM live_jobs WHERE id=$1 FOR UPDATE',[id])
  return rows[0]?.body
}
async function save(c:Client,job:LiveJob){
  const rev=job.rev++
  const {rowCount}=await c.query("UPDATE live_jobs SET ready_at=$1,body=$2 WHERE id=$3 AND body->>'rev'=$4",
    [job.nextAt,job,job.id,String(rev)])
  if(!rowCount)fail(409,'职责已更新，本段未处理。请刷新后重试。')
}
function start(job:LiveJob,at:string){
  job.status='queued'
  job.nextAt=at
  delete job.error
  delete job.fileCheckAt
}
// A participant can only rerun an already authorised local source. No
// transcript, host status or other department data is passed to the job.
export async function checkParticipantJob(c:Client,id:string,rev:number,expires:number){
  const job=await lock(c,id)
  if(!ownLocalJob(job)||job.rev!==rev)fail(409,'请选择当前岗位最新的、已启用且没有联网来源的职责。')
  if(Date.now()>=expires)fail(409,'本次参会授权已过期。')
  start(job,new Date().toISOString())
  await save(c,job)
}
function push(r:Room,at:string,data:Omit<RoomNote,'id'|'at'>){
  r.view.notes=[{...data,id:randomUUID(),at},...r.view.notes.slice(0,roomLimits.items-1)]
}
export async function openRoom(c:Client,grant:RoomInvite,now:number):Promise<Room>{
  if(grant.link){
    const target=await lock(c,grant.link.id)
    if(!readable(target)||target.rev!==grant.link.rev)fail(409,'请选择当前岗位正在跟进、没有联网配置的本机职责，并核对最新版本。')
  }
  return {events:new Map(),holds:new Set(),jobs:[],...hasTranscript(grant)?{transcript:[]}: {},view:{
    ...grant.minutes?{minutes:true as const}:grant.transcript?{transcript:true as const}:{},
    id:randomUUID(),rev:1,started:new Date(now).toISOString(),expires:new Date(now+roomLimits.hours*3600_000).toISOString(),
    state:'listening',auto:grant.auto,link:grant.link,batches:0,characters:0,created:0,notes:[]
  }}
}
async function related(c:Client,r:Room,item:Statement,at:string){
  const link=r.view.link!
  const note={owner:item.owner,subject:link.alias,quote:item.quote,jobId:link.id}
  const j=await lock(c,link.id)
  if(!readable(j))return push(r,at,{...note,jobId:undefined,state:'blocked',detail:'职责已暂停、变更范围或不可读，未重新调查。'})
  if(!item.changed||!link.recheck||r.view.checked)
    return push(r,at,{...note,state:'linked',detail:r.view.checked?'已使用本场一次复查额度。':'仅关联已选职责，没有重新调查。'})
  if(j.rev!==link.rev)return push(r,at,{...note,state:'conflict',detail:'原职责版本已改变，未沿用此前的读取授权。'})
  start(j,at)
  await save(c,j)
  r.view.checked=true
  push(r,at,{...note,state:'recheck',detail:'已安排重读该职责的本机资料。请在职责中核对本次实际读数。'})
}
function noteText(room:string,id:string,owner:string,quote:string,due:string,revision?:string){
  return ['会议核查 '+room+'/'+id,'提醒时间（北京时间） '+wall(due),owner+'　'+quote,revision?owner+'　'+revision:''].filter(Boolean).join('\n')
}
async function create(c:Client,s:Context,r:Room,item:Statement,at:string){
  const {owner,subject,quote}=item
  const due=item.due!
  const id=randomUUID()
  const job:LiveJob={
    id,goal:'会议后核对'+owner+'的'+meetingObjectLabel(quote,subject)+'事项。到约定时间提醒我核实进度和凭证。',urls:[],query:'',
    notes:noteText(r.view.id,id,owner,quote,due),reviewAt:due,everyMinutes:1440,
    status:'queued',createdAt:at,nextAt:at,runs:[],rev:1
  }
  if(await meetingDutyExists(c,s,job))
    return push(r,at,{owner,subject,quote,due,state:'conflict',detail:'这条原话已有跟进。请到会后进度核对原职责。'})
  markAutomaticMeeting(job)
  await c.query('INSERT INTO live_jobs(id,tenant,scope,ready_at,body) VALUES($1,$2,$3,$4,$5)',[id,s.tenant,scope(s),at,job])
  r.jobs.push({id,owner,subject,quote,due,rev:job.rev,stamp:stamp(job),active:true})
  r.view.created++
  push(r,at,{owner,subject,quote,due,state:'created',jobId:id,detail:'已建立本机核查提醒。未向发言人或第三方发送消息。'})
}
// The worker may have claimed and completed its first run (+1 or +2). Any
// edit, re-approval, pin, accepted item, changed scope, or later generation
// invalidates this permission. The conditional UPDATE also fences late work.
async function adjust(c:Client,r:Room,entry:RecordRef,item:Statement,at:string,revoke=false){
  const j=await lock(c,entry.id)
  const note={jobId:entry.id,owner:entry.owner,subject:entry.subject,quote:item.quote}
  const retired=!j||j.status==='revoked'||j.status==='paused'
  if(retired||j.rev<entry.rev||j.rev>entry.rev+2||stamp(j)!==entry.stamp||j.pendingDue||j.reviewedAt||
    !revoke&&Date.parse(entry.due)<=Date.parse(at)){
    if(retired)entry.active=false
    return push(r,at,{...note,state:'conflict',detail:retired?'职责已暂停、撤销或删除。':'职责已由本人处理、发生变化或已到期，未覆盖原安排。请到职责中核对。'})
  }
  if(item.kind==='cancel'||revoke){
    j.status='paused';j.nextAt=null
    await save(c,j)
    entry.active=false
    return push(r,at,{...note,state:'paused',detail:'已暂停本场创建的提醒。原始业务没有被取消。'})
  }
  const due=item.due!
  j.notes=noteText(r.view.id,j.id,entry.owner,entry.quote,due,item.quote)
  markAutomaticMeeting(j)
  j.reviewAt=due
  start(j,at)
  await save(c,j)
  const previous=entry.due
  Object.assign(entry,{due,stamp:stamp(j),rev:j.rev})
  push(r,at,{...note,due,state:'changed',detail:'本机核查从 '+wall(previous)+' 改至 '+wall(due)+'，保留原话和更正。'})
}

async function handle(c:Client,s:Context,r:Room,item:Statement,at:string,origin:'caption'|'audio'|'confirmed'='caption'){
  const {owner,subject,quote,due}=item
  const note={owner,subject,quote,due}
  if(item.kind==='reference')return related(c,r,item,at)
  if(item.kind==='ask')return push(r,at,{...note,state:'uncertain',detail:item.reason})
  // A one-off reminder never enables automatic changes by subsequent captions.
  if(!r.view.auto&&origin!=='confirmed')return item.kind==='create'?
    push(r,at,{...note,state:'suggested',detail:'本场仅提出建议，未保存到职责。'}):
    push(r,at,{...note,state:'uncertain',detail:'听到了变更，请核对原安排。未修改提醒。'})
  const active=r.jobs.filter(j=>j.active)
  const label=subject&&meetingObjectLabel(quote,subject)
  const same=active.filter(j=>{
    if(!subject)return item.kind==='adjust'
    if(j.subject!==subject)return false
    const prior=meetingObjectLabel(j.quote,subject)
    return label===subject||prior===subject||label===prior
  })
  const own=same.filter(j=>j.owner===owner)
  const collision=due&&active.find(j=>j.owner===owner&&j.due===due&&!same.includes(j))
  if(collision)return push(r,at,{...note,state:'conflict',detail:'同一时间已有「'+meetingObjectLabel(collision.quote,collision.subject)+'」待核查，请确认优先顺序。'})
  if(item.kind!=='create'){
    const previous=own[0]
    if(own.length!==1||!sameMeetingObject(previous.quote,quote,subject))
      return push(r,at,{...note,state:'conflict',detail:'没有唯一匹配的原发言人和事项，未改动任何提醒。'})
    if(origin==='audio'&&!previous.fromAudio)
      return push(r,at,{...note,state:'conflict',detail:'转写提到变更，已保留人工确认的提醒，请核对。'})
    // The sole automatic job may not be the last thing this speaker
    // discussed. A proposal that needed review could also be the target.
    if(!subject){
      const last=r.view.notes.find(n=>n.owner===owner)
      if(last?.jobId!==previous.id||last.state!=='created'&&last.state!=='changed')
        return push(r,at,{...note,state:'conflict',detail:'请在更正时间时说明是哪一项核查，已保留原提醒。'})
    }
    if(!matchesPreviousTime(quote,dayAt(at),wall(previous.due).replace(' ','T')))
      return push(r,at,{...note,state:'conflict',detail:'发言中的原时间与当前提醒不符，请核对最新安排。'})
    return adjust(c,r,previous,item,at)
  }
  if(same.length){
    if(own.length===1&&promiseText(own[0].quote)===promiseText(quote)&&own[0].due===due)return
    return push(r,at,{...note,state:'conflict',detail:'同一事项已有安排，新时间或责任人未明确更正，保留原安排。'})
  }
  // A second caption source can assign a fresh event ID to an old promise.
  // Its original words remain the anchor even after a reschedule and stop.
  if(r.jobs.some(j=>!j.active&&j.owner===owner&&j.subject===subject&&promiseText(j.quote)===promiseText(quote)))
    return push(r,at,{...note,state:'conflict',detail:'这条原话对应的核查已停止。请核对新安排，未重新建立提醒。'})
  if(r.view.created>=roomLimits.jobs)return push(r,at,{...note,state:'blocked',detail:'已到本场提醒上限，请人工接续。'})
  const count=r.view.created
  await create(c,s,r,item,at)
  if(origin==='audio'&&count!==r.view.created){
    r.jobs.at(-1)!.fromAudio=true
    r.view.notes[0].detail='根据本机独立音轨的转写建立，仅提醒你核实进度。请核对原话与时间。'
  }
}

// Speaker identity can come from an independent room track, never from a
// name guessed by the recognizer, mixed audio or a changing UI nickname.
export async function inspectSpeech(c:Client,s:Context,r:Room,index:number,now:number){
  const row=r.transcript?.[index]
  if(!row||row.source==='caption')return
  // A Feishu sentence can be rewritten in place after other people speak.
  r.view.notes=r.view.notes.filter(n=>n.speechIndex!==index)
  const speaker=row.speaker&&namedSpeaker(row.speaker)?row.speaker:''
  const named=row.source==='room'&&speaker
  const label=speaker||'待核实'
  const at=new Date(now).toISOString()
  const holds=r.speechHolds??=new Set()
  let parsed:Statement[]
  try{
    parsed=statements(label+'：'+row.text,at,undefined,holds)
  }catch{
    return push(r,at,{owner:'',subject:'',quote:row.text.slice(0,165),state:'uncertain',detail:'发言包含过多事项，已保留转写，请分开核对。',speechIndex:index})
  }
  for(const item of parsed){
    if(item.owner!==label)continue
    const {subject,quote,due}=item
    if(r.view.auto&&named&&item.kind!=='ask'){
      await handle(c,s,r,item,at,'audio')
      continue
    }
    const owner=row.source==='mac'?'':speaker
    if(r.view.notes.some(n=>n.owner===owner&&promiseText(n.quote)===promiseText(quote)&&n.due===due))continue
    // Only a clear first-person promise is eligible for a private reminder.
    // Mixed audio cannot identify who cancelled or rescheduled someone else's work.
    const candidate=item.kind==='create'&&row.source!=='file'
    const hint=row.source==='mac'&&speaker?'画面昵称「'+speaker+'」待核实。':''
    const detail=candidate?hint+'核对发言人后可直接设置本机提醒。':
      row.source==='file'?'导入录音的会议日期待核实，未设置提醒。':
      item.kind==='ask'?item.reason:'听到了变更，请核对原安排。未修改提醒。'
    push(r,at,{owner,subject,quote,due:row.source==='file'?undefined:due,state:candidate?'suggested':'uncertain',detail,speechIndex:index})
  }
}

// Use only the server-held sentence and original date. A later edit, change
// or ambiguous cancellation must never be overwritten by an earlier offer.
export async function remindSpeech(c:Client,s:Context,r:Room,id:string,owner:string,now:number){
  const note=r.view.notes.find(n=>n.id===id)
  const index=note?.speechIndex
  if(!r.transcript||index===undefined||!note?.due||note.state!=='suggested'||!namedSpeaker(owner))
    fail(409,'请核对候选原话及发言人。')
  const raw=r.transcript[index].text
  const tail=raw.slice(raw.indexOf(note.quote)+note.quote.length)
  const changed=(text:string)=>promiseText(text.trim())!==promiseText(note.quote)&&
    (text.includes(note.subject)||/改期|更正|撤回|取消|作废|撤销|说错|延到|推迟|提前/.test(text))
  if(Date.parse(note.due)<=now||changed(tail)||r.transcript.slice(index+1).some(row=>changed(row.text)))
    fail(409,'时间已过或后续发言可能影响这项安排，请在下方对照原文核对。')
  const item=statements(owner+'：'+note.quote,note.at,undefined,new Set())[0]
  if(!item||item.kind!=='create'||item.due!==note.due||item.owner!==owner||item.subject!==note.subject)
    fail(409,'请核对发言人和原话。')
  r.view.notes=r.view.notes.filter(n=>n.id!==id)
  await handle(c,s,r,item,new Date(now).toISOString(),'confirmed')
}

async function evaluateCaption(c:Client,s:Context,r:Room,text:string,now:number){
  const at=new Date(now).toISOString()
  let lines:Statement[]
  try{lines=statements(text,at,r.view.link?.alias,r.holds)}catch{fail(422,'本段候选过多，请拆成较短的字幕。')}
  for(const item of lines)await handle(c,s,r,item,at)
}

export async function ingest(c:Client,s:Context,r:Room,eventId:string,text:string,now:number){
  const v=r.view
  if(v.characters+text.length>roomLimits.characters||v.batches>=roomLimits.events)
    fail(422,'已达本场处理上限，请结束后另开一场。')
  await evaluateCaption(c,s,r,text,now)
  remember(r,eventId,text)
  r.transcript?.push({source:'caption',text,at:Math.max(0,now-Date.parse(v.started))})
  v.characters+=text.length
  v.batches++
}

export async function verifySpeech(c:Client,s:Context,r:Room,cmd:{index:number;text:string;eventId:string;process:boolean},now:number){
  const row=r.transcript?.[cmd.index]
  if(!r.transcript||!row||row.source==='caption')fail(409,'这段声音已核对或不存在，请刷新转写记录。')
  if(cmd.process&&cmd.index!==r.transcript.length-1)fail(409,'已有后续发言。请重新核对这句，仅用于纪要。')
  const size=r.view.characters+cmd.text.length-row.text.length
  if(size>roomLimits.characters)fail(422,'已达本场文字上限，请缩短核对内容。')
  // A later confirmation must not silently advance or roll back work based
  // on an older statement. Earlier segments can only correct the minutes.
  if(cmd.process)await evaluateCaption(c,s,r,cmd.text,now)
  r.view.notes=r.view.notes.filter(n=>n.speechIndex!==cmd.index)
  remember(r,cmd.eventId,['verify',cmd.index,cmd.text,cmd.process])
  r.transcript[cmd.index]={source:'caption',text:cmd.text,at:row.at,reviewed:true}
  r.view.edits=(r.view.edits??0)+1
  r.view.characters=size
}
export function duplicate(r:Room,eventId:string,text:unknown){
  const prior=r.events.get(eventId.toLowerCase())
  if(prior&&prior!==hash(text))fail(409,'不能用同一字幕编号覆盖另一段内容。')
  return !!prior
}
export async function closeRoom(c:Client,r:Room,now:number,revoke:boolean){
  delete r.feishuRows
  delete r.speechHolds
  delete r.permit
  delete r.transcript
  delete r.sharing
  r.events.clear()
  r.holds.clear()
  r.view.notes=[]
  if(revoke){
    for(const entry of r.jobs.filter(it=>it.active)){
      await adjust(c,r,entry,{kind:'cancel',owner:entry.owner,subject:entry.subject,quote:'',reason:''},new Date(now).toISOString(),true)
    }
    r.jobs=[]
  }
  r.view.state=revoke?'revoked':'ended'
  // Do not retain temporary transcript excerpts after the room is closed.
  for(const j of r.jobs)j.quote=''
}

// Keep raw intake idempotent. Only a newly accepted row can be inspected.
export function recordSpeech(r:Room,eventId:string,line:TranscriptLine){
  const v=r.view
  if(!r.transcript||!hasTranscript(v)||v.state!=='listening')fail(409,'本场未开启转写记录。')
  const content=JSON.stringify(['speech',line])
  if(duplicate(r,eventId,content))return false
  if(v.characters+line.text.length>roomLimits.characters||v.batches>=roomLimits.events)
    fail(422,'已达本场处理上限，请先结束本场。')
  r.transcript.push(line)
  remember(r,eventId,content)
  v.characters+=line.text.length
  v.batches++
  return true
}

// Feishu may revise a sentence several times, even after another speaker starts.
// A human correction always wins. Feishu updates only replace candidates.
export function recordFeishu(r:Room,{key,line,end}:FeishuLine){
  if(!r.transcript||!r.view.minutes||r.view.state!=='listening'||line.source!=='feishu')fail(409)
  const rows=r.feishuRows??=new Map()
  const found=rows.get(key)
  if(!found){
    recordSpeech(r,randomUUID(),line)
    rows.set(key,{index:r.transcript.length-1,end})
    return true
  }
  const old=r.transcript[found.index]
  if(!old||old.source!=='feishu'||end!==undefined&&found.end!==undefined&&end<found.end)return false
  if(old.text===line.text&&old.speaker===line.speaker&&(!end||end===found.end))return false
  const size=r.view.characters-old.text.length+line.text.length
  if(size>roomLimits.characters)fail(422,'已达本场处理上限。')
  r.transcript[found.index]={...line,at:old.at}
  found.end=end??found.end
  r.view.characters=size
  r.view.edits=(r.view.edits??0)+1
  return true
}
