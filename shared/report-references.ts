import type {Run} from './kernel.ts'

export type Reference={
  key:string
  label:string
  title:string
  detail:string
  link?:string
  at?:string
}
export const referencePattern=/\[(?:D|C|P[1-5])\]/g

// A link must have come from the application's own successful public read.
// Never extract a URL from a model answer, a page excerpt or a document title.
export function sourceLink(value?:string){
  if(!value||!/^https?:\/\/[^/]/.test(value)||/[\s\\]/.test(value))return
  try {
    const url=new URL(value)
    if(!url.username&&!url.password)return url.href
  }catch{/* no link for incomplete records */}
}
export function reportReferences(r:Run):Reference[]{
  if(!r.answer||r.summaryOnly||r.issue||r.status!=='done'||!['agent','summarize'].includes(r.mode)||
      !r.trace.some(t=>t.tool==='review'&&t.status==='ok'))return []
  const refs:Reference[]=[]
  for(const key of new Set(r.answer.match(referencePattern))){
    if(key==='[D]'){
      if(!r.dataVersion||!r.source||r.source==='公开资料')continue
      const note=r.source==='本次提供的资料'
      refs.push({key,label:'本次资料',title:r.source,detail:note?'本次委托提交的文字。':'本次委托选中的资料版本。请对照原件核实。'})
    }else if(key==='[C]'){
      if(r.computed)refs.push({key,label:'计算结果',title:'本次实际运行的输出',detail:'结果来自本次试算。可在报告中继续检查程序与输入口径。'})
    }else{
      const matches=r.trace.filter(x=>x.tool==='research'&&x.status==='ok'&&x.title.startsWith(key+' '))
      const link=sourceLink(matches[0]?.source)
      if(matches.length!==1||!link)continue
      const entry=matches[0]
      refs.push({key,label:'网页 '+key[2],title:entry.title.slice(key.length+1)||new URL(link).hostname,
        detail:entry.detail,link,at:entry.at})
    }
  }
  return refs
}

// Keep the original answer intact and computed data JSON machine-readable.
export function reportText(r:Run){
  const answer=r.answer??''
  const refs=reportReferences(r)
  if(!refs.length)return answer
  return answer+'\n\n核对依据\n'+refs.map(x=>x.key+' '+x.label+' · '+x.title.replace(/\s+/g,' ')+(x.link?' · '+x.link:'')).join('\n')
}
