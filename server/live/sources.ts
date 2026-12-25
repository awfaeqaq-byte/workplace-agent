import {createHash} from 'node:crypto'
import {Parser, parseFeed} from 'htmlparser2'
import type {LiveInput, LiveEvidence} from '../../shared/live.ts'
import {readOnlyAddress, withPublicAddress, resolvePublicAddresses, fetchOnce, home} from '../agent/network.ts'
import {sensitive} from '../chat/content.ts'

type Topic=Pick<LiveInput,'goal'|'urls'|'query'>
export type Link={href:string;label:string}
export type Page={title:string;body:string;links:Link[]}
type Target={url:URL;kind:'指定来源'|'同站扩查'|'必应检索'|'检索原文';parent?:string;check?:(url:URL)=>void}
export type Network={resolve:(hostname:string)=>Promise<string|string[]>;read:typeof fetchOnce}
type Result={evidence:LiveEvidence[];trace:string[];warnings:string[]}
export const network:Network={resolve:resolvePublicAddresses,read:fetchOnce}
const maxExcerpt=2500
const searchHosts=new Set(['cn.bing.com','www.bing.com'])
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
  return withPublicAddress(addresses,signal,(ip,s)=>pending(net.read(url,ip,'GET',accept,s),s))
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
      const bing=t.kind==='必应检索'&&next.protocol==='https:'&&searchHosts.has(next.hostname)
      if(!sameSite(url,next)&&!bing)throw Error('跳转超出授权站点，已停止。')
      url=next
      continue
    }
    if(status!==200)throw Error('站点返回 HTTP '+status+'。')
    if(body.length>2*1024*1024)throw Error('资料超过 2 MB，建议改用摘要或订阅页。')
    const contentType=headers['content-type']||''
    const charset=/charset\s*=\s*["']?([\w-]+)/i.exec(contentType+' '+body.subarray(0,1024).toString('latin1'))?.[1]
    const raw=new TextDecoder(charset||'utf-8').decode(body).trim()
    if(raw.includes('\0'))throw Error('无法读取二进制文件。')
    const page=extract(raw,contentType.split(';')[0].toLowerCase().trim(),t.kind==='必应检索'?matches:undefined)
    if(t.kind==='检索原文'&&!matches(page.title+' '+page.body))throw Error('原文未能验证检索主题，已忽略。')
    return {page,url}
  }
  throw Error('站点跳转过多。')
}

const ignore=new Set('script style noscript iframe svg canvas template form nav footer audio video'.split(' '))
const breaks=new Set('div p br article section h1 h2 h3 h4 h5 h6 li hr tr blockquote pre'.split(' '))
function html(raw:string):Page{
  const links:Link[]=[]
  const text:string[]=[]
  let skip=0,inTitle=false,title='',anchor:Link|undefined,meta=''
  new Parser({
    onopentag(name,a){
      if(skip||ignore.has(name)||a.hidden!==undefined||a['aria-hidden']==='true'||/display\s*:\s*none/i.test(a.style||'')){
        skip++
        return
      }
      if(name==='title')inTitle=true
      if(name==='meta'&&a.name?.toLowerCase()==='description')meta=a.content||''
      if(name==='a'&&a.href&&links.length<180)anchor={href:a.href,label:''}
      if(breaks.has(name))text.push('\n')
      if(name==='td'||name==='th')text.push('\t')
    },
    ontext(s){
      if(skip)return
      if(inTitle)title+=s
      else text.push(s)
      if(anchor)anchor.label+=s
    },
    onclosetag(name){
      if(skip){skip--;return}
      if(name==='title')inTitle=false
      if(name==='a'&&anchor){links.push(anchor);anchor=undefined}
      if(breaks.has(name))text.push('\n')
    }
  }).end(raw)
  return {title,body:text.join('').trim()||meta,links}
}

function extract(raw:string,mime:string,search?:Match):Page{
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
  if(mime.endsWith('/json')||mime.endsWith('+json')||(!mime&&/^(?:\{|\[)/.test(raw))){
    const content=JSON.parse(raw)
    const clean=JSON.stringify(content,(k,v)=>/^(?:api[_-]?key|password|access[_-]?token|auth(?:orization)?|secret)$/i.test(k)?undefined:v)
    return {title:typeof content?.title==='string'?content.title:'',body:clean.length<=maxExcerpt?clean:JSON.stringify(JSON.parse(clean),null,2),links:[]}
  }
  if(mime==='text/html'||mime==='application/xhtml+xml'||(!mime&&raw.startsWith('<')))return html(raw)
  if(!mime||['text/plain','text/csv','text/markdown','text/xml','application/xml'].includes(mime)){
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
  for(const raw of input.urls.slice(0,4)){
    try{
      const url=safeURL(raw)
      if(!seen.has(url.href)){seeds.push({url,kind:'指定来源'});seen.add(url.href)}
    }catch{warnings.push('跳过无效、带凭证或非公开的资料地址。')}
  }
  const term=input.query.trim()
  const matches=searchFilter(term)
  if(term){
    if(term.length>160||sensitive(term))warnings.push('公开检索词过长或含敏感信息，未外发。')
    else{
      const url=new URL('https://cn.bing.com/search?format=rss')
      url.searchParams.set('q',term)
      if(!seen.has(url.href)){seeds.push({url,kind:'必应检索'});seen.add(url.href)}
    }
  }
  const collect=async(targets:Target[],expand:boolean)=>{
    const rows=await Promise.all(targets.map(async t=>{
      try{
        const {url,page}=await readPage(t,signal,net,matches)
        const text=excerpt(page.body,score)
        const title=compact(page.title).slice(0,140)
        return {t,url,page,text,title:title&&!sensitive(title)?title:url.hostname}
      }catch(e){
        signal.throwIfAborted()
        const reason=e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:'请求失败或超时。'
        return {t,error:reason}
      }
    }))
    signal.throwIfAborted()
    for(const row of rows){
      const {t}=row
      if(row.error!==undefined){warnings.push(t.kind+' '+t.url.hostname+' · '+row.error);continue}
      const {url,page,text,title}=row
      seen.add(url.href)
      const digest=createHash('sha256').update(title+'\n'+text).digest('hex')
      if(digests.has(digest)||evidence.some(e=>e.url===url.href))continue
      digests.add(digest)
      evidence.push({title,url:url.href,excerpt:text,digest,at:new Date().toISOString(),...(t.parent?{parent:t.parent}:{})})
      trace.push(t.kind+' · '+url.hostname+' · '+title.slice(0,72))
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
