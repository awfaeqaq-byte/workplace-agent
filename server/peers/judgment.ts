import {peerClarification,peerFollowUps} from '../../shared/peer-autonomy.ts'
import {peerSources,type PeerSource} from '../../shared/peer-work.ts'
import {sensitive} from '../chat/content.ts'

type EvidenceSource=Exclude<PeerSource,'question'>
export type PeerJudgment=
  |{kind:'identity'|'clarify';answer:string}
  |{kind:'investigate';source:EvidenceSource}
  |{kind:'review';reason:string}

// Match the entire question. A quotation, second request, named person, specific
// task or different time window must never broaden the owner's grant.
const identity=/^(?:你是(?:谁|哪位|哪个管家)|你叫(?:什么(?:名字)?|啥)|你的(?:小组)?(?:代号|名字)(?:是(?:什么|啥))?|(?:请)?(?:介绍一下自己|自我介绍一下)|whoareyou)$/u
const capabilities=/^你(?:能|可以|会)(?:帮我)?(?:做|干)什么(?:事|事情)?$/u
const progress=/^(?:(?:本机任务|本项目|项目|开发)的?)?(?:(?:进度|进展)(?:怎么样|怎样|如何|到哪了|呢)?|有(?:什么|哪些)?(?:新)?进展吗|做到哪(?:里|一步)?了)$/u
const project=/^(?:(?:本机|本地|本项目|当前项目|项目|仓库)的?(?:git)?|git)(?:近(?:7天|七天|一周))?(?:提交(?:统计|数|次数|数量|了?(?:多少|几)次)|有(?:多少|几)次提交)$/u
const runtime=/^(?:本机|本岗|本地)的?任务(?:状态统计|统计|总数|数量|有多少项?)$/u
const combined=/^(?:本项目的?|项目|git)提交(?:统计)?(?:和|与|及)(?:本机|本岗)的?任务(?:状态)?统计$/u

function statistics(question:string,text:string):EvidenceSource|undefined{
  if(question===peerFollowUps.project||project.test(text))return 'project'
  if(question===peerFollowUps.runtime||runtime.test(text))return 'runtime'
  if(combined.test(text))return 'both'
}

// The authenticated mailbox supplies name. No words from the peer, model,
// project or private owner profile can be interpolated into a direct answer.
export function judgePeer(question:string,scope:PeerSource,name:string):PeerJudgment{
  if(!peerSources.includes(scope)||typeof name!=='string'||!/^[a-z][a-z0-9_-]{1,31}$/.test(name)||sensitive(name))
    return {kind:'review',reason:'无法核对本机管家代号或授权范围，请本人确认。'}
  if(typeof question!=='string'||question.length>300||/\p{C}/u.test(question)||sensitive(question))
    return {kind:'review',reason:'来信格式异常或包含受限内容，请本人核对。'}

  const body=question.normalize('NFKC').toLowerCase().replace(/ +/g,'').replace(/[?!。.]+$/u,'')
    .replace(/^(?:你好,?)?(?:请问,?)?/u,'')
  if(identity.test(body)||capabilities.test(body)){
    const intro='我是 Nexus 管家，我在小组里的代号是 '+name+'。'
    return {kind:'identity',answer:capabilities.test(body)?intro+'我可以在授权范围内核对项目提交和任务统计，其他请求由本人确认。':intro}
  }
  const query=body.replace(/^请?(?:帮我|帮忙)?(?:核对|查看|查询|查|看看|统计)(?:一下)?/u,'')
    .replace(/^(?:最近|现在|目前)/u,'')
  const source=statistics(question,query)
  if(source){
    if(scope===source||scope==='both')return {kind:'investigate',source}
    return {kind:'review',reason:'问题超出此次允许核对的资料范围，请本人答复。'}
  }
  // A count cannot establish progress, completion or deployment.
  if(scope!=='question'&&progress.test(query))return {kind:'clarify',answer:peerClarification}
  return {kind:'review',reason:'来信超出自动答复范围，请本人核对后答复。'}
}
