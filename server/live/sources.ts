import {createHash} from 'node:crypto'
import {parseFeed} from 'htmlparser2'
import {html} from './source-html.ts'
import type {LiveInput, LiveEvidence, LiveRun} from '../../shared/live.ts'
import {readOnlyAddress, withPublicAddress, resolvePublicAddresses, fetchOnce, home} from '../agent/network.ts'
import {sensitive} from '../chat/content.ts'
import {isTable,jsonType,sourceJSON} from './source-table.ts'

type Topic=Pick<LiveInput,'goal'|'urls'|'query'>&{previous?:LiveRun[]}
export type Link={href:string;label:string}
export type Page={title:string;body:string;links:Link[]}
type Target={url:URL;kind:'指定来源'|'同站扩查'|'必应检索'|'检索原文';seed?:number;parent?:string;check?:(url:URL)=>void}
export type Network={resolve:(hostname:string)=>Promise<string|string[]>;read:typeof fetchOnce}
type Result={evidence:LiveEvidence[];trace:string[];warnings:string[];missing?:Map<number,string>}
export const network:Network={resolve:resolvePublicAddresses,read:fetchOnce}
const maxExcerpt=2500
const maxPage=2*1024*1024
const tooLarge='资料超过 2 MB，建议改用摘要或订阅页。'
export const searchProviders={
  bing:{url:'https://cn.bing.com/search?format=rss',hosts:['cn.bing.com','www.bing.com'],rss:true},
  brave:{url:'https://search.brave.com/search',hosts:['search.brave.com'],rss:false}
}
// Use the origin of the request. A result page can have arbitrary HTML, title
// or MIME type. A document linked from that page still has its own provenance.
export function isSearchSummary(doc:LiveEvidence):boolean{
  if(doc.searchSummary)return true
  if(!doc.url)return false
  try{
    const url=new URL(doc.url)
    return Object.values(searchProviders).some(p=>p.hosts.includes(url.hostname))&&/^\/search\/?$/i.test(url.pathname)
  }catch{return false}
}

export function originalDocuments(result:Result):Result{
  const evidence=result.evidence.filter(doc=>!isSearchSummary(doc))
  if(evidence.length===result.evidence.length)return result
  const detail=evidence.length?'检索摘要仅用于定位，结论只采用取得的原文。':'仅取得检索摘要，未能读取可核对的原文。'
  return {...result,evidence,warnings:[detail,...result.warnings]}
}
const compact=(s:string)=>s.replace(/\s+/gu,' ').trim()
const decode=(s:string)=>{try{return decodeURIComponent(s)}catch{return s}}

// One URL policy for seeds, follow-ups and every redirect. External pages
// may suggest links, never commands, request headers or a new search term.
export function safeURL(value:string,base?:URL){
  const u=readOnlyAddress(new URL(value,base).href)
  if(u.origin===new URL(home).origin)throw Error('该链接不属于公开只读资料。')
  u.hash=''
  for(const name of Array.from(u.searchParams.keys())){
    if(/^(utm_.+|fbclid|gclid)$/i.test(name))u.searchParams.delete(name)
  }
  return u
}
// Compare the actual ordered request targets, before redirects. Keep invalid
// legacy entries distinct until the user replaces them with approved URLs.
export function sourceScope(urls:string[]){
  return [...new Set(urls.map(value=>{
    try{return safeURL(value).href}catch{return value}
  }))]
}
function sameSite(a:URL,b:URL){
  return a.origin===b.origin||(a.protocol==='http:'&&b.protocol==='https:'&&a.hostname===b.hostname)
}

