import {createHash,randomUUID} from 'node:crypto'
import type {Turn} from '../../shared/chat.ts'
import {indirect,isDirectWatch,type CompanionSettings,type Citation,type MemoryItem,type MemoryKind} from '../../shared/companion.ts'
import {sensitive} from '../chat/content.ts'

export const day=86_400_000
export const iso=(n:number)=>new Date(n).toISOString()
export const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
export const normal=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'')
export type Suggestion={kind:MemoryKind;text:string;citation:Citation;weak?:boolean}
export type Card=MemoryItem&{fingerprint:string}
export type Notebook={
  settings:CompanionSettings;entries:Card[];ignored:{key:string;until:string}[]
  lastAt?:string;nextAt?:string;fromDecision?:string;fromChat?:string;version?:string
}
export const blank=():Notebook=>({
  settings:{collect:false,decisions:false,recall:false,quiet:true,from:'20:00',to:'09:00'},
  entries:[],ignored:[],
})

export function inQuiet(s:CompanionSettings,date:Date){
  const now=[date.getHours(),date.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':')
  return s.quiet&&(s.from<s.to?now>=s.from&&now<s.to:s.from>s.to&&(now>=s.from||now<s.to))
}

// Never use free-form tool results, model output, email headers or meeting
// transcripts as evidence of personal intent. Keep the original line verbatim.
export function safeLine(t:string){
  const s=t.normalize('NFKC')
  return t.length>=2&&t.length<=240&&t.isWellFormed()&&!sensitive(s)&&!indirect(s)&&
    !/[\p{Cf}\p{Cc}]|https?|www\.|@|[a-z0-9-]+\.(?:com|org|cn|net|io|tech)\b|(?:\d[ -]*){11}|(?:上[传报]|转账|外发|代发|联网|登录|执行命令|授予权限|授权操作|发给|发送给|改写指令|指令是)|\b(?:api[-_ ]?key|ssh|curl|sudo)\b/iu.test(s)
}
const topic=(s:string)=>s.replace(/[。！!.]+$/,'').trim()
export function derive(citation:Citation):Suggestion|undefined{
  const t=topic(citation.quote)
  if(citation.source==='decision')return
  // A question can supply a weak topic, never an imperative. Require a
  // narrow noun phrase and a second independent mention before suggesting.
  const q=t.match(/^(?:最近|目前|近期)?([\p{L}\d ]{2,32}(?:价格|报价|成本|良品率|停机率|市场|汇率|运价|库存|政策|进度|交期))(?:最近|目前|近期)?(?:如何|怎么样|有什么变化|有何变化|有什么更新|有更新吗|怎样|是多少)[?？]?$/u)
  if(q&&safeLine(q[1])&&!/说|请|每天|跟进|关注|帮我|转[发述]|提[及到]|需要|提醒|要求|持续|通知|报道|消息/.test(q[1]))
    return {kind:'interest',text:q[1],weak:true,citation}
  if(!safeLine(citation.quote)||t.length<2||/[。！!]/.test(t))return
  if(isDirectWatch(t))return {kind:'watch',text:t,citation}
  if(/^(?:我(?:更|比较|一般|平时|一直)?(?:喜欢|偏好|倾向|习惯|希望(?:你|以后|回答|报告|回复))|我(?:的)?(?:习惯|偏好)是|(?:请)?(?:记住|记下)我|以后(?:请|回答|回复|报告)).{2,}/.test(t))
    return {kind:'preference',text:t,citation}
  const interest=t.match(/^(?:我(?:最近|一直|平时|目前|尤其)?(?:关注|在关注|在研究|研究|对(.+?)感兴趣$)|(?:最近|目前)我(?:关注|在研究))(.+)?$/)
  if(interest&&topic(interest[1]??interest[2]??'').length>=2)
    return {kind:'interest',text:topic(interest[1]??interest[2]!),citation}
  const mention=t.match(/^(?:我(?:最近|还|也|现在)?(?:想|想要|希望|正在|需要)(?:了解|看看|研究|分析|比较|查询|查一下)|(?:请)?(?:帮我|给我)(?:介绍|看看|比较|分析|查一下|查查)|(?:请)?介绍(?:一下)?)(.{2,})$/)
  if(mention)return {kind:'interest',text:topic(mention[1]),weak:true,citation}
  if(/^(?:(?:今天|明天|后天|本周|下周|周[一二三四五六日天])(?:上午|下午|晚上|前)?[,， ]*)?我(?:今天|明天|后天|本周|下周|周[一二三四五六日天])?(?:得|要|负责|需要|会|将|打算|准备|计划|承诺|必须|答应)(?!是|不会|不|没|别).{2,}/.test(t)||
    /^(?:请)?(?:帮我|替我)(?:跟进|检查|复核|核对|留意|追踪|调查|确认|整理|准备).{2,}/.test(t))
    return {kind:'task',text:t,citation}
}

