import {createHash,randomUUID} from 'node:crypto'
import {z} from 'zod'
import {peerClarification,peerFollowUps,type PeerAutonomyItem,type PeerFollowUp} from '../../shared/peer-autonomy.ts'
import {fail} from '../store.ts'
import {grantDuration} from './arrivals.ts'
import {validReceipt} from './investigate.ts'
import {label,type Mail,type Ticket} from './work.ts'

export const followUp=z.enum(['project','runtime'])
const time=z.number().int().nonnegative()
const limit=24
const record=z.strictObject({
  id:z.uuid(),peer:label,topic:followUp,digest:z.string().length(64),revision:time,
  updated:time,expires:time,after:time,until:time,nextId:z.uuid().optional(),
  status:z.enum(['unconfirmed','waiting','sending','sent','received','stopped','finished','rejected']),
})
export const followFields={followUps:z.array(record).max(limit).optional()}
type Plan=z.infer<typeof record>
type Device={name?:string;followUps?:Plan[]}
type Ask={id:string;to:string;question:string;followUp?:PeerFollowUp}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')

// Intent is local and precedes delivery. Retrying a lost POST cannot change
// the scope or reactivate a stopped plan, even when the relay already replied.
export function wantsFollowUp(b:Device,cmd:Ask){
  const previous=b.followUps?.find(p=>p.id===cmd.id)
  if(!previous)return !!cmd.followUp
  if(previous.topic!==cmd.followUp||previous.peer!==cmd.to||previous.digest!==digest(cmd.question))
    fail(409,'追问范围或原问题已变化，请重新预览。')
  return false
}
export function planFollowUp(b:Device,cmd:Ask,revision:number,box:Mail){
  if(!cmd.followUp||!box.peers.includes(cmd.to)||box.tickets.some(t=>t.id===cmd.id))
    fail(409,'请在首次提问前确认收件人和追问范围。')
  if((b.followUps?.length??0)>=limit)fail(409,'8 小时内最多保留 24 项追问，请稍后重试。')
  const now=Date.now()
  const plans=b.followUps??=[]
  plans.push({id:cmd.id,peer:cmd.to,topic:cmd.followUp,revision,digest:digest(cmd.question),
    updated:now,expires:now+grantDuration,after:box.now,until:box.now+grantDuration,status:'unconfirmed'})
}
function set(p:Plan,status:Plan['status']){
  p.status=status
  p.updated=Date.now()
}
const canSend=(p:Plan)=>p.status==='waiting'||p.status==='sending'
const canStop=(p:Plan)=>canSend(p)||p.status==='unconfirmed'
export function stopFollowUp(b:Device,id:string){
  const p=b.followUps?.find(row=>row.id===id)
  if(!p||!canStop(p)&&p.status!=='stopped')fail(409,'追问状态已变化，请刷新查看是否已经发出。')
  // Leave any reserved id intact. Stopping a retry cannot recall a POST
  // that reached the relay before the connection was lost.
  if(p.status==='stopped')return
  set(p,'stopped')
}

function original(b:Device,p:Plan,box:Mail){
  return box.tickets.find(t=>t.id===p.id&&t.from===b.name&&t.to===p.peer&&box.peers.includes(p.peer)&&
    t.created>=p.after&&t.created<=box.now&&t.expires>box.now&&t.status!=='cancelled'&&digest(t.question)===p.digest)
}
function child(b:Device,p:Plan,box:Mail){
  return box.tickets.find(t=>t.id===p.nextId&&t.from===b.name&&t.to===p.peer&&t.question===peerFollowUps[p.topic]&&
    t.created>=p.after&&t.created<=box.now&&t.expires>box.now&&t.status!=='cancelled')
}
export const livePlan=(p:Plan)=>canStop(p)||p.status==='sent'
export function reconcilePlans(b:Device,box:Mail){
  let dirty=false
  for(const p of b.followUps??[]){
    if(!livePlan(p))continue
    const root=original(b,p,box)
    // A failed first POST has no root yet. Only an explicit retry of the
    // user's original ask can create it. Never send that text in the worker.
    if(!root&&p.status==='unconfirmed'&&!box.tickets.some(t=>t.id===p.id))continue
    if(!root||box.now<p.after||box.now>=p.until||p.expires<=Date.now()||
      p.nextId&&root.answer!==peerClarification){
      set(p,'stopped')
    }else if(root.status==='answered'&&root.answer!==peerClarification){
      set(p,'finished')
    }else if(p.nextId&&(p.status==='sent'||box.tickets.some(t=>t.id===p.nextId))){
      const next=child(b,p,box)
      if(!next)set(p,'stopped')
      else if(next.answer)set(p,'received')
      else if(p.status!=='sent')set(p,'sent')
      else continue
    }else if(p.status==='unconfirmed')set(p,'waiting')
    else continue
    dirty=true
  }
  return dirty
}

// No re-use of the peer's text. Only the preselected question can be sent,
// to the original recipient. The child never inherits this permission.
export function nextFollowUp(b:Device,box:Mail){
  const p=b.followUps?.find(plan=>canSend(plan)&&original(b,plan,box)?.answer===peerClarification)
  if(!p)return
  p.nextId??=randomUUID()
  set(p,'sending')
  return {plan:p,fields:{id:p.nextId,to:p.peer,question:peerFollowUps[p.topic]},
    finish:(ok:boolean)=>set(p,ok?'sent':'rejected')}
}

export function followStatus(b:Device,p:Plan,box?:Mail):PeerAutonomyItem|undefined{
  // Only a verified child is a linkable message. A reserved UUID alone
  // must not hide the local stop control during delivery recovery.
  const second=box&&p.nextId?child(b,p,box):undefined
  const item=(state:PeerAutonomyItem['state'],detail:string):PeerAutonomyItem=>
    ({id:p.id,peer:p.peer,nextId:second?.id,updated:p.updated,state,detail})
  if(!box)return canStop(p)?item('waiting','中继暂时离线，仍可取消自动追问'):undefined
  const first=original(b,p,box)
  if(!first)return
  if(p.status==='rejected')return item('stopped','中继未接受追问，请稍后手动核对')
  if(p.status==='stopped')return item('stopped','不会再发起追问，请查看会话中的送达情况')
  if(!first.answer)return item('waiting','仅在对方要求明确统计范围时追问一次')
  if(first.answer!==peerClarification||p.status==='finished')return item('review','已收到答复，无需自动追问，请核对内容')
  if(!p.nextId)return item('waiting','对方要求明确范围，将按预览发送追问')
  if(!second)return p.status==='sending'?item('waiting','追问送达情况待确认，可取消后续重试。已送达的消息无法收回'):item('stopped','追问已撤回或不可用')
  if(!second.answer)return item('sent','已按约定追问一次，等待对方回复')
  return validReceipt(second.answer,p.topic)?item('done','已收到对应统计，请核对对方提供的数据'):
    item('review','已收到回复，未识别到所需统计，请本人核对')
}

export function stopAfterCancel(b:Device,ticket:Pick<Ticket,'id'>){
  for(const p of b.followUps??[])if(p.id===ticket.id||p.nextId===ticket.id)set(p,'stopped')
}
