import type {Ref,Turn} from '../shared/chat.ts'
import {comparisonRequest,type ComparisonSource} from '../shared/web-comparison.ts'
import {sensitive} from '../server/chat/content.ts'
import {linkCarriesCredential} from '../server/upstream/orca/support.ts'

export type ComparisonSheet={title:string;text:string;ids:[string,string]}

// A legacy record can opt OUT of generic reply export. Only the structured
// receipt below can opt it IN to exporting two verified excerpts.
export function isComparisonRecord(turn:Turn,requested=false){
  if(turn.steps.some(s=>s.web?.comparison!==undefined||s.title==='已并排核对两条已读内容')||
    turn.refs.some(r=>/^结果 [123]$/.test(r.id)))return true
  if(!turn.workspace&&turn.model!=='本机浏览器')return false
  return turn.output.startsWith('已读内容对照，')||
    !turn.steps.at(-1)?.web?.comparisonQuestion&&(requested||comparisonRequest(turn.text)==='recent')
}

const privateHost=/(?:^|\.)(?:\d+|local|localdomain|localhost|internal|invalid|onion|alt|home|corp|arpa|lan|private|test|intranet|example)$/i
const restricted=/(?:敏感|受限)内容已隐藏|口令|密码|令牌|密钥|验证码|通行码|入会码|(?:token|secret|passwd|password|passcode|pwd|api[_ -]?key|authorization|bearer|signature|session[_ -]?id|credential)[\s:=]/i
const links=/(?:[a-z][\w+.-]*:\/\/|\/\/|(?:[\w-]+\.)+[a-z]{2,}\/)[^\s，。；、）》】<>"'\\]+/gi

function clean(text:string){
  if(!text.trim()||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replaceAll('\n','')))return
  const normalized=text.normalize('NFKC')
  if(sensitive(normalized)||restricted.test(normalized))return
  const quoted=text.replace(links,'〔链接已省略〕')
  // Never decode an opaque query into a new quote, or guess how much of a
  // partly copied link was a credential. Decline ambiguous material.
  if(/%[a-f0-9]{2}|:\/\/|[?&#][^\s，。；]{0,80}=|(?:mailto|data|javascript):/i.test(quoted.normalize('NFKC')))return
  return quoted
}

function source(meta:ComparisonSource,ref:Ref){
  if(!meta||!Number.isInteger(meta.rank)||meta.rank<1||meta.rank>3||!['video','article'].includes(meta.kind)||
    !Number.isSafeInteger(meta.readAt)||meta.readAt<=0||meta.readAt>8.64e15||ref?.id!=='结果 '+meta.rank||
    typeof ref.title!=='string'||ref.title.length>125||ref.title.includes('\n')||typeof ref.quote!=='string'||ref.quote.length>4457)return
  const newline=ref.quote.indexOf('\n')
  if(newline<1||newline>4096)return
  const raw=ref.quote.slice(0,newline)
  if(!URL.canParse(raw)||linkCarriesCredential(raw)||sensitive(raw))return
  const url=new URL(raw),host=url.hostname
  if(raw!==url.href||!['http:','https:'].includes(url.protocol)||url.port||!host.includes('.')||host.endsWith('.')||
    host.includes(':')||privateHost.test(host))return
  const isVideo=url.origin==='https://www.bilibili.com'&&url.pathname.startsWith('/video/')
  if(isVideo!==(meta.kind==='video'))return
  const video=isVideo?url.pathname.match(/^\/video\/(BV[a-z0-9]{10}|av[1-9]\d{0,11})\/?$/i)?.[1]:undefined
  const body=ref.quote.slice(newline+1)
  if(body.length>360||body.trim().length<20||body.trim()===ref.title.trim())return
  const title=clean(ref.title),excerpt=clean(body)
  if(!title||!excerpt||!excerpt.replaceAll('〔链接已省略〕','').trim())return
  // Reject reflected tracking values even if the page repeats them outside
  // the link, where removing a whole URL would no longer suffice.
  const visible=title+'\n'+excerpt
  const params=[...url.searchParams,...new URLSearchParams(url.hash.slice(1))]
  if(params.some(([key,value])=>/^(?:spm|utm_|ref|ticket|code|from)/i.test(key)&&value.length>=8&&visible.includes(value)))return
  return {meta,title,excerpt,host,video}
}

type Source=NonNullable<ReturnType<typeof source>>
async function identify({host,video,title,excerpt}:Source){
  const bytes=new TextEncoder().encode(JSON.stringify([host,video??'',title,excerpt]))
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(hash,0,8),b=>b.toString(16).padStart(2,'0')).join('')
}
function section({meta,host,video,title,excerpt}:Source,id:string){
  const kind=meta.kind==='video'?'可见视频简介':'可见正文片段'
  return ['第 '+meta.rank+' 条搜索结果 · '+kind,'来源主机　'+host+(video?'　视频号　'+video:''),
    '读取时间　'+new Date(meta.readAt).toISOString(),'片段标识　'+id,'标题','> '+title,'摘录','> '+excerpt.replaceAll('\n','\n> ')].join('\n')
}

// Export the same in-memory references the reader is allowed to see. No
// live tab, raw response, page URL, user prompt or model output is needed.
export async function comparisonSheet(turn:Turn):Promise<ComparisonSheet|undefined>{
  const web=turn.steps.at(-1)?.web,pair=web?.comparison
  if(turn.model!=='本机浏览器'||!turn.workspace||turn.kind!=='answer'||turn.desk!=='general'||
    !web||web.state!=='verified'||web.canCompare!==true||typeof web.marker!=='string'||!web.marker.trim()||
    !Number.isSafeInteger(web.epoch)||!web.epoch||web.epoch<1||!['results','video','page','videoPage'].includes(web.scope)||
    !Array.isArray(pair)||pair.length!==2||turn.refs.length!==2)return
  const first=source(pair[0],turn.refs[0]),second=source(pair[1],turn.refs[1])
  const created=Date.parse(turn.created)
  if(!first||!second||!Number.isFinite(created)||second.meta.readAt>created||
    first.meta.rank===second.meta.rank||web.selected!==second.meta.rank||
    first.meta.readAt>second.meta.readAt||second.meta.readAt-first.meta.readAt>=45*60_000||
    turn.refs[0].quote.split('\n')[0]===turn.refs[1].quote.split('\n')[0]||
    first.video&&first.video===second.video)return
  const ids=await Promise.all([identify(first),identify(second)])
  const stamp=new Date(second.meta.readAt).toISOString().replace(/[-:]|\.\d{3}/g,'')
  const text=['Nexus · 已读网页对照单',
    '仅记录读取当时可见的片段，不代表网页当前状态。未重新访问或判断优劣。'+(pair.some(p=>p.kind==='video')?'未播放或转写视频。':''),
    section(first,ids[0]),section(second,ids[1]),
    '时间使用 UTC。片段标识便于与会话中的摘录核对。已省略完整网址。以 > 开头的行均为网页引文。'].join('\n\n')
  return {title:'Nexus-网页对照-'+stamp,text,ids}
}