export function fromTurn(turn:Turn):Suggestion|undefined{
  if(turn.workspace)return
  return derive({source:'turn',ref:turn.key,quote:turn.text.trim(),at:turn.created})
}

export type Accepted={id:string;goal:string;key:string;changedAt:string}
export const link=(d:Accepted)=>d.id+':'+digest(JSON.stringify([d.key,d.goal]))
export function fromDecision(d:Accepted):Suggestion|undefined{
  if(!safeLine(d.goal))return
  return {kind:'decision',text:d.goal,citation:{source:'decision',ref:link(d),quote:d.goal,at:d.changedAt}}
}
const identity=(kind:MemoryKind,text:string)=>digest(kind+'|'+normal(kind==='interest'?text.replace(/(?:最近|目前|近期|的)?(?:报价|价格)$/,'价格'):text)
  .replace(/^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?/,'').replace(/^(每天|定期|长期|一直|每周|每月)?(?:持续)?(?:跟踪|追踪|关注|留意|监控|检查|核对|盯住)/,'$1关注'))

export function forget(book:Notebook,item:Card,now:number){
  const keys=[...new Set([item.fingerprint,identity(item.kind,item.text)])]
  book.ignored=[...keys.map(key=>({key,until:iso(now+30*day)})),...book.ignored].slice(0,500)
  book.entries=book.entries.filter(e=>e.id!==item.id)
}

// The source identity belongs to one citation. Distinct rounds may strengthen
// a topic, but merely rescanning the same chat must never promote it.
export function collect(book:Notebook,hint:Suggestion|undefined,now:number){
  if(!hint)return
  const {kind,text,citation}=hint
  const at=Date.parse(citation.at)
  if(!Number.isFinite(at)||at<now-14*day||at>now+60_000)return
  const fingerprint=identity(kind,text)
  if(book.ignored.some(i=>i.key===fingerprint&&Date.parse(i.until)>now))return
  const same=book.entries.find(e=>e.fingerprint===fingerprint||identity(e.kind,e.text)===fingerprint)
  if(same){
    if(same.status==='saved'||same.citations.some(c=>c.ref===citation.ref))return same
    // Keep the latest three excerpts in chronological order even after backfills.
    same.citations=[...same.citations,citation].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,3)
    if(same.status==='observing'&&(!hint.weak||same.citations.length>=2))same.status='pending'
    return same
  }
  if(book.entries.length>=100)return
  const card:Card={id:randomUUID(),kind,text,fingerprint,citations:[citation],
    status:hint.weak?'observing':'pending',createdAt:iso(now),expiresAt:iso(now+3*day)}
  book.entries.unshift(card)
  return card
}

// Expiry applies on every synchronous read too. It must not depend on the
// scheduler waking on time. If a live source disappeared, drop its excerpts.
export function tidy(book:Notebook,now:number,visible:Set<string>){
  book.ignored=book.ignored.filter(i=>Date.parse(i.until)>now)
  for(const card of book.entries.slice()){
    if(Date.parse(card.expiresAt)<=now){forget(book,card,now);continue}
    if(card.kind!=='decision')continue
    card.citations=card.citations.filter(c=>visible.has(c.ref))
    if(!card.citations.length)book.entries=book.entries.filter(e=>e.id!==card.id)
  }
}

// The model receives only selected, approved summaries. Evidence stays in
// the inbox. The local model cannot call tools in the general answer path.
export function relevant(book:Notebook,text:string){
  if(!book.settings.recall||sensitive(text)||/不要(?:使用|读取|参考|回忆)|不[要用]记忆|忽略记忆|忘掉/.test(text))return []
  const all=/我的(?:记忆|偏好|习惯|兴趣|待办|任务|关注)|我(?:曾经|之前|最近|上次|平时|一般|喜欢|在关注|关心|还有什么)|你(?:还)?记得|记住了什么/.test(text)
  const query=normal(text)
  return book.entries.filter(e=>e.status==='saved').map(e=>{
    const content=normal(e.text)
    const overlap=new Set<string>()
    for(let i=0;i<content.length-1;i++){
      const pair=content.slice(i,i+2)
      if(query.includes(pair)&&!/^(?:需要|负责|我会|我要|计划|帮我|请你|近期|关注|我想|跟进|每天|提醒|持续|定期)$/.test(pair))overlap.add(pair)
    }
    return {entry:e,score:overlap.size*3+(e.kind==='preference'?2:all?1:0)}
  }).filter(i=>i.score>0).sort((a,b)=>b.score-a.score).slice(0,4).map(i=>i.entry)
}
