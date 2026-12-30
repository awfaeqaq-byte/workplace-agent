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

// Conversational variants are opt-in through a new contact grant. Normalize
// only greetings and equivalent, complete questions, never by substring.
function naturalQuery(body:string){
  const text=body.replace(/^(?:嗨|哈喽|hi|hello|管家你好|你好呀),?/u,'')
    .replace(/^(?:麻烦你?|能不能|可以|能|请你?|能否)?(?:帮我|帮忙)?(?:看一下|查一查|查查|看下|查下|说一下|告诉我|报一下)/u,'')
    .replace(/^(?:能不能|能否|可以)(?:帮我|帮忙)?/u,'')
    .replace(/(?:吗|呀|啊|吧|嘛|呗|呢|可以吗|好么|好吗)$/u,'')
  if(/^(?:介绍下自己|你叫啥名字|怎么称呼你|你怎么称呼|你是哪一个管家|你是哪个小组管家|你叫什么|自我介绍)$/u.test(text))return '你是谁'
  if(/^(?:你(?:都)?(?:有什么|有哪些)(?:功能|能力)|你能(?:帮我)?(?:做|干)(?:些)?(?:什么|啥)|你会什么|你能帮上什么忙)$/u.test(text))return '你能做什么'
  if(/^(?:现在|目前|最近)?(?:你们?|你这边)?(?:的)?(?:项目|开发)?(?:进展|进度)(?:怎么样了|怎么样|咋样|如何了?|到哪一步了|到哪儿了)$/u.test(text))return '进度怎么样'
  return text
}
function statistics(question:string,text:string,flexible:boolean):EvidenceSource|undefined{
  if(question===peerFollowUps.project||project.test(text))return 'project'
  if(question===peerFollowUps.runtime||runtime.test(text))return 'runtime'
  if(combined.test(text))return 'both'
  if(!flexible)return
  if(/^(?:(?:过去|近|这)?(?:7天|七天|一周))?(?:本项目|这个项目|仓库|项目|本地|本机)?的?(?:git)?(?:(?:过去|近)(?:7天|七天|一周))?(?:一共|总共)?(?:有(?:几次|多少次)提交|提交(?:了)?(?:几次|多少次)(?:代码)?|提交(?:总数|数量|次数|数)(?:是|有)?多少)$/u.test(text))return 'project'
  if(/^(?:本机|本岗|本地|你这边|你那边)?(?:现在|目前)?(?:一共|总共)?(?:有(?:几|多少)(?:个|项)?任务|任务(?:总数|数量)?(?:是|有)?多少(?:个|项)?)$/u.test(text))return 'runtime'
}

// The authenticated mailbox supplies name. No words from the peer, model,
// project or private owner profile can be interpolated into a direct answer.
export function judgePeer(question:string,scope:PeerSource,name:string,flexible=true):PeerJudgment{
  if(!peerSources.includes(scope)||typeof name!=='string'||!/^[a-z][a-z0-9_-]{1,31}$/.test(name)||sensitive(name))
    return {kind:'review',reason:'无法核对本机管家代号或授权范围，请本人确认。'}
  if(typeof question!=='string'||question.length>300||/\p{C}/u.test(question)||sensitive(question))
    return {kind:'review',reason:'来信格式异常或包含受限内容，请本人核对。'}

  const normalized=question.normalize('NFKC').toLowerCase().replace(/ +/g,'').replace(/[?!。.]+$/u,'')
    .replace(/^(?:你好,?)?(?:请问,?)?/u,'')
  const body=flexible?naturalQuery(normalized):normalized
  if(identity.test(body)||capabilities.test(body)){
    const intro='我是 Nexus 管家，我在小组里的代号是 '+name+'。'
    return {kind:'identity',answer:capabilities.test(body)?intro+'我可以在授权范围内核对项目提交和任务统计，其他请求由本人确认。':intro}
  }
  const query=body.replace(/^请?(?:帮我|帮忙)?(?:核对|查看|查询|查|看看|统计)(?:一下)?/u,'')
    .replace(/^(?:最近|现在|目前)/u,'')
  const source=statistics(question,query,flexible)
  if(source){
    if(scope===source||scope==='both')return {kind:'investigate',source}
    return {kind:'review',reason:'问题超出此次允许核对的资料范围，请本人答复。'}
  }
  // A count cannot establish progress, completion or deployment.
  if(scope!=='question'&&(progress.test(query)||flexible&&progress.test(query+'吗')))return {kind:'clarify',answer:peerClarification}
  return {kind:'review',reason:'来信超出自动答复范围，请本人核对后答复。'}
}