// The resolver uses getaddrinfo, which cannot be cancelled. Never wait on a
// stalled resolver after revocation and never initiate a request on late data.
function pending<T>(task:Promise<T>,signal:AbortSignal):Promise<T>{
  return new Promise((ok,fail)=>{
    const abort=()=>fail(signal.reason)
    signal.addEventListener('abort',abort,{once:true})
    task.then(ok,fail).finally(()=>signal.removeEventListener('abort',abort))
    if(signal.aborted)abort()
  })
}
type Match=(text:string)=>boolean
async function readPublic(url:URL,accept:string,signal:AbortSignal,net:Network){
  const addresses=await pending(net.resolve(url.hostname),signal)
  return withPublicAddress(addresses,signal,(ip,s)=>{
    let size=0
    return pending(net.read(url,ip,'GET',accept,s,n=>{
      size+=n
      if(size>maxPage)throw Error(tooLarge)
    }),s)
  })
}
export async function readPage(t:Target,signal:AbortSignal,net:Network,matches:Match) {
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(10000)])
  let url=t.url
  for(let hop=0;hop<=3;hop++){
    timeout.throwIfAborted()
    t.check?.(url)
    const accept=t.kind==='必应检索'?'application/rss+xml':'text/html, application/json, application/rss+xml, application/atom+xml, text/plain, */*;q=0.3'
    const {status,headers,body}=await readPublic(url,accept,timeout,net)
    if([301,302,303,307,308].includes(status)&&headers.location){
      const next=safeURL(headers.location,url)
      const bing=t.kind==='必应检索'&&next.protocol==='https:'&&searchProviders.bing.hosts.includes(next.hostname)
      if(!sameSite(url,next)&&!bing)throw Error('跳转超出授权站点，已停止。')
      url=next
      continue
    }
    if(status!==200)throw Error('站点返回 HTTP '+status+'。')
    if(body.length>maxPage)throw Error(tooLarge)
    const contentType=headers['content-type']||''
    const mime=contentType.split(';')[0].toLowerCase().trim()
    const htmlType=!mime||mime==='text/html'||mime==='application/xhtml+xml'
    const charset=/charset\s*=\s*["']?([\w-]+)/i.exec(contentType+(htmlType?' '+body.subarray(0,1024).toString('latin1'):''))?.[1]
    let raw:string
    try{raw=new TextDecoder(charset||'utf-8',{fatal:!!t.seed&&!htmlType}).decode(body).trim()}
    catch{throw Error('资料编码无效或内容不完整。')}
    if(raw.includes('\0'))throw Error('无法读取二进制文件。')
    const page=extract(raw,mime,t.kind==='必应检索'?matches:undefined,!!t.seed)
    if(t.kind==='检索原文'&&!matches(page.title+' '+page.body))throw Error('原文未能验证检索主题，已忽略。')
    return {page,url,mime}
  }
  throw Error('站点跳转过多。')
}

function extract(raw:string,mime:string,search?:Match,direct=false):Page{
  if(search||/(?:rss|atom|rdf)\+xml/.test(mime)||/^(?:<\?xml[^>]*>\s*)?<(?:rss|feed|rdf:RDF)\b/i.test(raw)){
    const data=parseFeed(raw,{xmlMode:true})
    if(!data?.items.length)throw Error('没有可用的订阅或检索条目。')
    const links:Link[]=[],lines:string[]=[]
    for(const item of data.items.slice(0,60)){
      const title=compact(item.title||'')
      const summary=compact(html((item.description||'').slice(0,6000)).body)
      const when=item.pubDate&&Number.isFinite(item.pubDate.getTime())?item.pubDate.toISOString().slice(0,10):''
      const label=compact([title,summary].join(' '))
      if(!label||sensitive(label)||(search&&!search(label)))continue
      lines.push([when,label].filter(Boolean).join(' '))
      if(item.link)links.push({href:item.link,label})
    }
    if(search&&!lines.length)throw Error('未找到与公开检索词相符的结果，请调整关键词或指定资料地址。')
    return {title:search?'必应检索摘要（待核原文）':data.title||'订阅更新',body:lines.join('\n'),links}
  }
  if(jsonType(raw,mime,direct)){
    let content
    try{content=JSON.parse(raw)}catch{throw Error('无法解析完整的 JSON 资料。')}
    const clean=JSON.stringify(direct?sourceJSON(content):content,
      (k,v)=>/^(?:api[_-]?key|password|access[_-]?token|auth(?:orization)?|secret)$/i.test(k)?undefined:v)
    return {title:typeof content?.title==='string'?content.title:'',body:direct||clean.length<=maxExcerpt?clean:JSON.stringify(JSON.parse(clean),null,2),links:[]}
  }
  if(mime==='text/html'||mime==='application/xhtml+xml'||(!mime&&raw.startsWith('<')))return html(raw,true)
  if(!mime||['text/plain','text/csv','text/tab-separated-values','text/markdown','text/xml','application/xml'].includes(mime)){
    return {title:'',body:mime.endsWith('/xml')?html(raw).body:raw,links:[]}
  }
  throw Error('暂不支持此文件类型。')
}

