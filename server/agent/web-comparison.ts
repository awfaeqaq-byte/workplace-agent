import type {Ref} from '../../shared/chat.ts'
import type {ComparisonPair,ComparisonSource} from '../../shared/web-comparison.ts'
import {sensitive} from '../chat/content.ts'
import {publicAddress} from './network.ts'
import type {Workspace} from './workspace.ts'

type LiveDocument={source:symbol;url:string}
type ReadSample=LiveDocument&{meta:ComparisonSource;title:string;excerpt:string}
export type ReadingList=LiveDocument&{selected?:number;reads?:ReadSample[]}
type Desk=Pick<Workspace,'hasDocument'|'documentKey'|'comparisonExcerpt'>
const maxAge=45*60_000 // Same horizon as the workspace's idle expiry.
const hidden=/(?:敏感|受限)内容已隐藏/
const identity=(url:string)=>{
  const u=new URL(url)
  if(u.hostname==='www.bilibili.com'&&u.pathname.startsWith('/video/'))return u.origin+u.pathname.replace(/\/$/,'')
  const tracking=Array.from(u.searchParams.keys()).filter(key=>/^(?:utm_|spm|from$|ref$)/i.test(key))
  for(const key of tracking)u.searchParams.delete(key)
  u.searchParams.sort()
  return u.href
}

// Only the verified, visible article/description region qualifies. Never
// fill a missing body from a result card, a generated summary or navigation.
export function rememberRead(list:ReadingList,desk:Desk,page:{url:string;title:string},kind:ComparisonSource['kind'],
  now=Date.now()){
  const rank=list.selected,source=desk.documentKey,text=desk.comparisonExcerpt?.replace(/\s+/g,' ').trim()
  if(!rank||!source||source===list.source||!text||text.length<20||!page.title||text===page.title)return
  if(!desk.hasDocument(source,page.url)||[page.title,text].some(s=>hidden.test(s)||sensitive(s)))return
  try{if(publicAddress(page.url)!==page.url)return}catch{return}
  const sample:ReadSample={source,url:page.url,title:page.title,excerpt:text.slice(0,360).toWellFormed(),
    meta:{rank,kind,readAt:now}}
  const recent=list.reads?.findLast(r=>r.meta.rank!==rank&&r.source!==source&&identity(r.url)!==identity(page.url))
  list.reads=recent?[recent,sample]:[sample]
}

export function readPair(list:ReadingList,desk:Desk,now=Date.now()):[ReadSample,ReadSample]|'changed'|'missing'{
  const reads=list.reads??[]
  if(!desk.hasDocument(list.source,list.url)||reads.some(r=>now<r.meta.readAt||now-r.meta.readAt>=maxAge||
    !desk.hasDocument(r.source,r.url)))return 'changed'
  if(reads.length!==2||reads[1].meta.rank!==list.selected)return 'missing'
  if(desk.documentKey!==list.source&&desk.documentKey!==reads[1].source)return 'missing'
  return [reads[0],reads[1]]
}

export function describePair(pair:[ReadSample,ReadSample]){
  const comparison:ComparisonPair=[pair[0].meta,pair[1].meta]
  const refs:Ref[]=pair.map(r=>({id:'结果 '+r.meta.rank,title:r.title,quote:r.url+'\n'+r.excerpt}))
  const lines=refs.map((ref,i)=>ref.id+' · '+(comparison[i].kind==='video'?'可见视频简介':'可见正文片段')+
    ' · '+new Date(comparison[i].readAt).toISOString()+'\n'+ref.title+'\n'+ref.quote)
  return {comparison,refs,text:'已读内容对照，仅依据当时的可见片段。没有重新访问网页或判断优劣。\n\n'+lines.join('\n\n')}
}
