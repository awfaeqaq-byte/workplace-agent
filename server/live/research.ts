import {isIP} from 'node:net'
import type {LiveJob,LiveRun} from '../../shared/live.ts'
import {catalog,providerNames,researchSeconds,type ResearchGrant,type ResearchStep,type ResearchReport} from '../../shared/research.ts'
import {sensitive} from '../chat/content.ts'
import {network,readPage,safeURL,excerpt,searchProviders,type Network,type Link} from './sources.ts'
import {researchSchema} from './research-policy.ts'
import {hash,conclude,equipmentTarget,looksInjected,objection,rank,relevant,reviewSource} from './research-review.ts'

type Action=ResearchStep['action']
type Candidate={url:URL;parent:string;action:'open'|'follow';reason:string;score:number;challenge:boolean;depth:number}
type Intent={index:number;reason:string}
const compact=(s:string)=>s.replace(/\s+/gu,' ').trim()
const sameText=(s:string)=>hash(s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,''))
const forbidden=/(?:^|[./_-])(?:adclick|callback|invite|subscribe|order|reset|logout|redirect|upload|webhook|callback|callbackurl|download|admin|support-login|javascript|api-token|tracking)(?:[./_-]|$)|\.(?:gif|svg|jpg|webp|mp[34]|pdf|zip|exe|docx?|png|dmg|bin|js|css)$/i
const blockedHost=/(?:^|\.)(?:bing\.com|brave\.com|google\.com|doubleclick\.net|microsoftonline\.com|accounts\.google\.com)$/i
function original(grant:ResearchGrant,u:URL){
  const path=decodeURIComponent(u.pathname)
  if(isIP(u.hostname)||blockedHost.test(u.hostname)||grant.domains.length&&!grant.domains.includes(u.hostname)||
    // oxlint-disable-next-line no-control-regex -- Reject or strip control bytes at the input boundary.
    u.href.length>680||forbidden.test(path)||/[\\@?&#=%\u0000-\u001f]/.test(path)||looksInjected(path)||
    (u.searchParams.size>4)||[...u.searchParams].some(([name,v])=>
      !/^(?:article_?id|id|cid|aid|post|p|page|v|lang|year|item|docid|productid|newsid|catid)$/i.test(name)||!/^[a-zA-Z0-9_-]{1,32}$/.test(v)))
    throw Error('原文域名、路径或参数超出授权范围。')
}
function site(host:string){
  // Diversity hint for ordering only. It never grants access to a sibling
  // host or proves that two documents have independent authors.
  return host.split('.').slice(/\.(?:com|co|net|org|gov|edu)\.[a-z]{2}$/.test(host)?-3:-2).join('.')
}
function query(grant:ResearchGrant,index:number){
  const scope=catalog[grant.topic]
  const term=scope.terms[index]
  if(term==null)throw Error('不在许可词表中。')
  return [grant.subject||scope.base,term].filter(Boolean).join(' ')
}

function initial(grant:ResearchGrant,report:LiveRun):Intent{
  // No substring of a goal, document, tool or model response becomes a
  // provider argument. The local state selects only a public catalogue ID.
  const signals=report.discovery?.signals.filter(s=>s.state!=='recovered'&&s.state!=='missing')??[]
  const cost=signals.some(s=>s.dimension==='成本')
  const lost=signals.find(s=>/库存|结余|可用量|存量|积压|缺货/.test(s.field))
  if(grant.topic==='equipment'){
    if(report.discovery?.economics?.missing.includes('新设备报价'))
      return {index:0,reason:'缺少新机价格，先查公开报价。'}
    if(signals.some(s=>s.dimension==='可用性'))return {index:3,reason:'停机偏离历史水平，先查维护方面的解释。'}
    if(signals.some(s=>s.dimension==='采购价'))return {index:1,reason:'本机价格出现波动，先核对公开市场。'}
    return {index:0,reason:'按设备职责建立公开报价基线。'}
  }
  if(grant.topic==='inventory'){
    if(lost)return lost.direction<0?{index:1,reason:'库存低于近期参照，先核对供应紧张线索。'}:{index:2,reason:'库存偏高，先核对积压及供需变化。'}
    return {index:0,reason:'核对公开的库存和交付动态。'}
  }
  if(grant.topic==='profit'){
    if(cost)return {index:1,reason:'成本偏离，先核对投入品价格。'}
    if(signals.some(s=>['成交','收益'].includes(s.dimension)))return {index:2,reason:'收益或成交变化，先核对需求。'}
    return {index:0,reason:'建立公开的行业利润参照。'}
  }
  return {index:0,reason:'按本人批准的主题寻找原始出处。'}
}
function further(g:ResearchGrant,r:ResearchReport,first:Intent,verify:boolean):Intent{
  const lines=r.sources.map(s=>s.line).join(' ')
  if(verify){
    if(g.topic==='equipment')return r.sources.some(s=>s.quote)||/报价|价格|售价/.test(lines)||first.index!==3?
      {index:2,reason:'复查是否已有报价更正或撤销。'}:{index:4,reason:'核对召回通告，避免只归因于维护。'}
    if(g.topic==='inventory')return /短缺|缺货|断供/.test(lines)||first.index===1?
      {index:3,reason:'查找供应恢复消息，检验短缺判断。'}:{index:5,reason:'检查库存及交付公告有无更正。'}
    if(g.topic==='profit')return /涨价|上涨|上升/.test(lines)?
      {index:3,reason:'查找成本下调线索，检验上涨判断。'}:{index:4,reason:'核查是否存在修订后的统计口径。'}
    return /取消|撤销/.test(lines)?{index:5,reason:'核对后续澄清。'}:{index:3,reason:'核实主题公告有无更正。'}
  }
  const index=g.topic==='equipment'?(/缺货|交付|缺料/.test(lines)?5:first.index===0?1:0):
    g.topic==='inventory'?(/成本|涨价/.test(lines)?4:first.index===0?1:0):
      g.topic==='profit'?(first.index===1?2:1):/历史|旧版/.test(lines)?2:1
  return {index,reason:r.sources.length?'原文仍缺直接依据，换个角度找第二出处。':'上轮没有匹配原文，改用已授权的另一组词。'}
}

function failure(e:unknown){
  if(e instanceof Error&&/^[\u4e00-\u9fff]/u.test(e.message)&&!sensitive(e.message)&&!e.message.includes('://'))return e.message.slice(0,115)
  if(e instanceof Error&&['TimeoutError','AbortError'].includes(e.name))return '读取超时。'
  return '连接、证书或域名解析失败。'
}
function metered(net:Network,r:ResearchReport,timeout:AbortSignal):Network{
  const claim=()=>{
    timeout.throwIfAborted()
    if(r.requests>=r.budget)throw Error('已达到本轮请求上限。')
    r.requests++
  }
  let fresh=false
  return {
    resolve(host){
      claim() // failed DNS and every redirect count against the budget too
      fresh=true
      return net.resolve(host)
    },
    async read(url,ip,method,accept,s){
      s.throwIfAborted()
      if(!fresh)claim() // secondary IP for the same lookup
      fresh=false
      let n=0
      return net.read(url,ip,method,accept,s,bytes=>{
        n+=bytes
        if(n>2*1024*1024)throw Error('原文超过 2 MB，停止读取。')
      })
    }
  }
}

export async function runResearch(job:LiveJob,report:LiveRun,signal:AbortSignal,transport:Network=network,guard?:(url:URL)=>void){
  signal.throwIfAborted()
  if(!job.research||report.research)return
  const validated=researchSchema.safeParse(job.research)
  if(!validated.success){
    report.warnings.push('缺少有效的自主查证授权，未发出自主请求。')
    return
  }
  const grant=validated.data
  const {budget,provider,topic}=grant
  const r:ResearchReport={status:'quiet',budget,requests:0,summary:'',provider,topic,elapsedMs:0,sources:[],steps:[]}
  const start=performance.now()
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(researchSeconds*1000)])
  const net=metered(transport,r,timeout)
  const engine=searchProviders[provider]
  const target=equipmentTarget(grant,report)
  const queue=new Map<string,Candidate>()
  const seen=new Set(report.evidence.map(e=>e.url))
  const bodies=new Set(report.evidence.map(e=>sameText(e.excerpt)))
  const visited=new Set<string>()
  const initialDocs=report.evidence.slice()
  const room=()=>!timeout.aborted&&r.requests<budget&&r.sources.length<6
  function offer(link:Link,base:URL,depth:number,counter:boolean){
    try{
      const url=safeURL(link.href,base)
      guard?.(url)
      original(grant,url)
      if(depth>0&&url.origin!==base.origin&&!grant.domains.includes(url.hostname))return
      if(seen.has(url.href)||sensitive(link.label)||looksInjected(link.label))return
      const label=compact(link.label).slice(0,550)
      const challenge=objection.test(label)
      if(!relevant(grant,label)&&!(depth&&(challenge||/公告|原文|报价|明细|价格|新闻|通告|数据|详情/i.test(label))))return
      if(counter&&!challenge&&!/澄清|供应恢复|下调|恢复|修订/.test(label))return
      const score=rank(grant,label)+(challenge?18:0)+(depth>0?3:0)
      if((queue.get(url.href)?.score??-1)>=score)return
      queue.set(url.href,{url,parent:base.href,depth,challenge,score,action:depth?'follow':'open',
        reason:challenge?'检查原文指向的更正或反向线索。':depth?'追到原文链接，对照对象与数据。':'搜索摘要仅定位来源，需读正文。'})
    }catch{/* Reject before resolution. Never store blocked link text or URLs. */}
  }
  let counterChecked=false
  async function search(intent:Intent,verify=false){
    if(!room())return
    const term=query(grant,intent.index)
    const u=new URL(engine.url)
    u.searchParams.set('q',term)
    const action:Action=verify?'verify':'search'
    const step={action,target:term,reason:intent.reason}
    try{
      const {url,page}=await readPage({url:u,kind:engine.rss?'必应检索':'指定来源',check:address=>{
        guard?.(address)
        if(address.protocol!=='https:'||!engine.hosts.includes(address.hostname)||address.pathname!=='/search'||
          address.searchParams.get('q')!==term||address.searchParams.getAll('q').length!==1||
          [...address.searchParams.keys()].some(k=>!['q','format'].includes(k)))throw Error('检索跳转超出获准服务。')
      }},timeout,net,()=>true)
      timeout.throwIfAborted()
      if(!page.links.length||/captcha|人机验证|访问过于频繁|验证您是真人|verify you are human/i.test(page.title+' '+page.body.slice(0,300)))
        throw Error('搜索服务暂未提供可核查链接，可能需要人工验证。')
      const before=queue.size
      for(const link of page.links)offer(link,url,0,verify)
      if(verify)counterChecked=true
      const added=queue.size-before
      r.steps.push({...step,outcome:'ok',detail:added?'取得 '+added+' 个符合范围的新候选，摘要不计为证据。':'未找到新的范围内链接，不能据此认定不存在相关情况。'})
    }catch(e){
      signal.throwIfAborted()
      r.steps.push({...step,outcome:'failed',detail:providerNames[provider]+' · '+failure(e)})
    }
  }
  async function readBest(){
    const pool=[...queue.values()]
    if(!room()||!pool.length)return false
    const score=(c:Candidate)=>c.score+(visited.has(site(c.url.hostname))?0:9)
    const t=pool.sort((a,b)=>score(b)-score(a))[0]
    queue.delete(t.url.href)
    seen.add(t.url.href)
    visited.add(site(t.url.hostname))
    const step={action:t.action,reason:t.reason,target:t.url.hostname}
    try{
      const {url,page}=await readPage({url:t.url,kind:'指定来源',check:u=>{guard?.(u);original(grant,u)}},timeout,net,()=>true)
      timeout.throwIfAborted()
      const title=compact(page.title).slice(0,135)||url.hostname
      if(sensitive(title)||looksInjected(title+' '+page.body))throw Error('页面含可疑指令或受限内容，已忽略。')
      const plain=page.body.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).join('\n')
      const text=plain.length<=2500&&plain&&!sensitive(plain)?plain:excerpt(page.body,s=>rank(grant,s))
      if(!relevant(grant,title+' '+text)&&!(t.depth&&t.challenge&&objection.test(text+' '+title)))
        throw Error('正文未核实授权主题，已忽略。')
      if(t.depth<2)for(const link of page.links)offer(link,url,t.depth+1,false)
      if(!text||text.length<8||/captcha|人机验证|页面不存在|访问过于频繁|验证您是真人|verify you are human/i.test(title+' '+text.slice(0,150)))
        throw Error('没有取得可用正文，可能需要人工验证。')
      const bodyHash=sameText(text)
      if(bodies.has(bodyHash)||report.evidence.some(e=>e.url===url.href)){
        r.steps.push({...step,outcome:'rejected',detail:'已收录的同文、重复链接或与输入相同的资料，未计为新发现。'})
        return true
      }
      bodies.add(bodyHash)
      seen.add(url.href)
      const source=report.evidence.length+1
      report.evidence.push({title,url:url.href,excerpt:text,digest:hash([title,text]),parent:t.parent,at:new Date().toISOString()})
      const assessed=reviewSource(grant,report,source,target)
      if(assessed.quote&&initialDocs.some(d=>d.excerpt.includes(assessed.line))){
        assessed.role='lead'
        assessed.reason='本次输入已含该原文，未作为独立的新报价。'
        delete assessed.quote
      }
      r.sources.push(assessed)
      r.steps.push({...step,source,outcome:'ok',detail:'['+source+'] '+title})
    }catch(e){
      signal.throwIfAborted()
      r.steps.push({...step,outcome:'failed',detail:failure(e)})
    }
    return true
  }
  const first=initial(grant,report)
  await search(first)
  // Reserve at least one request for a disconfirming query. The second
  // question depends on what was actually readable in the first round.
  if(r.requests<budget-1)await readBest()
  if(r.requests<budget-2&&!r.sources.some(s=>s.quote)&&!queue.size){
    await search(further(grant,r,first,false))
    if(r.requests<budget-1)await readBest()
  }
  await search(further(grant,r,first,true),true)
  while(room()&&queue.size)await readBest()
  signal.throwIfAborted()
  // Redirects and alternate addresses can spend the reserved request even
  // when the last candidate opened successfully and the queue is empty.
  if(!timeout.aborted&&!r.steps.some(s=>s.action==='verify'))r.steps.push({
    action:'verify',target:'反证核查',reason:'复查更正与反向线索。',
    outcome:'failed',detail:'本轮额度已用完，未能执行反证检索。'})
  if(queue.size&&[...queue.values()].some(c=>c.challenge))counterChecked=false
  if(timeout.aborted||queue.size&&!room())r.steps.push({action:'verify',target:'结束本轮',reason:'限制单轮资源占用。',
    outcome:timeout.aborted||!counterChecked?'failed':'ok',detail:timeout.aborted?'已达到总时限。':'本轮额度已用完，尚有 '+queue.size+' 个候选未读。'})
  conclude(job,report,r,target,counterChecked)
  r.elapsedMs=Math.round(performance.now()-start)
  report.research=r
  report.trace.push('按单独授权自主查证 · '+providerNames[provider]+' · '+r.requests+'/'+budget+' 次 · '+r.sources.length+' 份新原文。')
  if(r.status==='blocked'||r.status==='partial'){
    const failed=r.steps.find(s=>s.outcome==='failed')
    report.warnings.push(failed?'查证未完成。'+failed.target+' · '+failed.detail:'自主查证仍有未核实的内容，见查证过程。')
  }
  if(r.sources.length){
    const item=r.sources.find(s=>s.role==='counter'||s.source===r.pricing?.source)??r.sources.find(s=>s.role==='context')
    if(item)report.findings.unshift('['+item.source+'] '+item.line)
  }
}