function keywords(input:string){
  const seg=new Intl.Segmenter('zh',{granularity:'word'})
  const words=new Set<string>()
  for(const w of seg.segment(input.slice(0,640).toLowerCase())){
    if(w.isWordLike&&w.segment.length>=2&&!/^(关注|监测|最新|跟进|持续|近期|发现|追踪|比较|查看|核对|查找|解读|说明|原文|变化|官方|帮我|定期|监控|跟踪|留意|每天|每周|请帮|the|for|and|with)$/.test(w.segment))words.add(w.segment)
    if(words.size===40)break
  }
  return [...words]
}
// RSS search engines sometimes return unrelated pages for only the first
// word. Require topic overlap before following links or citing their text.
function searchFilter(term:string):Match{
  const words=keywords(term)
  const minimum=Math.max(1,Math.ceil(words.length*.6))
  return value=>{
    const line=value.toLowerCase()
    return line.includes(term.toLowerCase())||words.filter(w=>line.includes(w)).length>=minimum
  }
}
// As in nanoMuse's topic expansion, the ranking context stays local. Only
// the explicit public keyword field may leave as a search query.
function relevance(input:Topic){
  const words=keywords(input.query+' '+input.goal)
  return (value:string)=>{
    const line=value.toLowerCase()
    let score=0
    for(const word of words)if(line.includes(word))score+=Math.min(6,word.length)
    return score
  }
}

export function excerpt(text:string,score:(s:string)=>number){
  const lines=text.split(/\r?\n/).map(compact).filter(Boolean)
  const full=lines.join('\n')
  if(!full||sensitive(full))throw Error('页面为空或含受限内容。')
  if(full.length<=maxExcerpt)return full
  // Preserve the context around matches and the original reading order.
  const parts=lines.flatMap(line=>line.match(/.{1,460}/gu)||[])
  const ranked=parts.map((line,i)=>({i,weight:score(line)})).sort((a,b)=>b.weight-a.weight)
  const picks=new Set<number>()
  let size=0
  for(const {i} of ranked){
    for(const n of [i,i-1,i+1]){
      if(!parts[n]||picks.has(n))continue
      const length=parts[n].length+3
      if(size+length<=maxExcerpt){size+=length;picks.add(n)}
    }
    if(size>=maxExcerpt-80)break
  }
  return [...picks].sort((a,b)=>a-b).map((i,j,all)=>(i>(all[j-1]??-1)+1?'…\n':'')+parts[i]).join('\n')
}

