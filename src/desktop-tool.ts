import {agentActions,isWatchSuggestion,validAgentGoal,type AgentAction,type AgentChoice} from '../shared/desktop-choice.ts'

// The server advertises one catalog. Send the user's request and the
// visible session, without inferring a site or classifying the utterance.
export function offerDesktop(goal:string,view:string,thread:string,image:boolean|'prompt'=false){
  if(!validAgentGoal(goal))return
  const context={thread,...(view?{view}:{}),...(image==='prompt'?{promptImage:true as const}:image?{image:true as const}:{})}
  return {goal,context}
}
export type DesktopOffer=NonNullable<ReturnType<typeof offerDesktop>>

const uuid=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const browserCalls=new Set<AgentAction>(agentActions.filter(a=>!['none','ask','finish','files','terminal','watch','studio'].includes(a)))
export function selectedGesture(offer:DesktopOffer,raw:unknown):AgentChoice|null{
  if(raw===null)return null
  if(raw&&typeof raw==='object'&&!Array.isArray(raw)){
    const r=raw as Record<string,unknown>
    const size=Object.keys(r).length
    if((r.op==='files'||r.op==='plan'||r.op==='watch'||r.op==='studio')&&size===1)return {op:r.op}
    if(r.op==='watch'&&size===2&&offer.context.view&&isWatchSuggestion(r.suggestedUrl))
      return {op:r.op,suggestedUrl:r.suggestedUrl}
    if(r.op==='ask'&&typeof r.reply==='string'&&r.reply.trim()&&r.reply.length<=2400&&size===2)
      return {op:'ask',reply:r.reply}
    const {view}=offer.context
    if(r.op==='agent'&&size===(view?4:3)&&r.view===view&&typeof r.proposal==='string'&&uuid.test(r.proposal)&&
      browserCalls.has(r.action as AgentAction)){
      return {op:'agent',action:r.action as AgentAction,proposal:r.proposal,...(view?{view}:{})}
    }
  }
  throw Error('本次工具与发送时的云电脑状态不符，未执行。')
}
