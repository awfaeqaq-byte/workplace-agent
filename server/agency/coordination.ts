import {randomUUID} from 'node:crypto'
import type {AgencyState,DecisionCard,DecisionInput} from '../../shared/agency.ts'
import {attentionTransition,ticketStage} from '../upstream/deepseek/coordination.ts'
import {buildAgentPeerSessionKey,resolveThreadSessionKeys} from '../upstream/openclaw/session.ts'
import {encode,hash} from './json.ts'

type Owner={tenant:string;actor:string;rev:number;device?:string}
type Target={id:string;job:string;profile:string;presentationPin?:string}
// The identity is supplied by a verified desktop or team session. Never merge
// history just because two employees have the same role or a matching name.
export function authorityBinding(owner:Owner,view:Target,version:string,epoch:number){
  if(!owner.tenant||!owner.actor||!Number.isSafeInteger(owner.rev)||!view.id||!view.job||!view.profile||
    !version||!Number.isSafeInteger(epoch)||epoch<1)throw Error('委托边界不完整。')
  const base=buildAgentPeerSessionKey({
    agentId:hash([owner.actor,owner.rev]),accountId:hash(owner.tenant),
    channel:owner.device?'team':'local',peerId:hash(owner.device??owner.tenant),
  })
  const {sessionKey}=resolveThreadSessionKeys(base,hash([view.job,view.id]))
  return hash([sessionKey,view.profile,version,epoch,...(view.presentationPin?[view.presentationPin]:[])])
}

function instant(text:string){
  const t=Date.parse(text)
  if(!Number.isFinite(t))throw Error('决定需使用明确时间。')
  return t
}
export function reconcileCard(previous:DecisionCard|undefined,next:DecisionInput|undefined,now:string):DecisionCard|undefined{
  instant(now)
  if(next?.decideBy)instant(next.decideBy)
  const action=attentionTransition(previous,next?.key)
  if(!next){
    if(previous&&action==='withdraw')return {...previous,changedAt:now,version:previous.version+1,status:'withdrawn'}
    return previous
  }
  if(!next.key||!next.revision||!next.title.trim()||!next.detail.trim())throw Error('待决定问题缺少来源与内容。')
  const input={key:next.key,title:next.title,revision:next.revision,detail:next.detail,...(next.decideBy?{decideBy:next.decideBy}:{})}
  if(!previous||action==='new')return {...input,id:randomUUID(),version:1,status:'pending',changedAt:now}
  const {id,version,changedAt:_changedAt,status,...old}=previous
  if(encode(old)===encode(input))return previous
  return {...input,id,version:version+1,status,changedAt:now}
}
export function rankCards(cards:DecisionCard[]):DecisionCard[]{
  const ranks=(c:DecisionCard)=>c.decideBy?instant(c.decideBy):Infinity
  const latest=new Map<string,DecisionCard>()
  for(const c of cards){
    const before=latest.get(c.id)
    if(!before||c.version>before.version||c.version===before.version&&c.status==='withdrawn')latest.set(c.id,c)
  }
  return [...latest.values()].filter(c=>ticketStage({ended:c.status==='withdrawn',attention:true})==='person')
    .sort((a,b)=>ranks(a)-ranks(b)||instant(a.changedAt)-instant(b.changedAt)||a.id.localeCompare(b.id))
}
export function stageOf(state:AgencyState){
  return ticketStage({ended:state.status==='cancelled',attention:state.status==='review',blocked:state.status==='blocked',
    waiting:['waiting','submitted','delivered'].includes(state.status)})
}