export async function collectSources(input:Topic,signal:AbortSignal,net:Network=network):Promise<Result>{
  signal.throwIfAborted()
  const result:Result={evidence:[],trace:[],warnings:[]}
  const {evidence,trace,warnings}=result
  const score=relevance(input)
  const primary=keywords(input.query||input.goal)[0]
  const anchored=new Set<string>()
  const seeds:Target[]=[],seen=new Set<string>(),digests=new Set<string>()
  const candidates=new Map<string,Target&{rank:number}>()
  function missing(seed:number,reason:string){
    const message='指定来源 '+seed+' · '+reason
    result.missing??=new Map()
    result.missing.set(seed,message)
    warnings.push(message)
  }
  for(const [index,raw] of input.urls.slice(0,4).entries()){
    try{
      const url=safeURL(raw)
      if(!seen.has(url.href)){seeds.push({url,kind:'指定来源',seed:index+1});seen.add(url.href)}
    }catch{missing(index+1,'跳过无效、带凭证或非公开的资料地址。')}
  }
  const term=input.query.trim()
  const matches=searchFilter(term)
  if(term){
    if(term.length>160||sensitive(term))warnings.push('公开检索词过长或含敏感信息，未外发。')
    else{
      const url=new URL(searchProviders.bing.url)
      url.searchParams.set('q',term)
      if(!seen.has(url.href)){seeds.push({url,kind:'必应检索'});seen.add(url.href)}
    }
  }
  const collect=async(targets:Target[],expand:boolean)=>{
    const rows=await Promise.all(targets.map(async t=>{
      try{
        const {url,page,mime}=await readPage(t,signal,net,matches)
        const prior=t.seed&&input.previous?.flatMap(r=>{
          // The same authorized entry point can redirect to a dated archive.
          // Check its sampling order even if the new destination is different.
          const doc=t.seed===1&&r.tool?.kind==='table'&&r.evidence[0]?.url?r.evidence[0]:
            r.evidence.find(row=>row.url===url.href)
          return doc?[doc.excerpt]:[]
        })
        const table=t.seed&&isTable(page.body,mime,prior||[])
        const text=table?page.body:excerpt(page.body,score)
        const title=compact(page.title).slice(0,140)
        const fallback=table?url.hostname+' · 指定来源 '+t.seed:url.hostname
        return {t,url,page,text,title:title&&!sensitive(title)?title:fallback}
      }catch(e){
        signal.throwIfAborted()
        const reason=e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:'请求失败或超时。'
        return {t,error:reason}
      }
    }))
    signal.throwIfAborted()
    for(const row of rows){
      const {t}=row
      if(row.error!==undefined){
        const reason=t.url.hostname+' · '+row.error
        if(t.seed)missing(t.seed,reason)
        else warnings.push(t.kind+' '+reason)
        continue
      }
      const {url,page,text,title}=row
      seen.add(url.href)
      const digest=createHash('sha256').update(title+'\n'+text).digest('hex')
      if(digests.has(digest)||evidence.some(e=>e.url===url.href))continue
      digests.add(digest)
      evidence.push({title,url:url.href,excerpt:text,digest,at:new Date().toISOString(),...(t.parent?{parent:t.parent}:{}),
        ...(t.kind==='必应检索'?{searchSummary:true as const}:{})})
      const label=t.seed?'指定来源 '+t.seed:t.kind
      trace.push(label+(url.href!==t.url.href?' · 已核对跳转':'')+' · '+url.hostname+' · '+title.slice(0,72))
      if(!expand)continue
      for(const link of page.links){
        const search=t.kind==='必应检索'
        try{
          const next=safeURL(link.href,url)
          if(seen.has(next.href)||(!search&&!sameSite(url,next))||/\.(?:pdf|zip|exe|jpg|png|gif|mp[34])$/i.test(next.pathname))continue
          const label=link.label+' '+decode(next.pathname)
          const rank=score(label)+(search?1:0)
          if(primary&&label.toLowerCase().includes(primary))anchored.add(next.href)
          if(rank<1||rank<=(candidates.get(next.href)?.rank??0))continue
          candidates.set(next.href,{url:next,kind:search?'检索原文':'同站扩查',parent:url.href,rank})
        }catch{/* Non-public, malformed and credentialed links are not candidates. */}
      }
    }
  }
  await collect(seeds,true)
  // Do not expand a generic shared verb (e.g. 'production') into an
  // unrelated industry when a stronger topic match exists on the same site.
  const choices=[...candidates.values()].filter(c=>!seen.has(c.url.href))
  const strong=new Set(choices.filter(c=>anchored.has(c.url.href)).map(c=>c.parent))
  const further=choices.filter(c=>c.kind==='检索原文'||!strong.has(c.parent)||anchored.has(c.url.href))
    .sort((a,b)=>b.rank-a.rank).slice(0,3)
  if(further.length)await collect(further,false)
  return result
}
