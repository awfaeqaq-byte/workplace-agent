import type {AgencyAction,AgencyState,Bag} from '../../../shared/agency.ts'
import {hash,object} from '../json.ts'
import {differenceLabels,differenceRows,hasSelection,metricLabels,requestedSelection,statements,summaryLine} from '../table.ts'
import {table} from '../../tabular.ts'

// Coverage and actual evidence must refer to the same read. Neither a page
// cursor nor the declared file size is evidence for a business conclusion.
type Series={op:string;total:number;ranges:[number,number][];cited:boolean;incomplete:boolean}
export type CoverageGap={
  reason:'partial_summary'|'ambiguous_keys'|'missing_page'|'missing_original'|'no_full_read'
  op:string
  offset?:number
  instruction:string
}
function matches(value:unknown,quote:string):boolean{
  if(Array.isArray(value))return value.some(v=>matches(v,quote))
  if(typeof value!=='number'&&typeof value!=='string')return false
  const text=String(value)
  return text===quote||typeof value==='string'&&quote.length>=2&&text.includes(quote)
}
function content(op:string,r:Bag){
  if(op==='read_source')return [r.content]
  const rows=(Array.isArray(r.rows)?r.rows:[]).filter(object)
  if(op==='inspect_table')return rows.map(row=>row.values)
  if(op==='summarize_table')return rows.map(row=>[row.key,row.count,row.unit,row.sum,row.min,row.max])
  if(op==='compare_sets')return [
    ...rows.map(row=>[row.key,row.left,row.right]),r.common,r.leftOnly,r.rightOnly,
    ...[r.left,r.right].filter(object).map(side=>[side.unique,side.extraRows]),
  ]
  return []
}
const integer=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0
function firstGap(g:Series){
  let end=0
  for(const [from,to] of g.ranges.sort((a,b)=>a[0]-b[0])){
    if(from>end)break
    end=Math.max(end,to)
  }
  return end
}
function spansWhole(g:Series){
  return g.cited&&!g.incomplete&&firstGap(g)===g.total
}

// Detect decimal digits plus common written quantities, including financial
// numerals. This is an extractive guard, not a Chinese language parser.
function quantityClaim(s:string){
  return /\p{N}/u.test(s)||/[零〇一二两兩三四五六七八九十百千万萬亿億兆壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]{2,}/u.test(s)||
    /[零〇一二两兩三四五六七八九十百千万萬亿億壹贰貳叁參肆伍陆陸柒捌玖拾佰仟](?=[个個页頁件张張次台箱套份条條笔筆枚项項人元角吨噸斤米年天日月周时時点點分秒倍成%％])/u.test(s)||
    /[=：:]\s*[零〇一二两兩三四五六七八九十百千万萬亿億壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]/u.test(s)
}
// Only the host can attach these typed lines to a successful summary result.
// Use exact strings from the cited pages, never guess a metric from prose.
export function matchesSummary(state:Pick<AgencyState,'entries'|'lastPlan'|'evidenceFrom'>,body:string){
  const lines=new Set<string>()
  let required=false
  for(const {event} of state.lastPlan?.basis??[]){
    const e=state.entries[event-1]
    if(!e?.resultFor||e.seq<(state.evidenceFrom??1))continue
    const action=state.entries[e.resultFor-1]
    if(action.effect!=='read'||action.action?.op!=='summarize_table')continue
    required=true
    const r=e.event.response
    if(!object(r)||'error' in r||'denied' in r||!Array.isArray(r.statements))return false
    for(const item of r.statements)if(typeof item==='string')lines.add(item)
    if(e.exactEvidencePaths?.includes('reportLines')&&Array.isArray(r.reportLines))
      for(const item of r.reportLines)if(typeof item==='string')lines.add(item)
  }
  if(!required)return true
  const claims=body.split(/\r?\n/).map(row=>row.trim()).filter(quantityClaim)
  return claims.length>0&&claims.every(row=>lines.has(row))
}

// A number copied from a table cannot serve as an independently computed
// aggregate. Reconstruct rows only from cited, contiguous, host-verified pages.
type ReadState=Pick<AgencyState,'entries'|'lastPlan'|'evidenceFrom'>
function citedReads(state:ReadState){
  const out:{op:string;args:Bag;result:Bag}[]=[]
  for(const seq of new Set(state.lastPlan?.basis.map(b=>b.event)??[])){
    const e=state.entries[seq-1]
    if(!e?.resultFor||e.seq<(state.evidenceFrom??1))continue
    const request=state.entries[e.resultFor-1]
    const r=e.event.response
    if(!request?.action||request.effect!=='read'||!object(r)||'error' in r||'denied' in r)continue
    out.push({op:request.action.op,args:request.action,result:r})
  }
  return out
}
// Explain the type of a failed heading binding without suggesting a new
// value or inferring direction from the proposed answer. Recompute before
// retrying, so a second delivery can never repair the contract by itself.
export function comparisonRecovery(state:ReadState,body:string,goal:string){
  const compared=citedReads(state).filter(read=>read.op==='compare_sets')
  if(!compared.length)return
  const bindings=new Map<string,string>()
  for(const {result} of compared)if(Array.isArray(result.named))for(const n of result.named){
    if(!object(n)||typeof n.heading!=='string'||typeof n.metric!=='string'||!goal.includes(n.heading))continue
    bindings.set(n.heading,n.metric+(integer(n.value)?'（计数）':'（键原值）'))
  }
  const standard=new Set([...Object.values(metricLabels),...Object.values(differenceLabels)])
  const headings=body.split(/\r?\n/).flatMap(line=>{
    const split=line.indexOf('='),label=line.slice(0,split).trim()
    return split>0&&label.length<=40&&goal.includes(label)&&!standard.has(label)?[label]:[]
  })
  if(!headings.length)return
  return {reason:'unverified_mapping',op:'compare_sets',
    current:[...new Set(headings)].slice(0,12).map(heading=>({heading,issuedAs:bindings.get(heading)??'没有映射'})),
    instruction:'正文与标题所绑定的计数或原值不符。先检查列名、方向和结果类型。若绑定错误，保持筛选和组合键，再次调用 compare_sets 修正 names，逐个列键须用 leftOnlyKeys、rightOnlyKeys、leftRepeatedKeys、rightRepeatedKeys，不能用计数字段。依据新页 namedLines 交付，不能只改引用重交。'}
}

// Keep the operation and actual scope alongside the owner's receipt. A display
// alias is not the name of a field in the source document.
export function calculationNotes(state:ReadState){
  const notes=new Set<string>()
  const describe=(conditions:unknown[])=>conditions.filter(object).map(item=>
    JSON.stringify(item.column)+(item.not?' 不等于 ':' = ')+JSON.stringify(item.value)).join(' 且 ')
  for(const {op,args,result:r} of citedReads(state)){
    if(op!=='summarize_table'&&op!=='compare_sets')continue
    if(!integer(r.matched)||!integer(r.totalRows))continue
    if(op==='summarize_table'){
      const value=typeof args.value==='string'?'统计列「'+args.value+'」':'记录计数'
      notes.add(value+' · 匹配 '+r.matched+' / '+r.totalRows+' 行')
      if(Array.isArray(args.where)&&args.where.length)notes.add('统计筛选 '+describe(args.where))
    }else{
      if(!object(r.left)||!object(r.right))continue
      notes.add('集合对比 · 覆盖 '+r.matched+' / '+r.totalRows+' 行 · 左侧去重 '+String(r.left.unique)+'，右侧去重 '+String(r.right.unique))
      if(Array.isArray(args.left)&&Array.isArray(args.right))
        notes.add('左侧筛选 '+describe(args.left)+' · 右侧筛选 '+describe(args.right))
      if(Array.isArray(r.named))for(const entry of r.named){
        if(object(entry)&&typeof entry.heading==='string'&&typeof entry.metric==='string')
          notes.add(entry.heading+' 对应「'+entry.metric+'」'+(integer(entry.value)?' '+entry.value:''))
      }
    }
  }
  return [...notes].slice(0,20)
}
function readRanges(text:string,reads:ReturnType<typeof citedReads>){
  const ranges:[number,number][]=[]
  for(const {op,result:r} of reads){
    if(op!=='read_source'||typeof r.content!=='string'||!integer(r.offset)||!r.content)continue
    if(r.content!==text.slice(r.offset,r.offset+r.content.length))continue
    ranges.push([r.offset,r.offset+r.content.length])
  }
  const covered:[number,number][]=[]
  for(const [from,to] of ranges.sort((a,b)=>a[0]-b[0])){
    const last=covered.at(-1)
    if(last&&last[1]>=from)last[1]=Math.max(last[1],to)
    else covered.push([from,to])
  }
  return covered
}
function observedRecords(text:string,reads:ReturnType<typeof citedReads>){
  const ranges=readRanges(text,reads)
  const first=ranges[0]
  if(!first||first[0]!==0)return
  if(first[1]===text.length)return table(text)
  // An incomplete JSON array does not establish the field layout of other rows.
  if(/^\s*\[/.test(text))return
  const lines:string[]=[]
  for(const [start,end] of ranges){
    let segment=text.slice(start,end)
    if(start>0&&text[start-1]!=='\n')segment=segment.slice(segment.indexOf('\n')<0?segment.length:segment.indexOf('\n')+1)
    if(end<text.length)segment=segment.slice(0,segment.lastIndexOf('\n')+1)
    if(segment.trim())lines.push(segment)
  }
  return table(lines.join('\n'))
}
const numeric=/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?$/
// Preserve the subject, quantity and unit as one extract. Product identifiers
// remain usable in prose and are checked separately by the evidence ledger.
function supportedProse(text:string,ranges:[number,number][],body:string){
  const parts=(s:string)=>s.normalize('NFKC').replace(/^\s*\d+[.)、]\s+/gm,'').split(/[。！？!?\r\n；;]+|(?<!\d)\.(?:\s+|$)/u)
    .map(x=>x.trim().replace(/\s+/gu,' ')).filter(Boolean)
  const source=new Set(ranges.flatMap(([start,end])=>parts(text.slice(start,end))))
  const id=/[A-Za-z](?=[A-Za-z0-9_-]{0,96}\d)[A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*/g
  return parts(body).every(line=>!quantityClaim(line.replace(id,''))||
    !numeric.test(line)&&source.has(line))
}
export function matchesTableText(state:ReadState,text:string,body:string,goal=''){
  const reads=citedReads(state)
  // An unqualified result line has one interpretation. Different partitions,
  // key definitions or measures cannot share the same unqualified proof.
  const definitions=new Map<string,Set<string>>()
  for(const {op,args,result} of reads){
    if(op!=='compare_sets'&&op!=='summarize_table')continue
    const params=Object.fromEntries(Object.entries(args).filter(([k])=>k!=='offset'&&k!=='names'))
    const scopes=definitions.get(op)??new Set<string>()
    scopes.add(hash([params,result.source??'']))
    if(scopes.size>1)return false
    definitions.set(op,scopes)
  }
  const summary=reads.some(e=>e.op==='summarize_table')
  const compared=reads.some(e=>e.op==='compare_sets')
  // Removing a comparison citation cannot turn a derived assertion into
  // plain text. An uncited result can reserve a label but never prove a key.
  const derived=new Set([...Object.values(differenceLabels),...Object.values(metricLabels)])
  for(const e of state.entries){
    if(!e.resultFor||e.seq<(state.evidenceFrom??1))continue
    const source=state.entries[e.resultFor-1]
    const r=e.event.response
    if(source?.effect!=='read'||source.action?.op!=='compare_sets'||!object(r)||'error' in r||'denied' in r||!Array.isArray(r.named))continue
    for(const alias of r.named)if(object(alias)&&typeof alias.heading==='string'&&goal.includes(alias.heading))derived.add(alias.heading)
  }
  const lines=body.split(/\r?\n/).map(s=>s.trim())
  const required=new Set(lines.filter(s=>{
    // A colon can itself be part of a requested heading. Match the complete
    // heading before checking its separator. A prose excerpt may also begin
    // with a short label used for a count, e.g. a side or location.
    for(const label of derived){
      if(!s.startsWith(label))continue
      const tail=s.slice(label.length).trimStart()
      if(/^[=＝]/u.test(tail))return true
      if(/^[:：]/u.test(tail)&&(compared||!Object.values(metricLabels).includes(label)||quantityClaim(tail)))return true
    }
    return false
  }))
  const claims=lines.filter(s=>required.has(s)||quantityClaim(s)||compared&&s.includes('='))
  if(!summary&&!claims.length)return true
  const records:{columns:string[];values:string[]}[]=[]
  const computed=new Set<string>()
  const headings=new Map<string,string>()
  const reserve=(label:string,metric:string)=>{
    if(headings.has(label)&&headings.get(label)!==metric)return false
    headings.set(label,metric)
    return true
  }
  for(const {op,result:r} of reads){
    if(op==='compare_sets'){
      if(Array.isArray(r.statements))for(const s of r.statements)if(typeof s==='string'){
        computed.add(s)
      }
      const aliases=new Map<string,string>()
      if(Array.isArray(r.named))for(const named of r.named){
        if(!object(named)||typeof named.heading!=='string'||typeof named.metric!=='string'||!goal.includes(named.heading))continue
        if(!reserve(named.heading,named.metric))return false
        if(integer(named.value))computed.add(named.heading+'='+named.value)
        else if(typeof named.field==='string')aliases.set(named.field,named.heading)
      }
      // Preserve which difference this key proves, not just whether the key appeared.
      for(const heading of Object.values(differenceLabels))if(!reserve(heading,heading))return false
      if(Array.isArray(r.rows))for(const line of differenceRows(r.rows,aliases))computed.add(line)
    }
    if(op==='inspect_table'&&Array.isArray(r.rows)&&Array.isArray(r.columns)){
      const columns=r.columns.filter(v=>typeof v==='string')
      for(const row of r.rows)if(object(row)&&Array.isArray(row.values)&&row.values.every(v=>typeof v==='string'))
        records.push({columns,values:row.values})
    }
  }
  if([...required].some(line=>!computed.has(line)))return false
  if(summary)return matchesSummary(state,lines.filter(s=>!required.has(s)).join('\n'))
  // Pure prose and incomplete excerpts continue through the usual extractive
  // checks. A recognized table only licenses combinations from visible rows.
  try{
    const sheet=observedRecords(text,reads)
    if(sheet)for(const row of sheet.body)records.push({columns:sheet.keys,values:row.values})
  }catch{/* Do not synthesize rows from malformed fragments. */}
  const hasMeasures=records.some(r=>r.values.some(v=>numeric.test(v)))
  const ranges=readRanges(text,reads)
  const missingHeader=ranges.length>0&&ranges[0][0]!==0
  const literals=new Set<string>()
  for(const [from,to] of ranges){
    const parts=text.slice(from,to).split(/\r?\n/)
    if(from>0&&text[from-1]!=='\n')parts.shift()
    if(to<text.length)parts.pop()
    for(const line of parts)if(line.trim()&&!numeric.test(line.trim()))literals.add(line.trim())
  }
  if(!missingHeader&&!compared&&!hasMeasures&&ranges.length&&!records.some(r=>r.columns.length>1)){
    // A raw excerpt is the sole quantitative authority for a free-text source.
    return supportedProse(text,ranges,body)
  }
  // A locator that is also some other row's note cannot identify a record.
  // Bind both shorthand and fully qualified labels to one observed row.
  const positions=new Map<string,number>()
  const locate=(key:string,n:number)=>{
    if(key)positions.set(key,positions.has(key)&&positions.get(key)!==n?-1:n)
  }
  for(const [n,{columns,values}] of records.entries())for(const [i,v] of values.entries()){
    if(!v)continue
    locate(v,n)
    locate(columns[i]+'='+v,n)
  }
  return claims.every(line=>{
    if(computed.has(line))return true
    const split=line.indexOf('=')
    if(compared&&split>0&&headings.has(line.slice(0,split).trim()))return false
    if(literals.has(line))return true
    if(numeric.test(line))return false
    return records.some(({columns,values},n)=>{
      if(line===values.join(',')||line===values.join('\t'))return true
      return values.some((v,i)=>{
        if(!v||!line.endsWith(v))return false
        if(line===v&&!numeric.test(v)&&columns.length===1)return true
        const field=columns[i]+'='+v
        if(!line.endsWith(field))return false
        const locator=line.slice(0,-field.length).trim()
        return !locator||positions.get(locator)===n
      })
    })
  })
}

// Give a recovery path, never a value the caller has not already read.
export function coverageGap(state:ReadState,length:number,goal=''):CoverageGap|undefined{
  const reads=new Map<string,Series>()
  const mustCover=new Set<string>()
  const needsRaw=new Set<string>()
  const rawReads=new Set<string>()
  const refs=state.lastPlan?.basis??[]
  for(const e of state.entries){
    if(!e.resultFor||e.seq<(state.evidenceFrom??1))continue
    const request=state.entries[e.resultFor-1]
    if(!request?.action||request.effect!=='read')continue
    const r=e.event.response
    if(!object(r)||'error' in r||'denied' in r)continue
    const {op,offset=0,...params}=request.action
    if(!integer(offset)||offset!==r.offset)continue
    const raw=op==='read_source'
    const total=raw?r.length:r.totalDetails
    if(!integer(total))continue
    if(raw&&total!==length)continue
    const linked=refs.some(b=>b.event===e.seq)
    const summary=op==='summarize_table'&&linked
    const comparison=op==='compare_sets'&&linked
    const scoped=summary&&hasSelection(goal)
    if(summary&&(!integer(r.matched)||!integer(r.totalRows)||r.matched===0||r.matched>r.totalRows||
      (scoped||r.matched!==r.totalRows)&&!requestedSelection(goal,params.where)))
      return {reason:'partial_summary',op,instruction:scoped?
        '本次统计与本人写明的筛选范围不符。请完整核对每个等值条件和实际匹配行，不可移除条件或用全表合计代替。':
        '匹配范围不全。筛选小计不能证明全表完成，只有委托要求全表结果时才去除筛选重新计算并引用。'}
    if(op==='inspect_table'&&(!integer(r.matched)||r.matched===0||r.matched!==r.totalRows))continue
    const count=raw?typeof r.content==='string'?r.content.length:-1:Array.isArray(r.rows)?r.rows.length:-1
    if(count<0||offset+count>total)continue
    const key=hash([op,params,r.source??'',total])
    if(summary||comparison)mustCover.add(key)
    if(raw)rawReads.add(key)
    if(scoped||(op==='compare_sets'||summary)&&r.matched!==r.totalRows)needsRaw.add(key)
    const g:Series=reads.get(key)??{op,total,ranges:[],cited:false,incomplete:false}
    // Mixed scopes, repeated pages or examples from another query must never
    // fill a gap in this coverage record.
    if(op==='compare_sets'&&(r.coverage!=='all_keys'||r.overlap!==0||
        !object(r.left)||!object(r.right)||!r.left.unique||!r.right.unique||
        Array.isArray(r.rows)&&r.rows.some(v=>object(v)&&v.refsTruncated===true)))g.incomplete=true
    const exact=(summary||comparison)?['statements','reportLines','namedLines'].flatMap(name=>
      e.exactEvidencePaths?.includes(name)&&Array.isArray(r[name])?r[name]:[]):[]
    if(refs.some(b=>b.event===e.seq&&!!b.quote.trim()&&
      (matches(content(op,r),b.quote.trim())||exact.includes(b.quote.trim())))){
      g.cited=true
      // Reading a page without citing it cannot fill a gap in the proof.
      g.ranges.push([offset,offset+count])
    }
    reads.set(key,g)
  }
  // A full raw page cannot promote an unrequested subtotal or an unfinished group series.
  const complete=(key:string)=>spansWhole(reads.get(key)!)
  const fullSource=[...rawReads].some(complete)
  // Excluded rows of a comparison require a separate complete original. No
  // other query can replace the comparison's own pages or resolve bad keys.
  for(const key of mustCover){
    const g=reads.get(key)!
    if(g.incomplete)return {reason:'ambiguous_keys',op:g.op,
      instruction:'两组须非空且不重叠，键须完整且来源未截断。只按原委托核对，不能修改口径来通过。'}
    if(!complete(key))return {reason:'missing_page',op:g.op,offset:firstGap(g),
      instruction:'按同一工具、同一参数补查缺页，已读的页无需重查。每页须引用该页的实质原值。'}
    if(needsRaw.has(key)&&!fullSource){
      const offset=Math.max(0,...[...rawReads].map(k=>firstGap(reads.get(k)!)))
      return {reason:'missing_original',op:'read_source',offset,
        instruction:'计算未覆盖全部原始行。还需用 read_source 核对原文至末页，已读页无需重查。提交时同时引用原文每页及计算每页的实际原值。'}
    }
  }
  if([...reads.keys()].some(key=>!needsRaw.has(key)&&complete(key)))return
  const candidates=[...reads.values()].filter(g=>g.cited&&!g.incomplete).sort((a,b)=>firstGap(b)-firstGap(a))
  const g=candidates[0]
  if(g)return {reason:'missing_page',op:g.op,offset:firstGap(g),
    instruction:'该范围的引用不连续，请按原参数核实并逐页引用。已读页无需重查。'}
  return {reason:'no_full_read',op:'read_source',offset:0,
    instruction:'缺少完整范围的实质引用。可读取获准正文并逐页引用，已有结果时直接引用实际原值。'}
}
export function coversSource(state:ReadState,length:number){
  return !coverageGap(state,length)
}

// Reading all pages is necessary, but says nothing about the scope of what
// the owner will get. Apply the same projection to every row of a group and
// every member of a selected set. The prose review still checks user intent.
export function outputGap(state:ReadState,body:string,goal:string,scope:unknown,text?:string){
  const lines=new Set(body.split(/\r?\n/).map(s=>s.trim()))
  const groups:Set<number>[]=[]
  const reads=citedReads(state)
  const pureSummary=reads.length>0&&reads.every(r=>r.op==='summarize_table')
  if(pureSummary||reads.some(r=>r.op==='summarize_table'&&r.result.matched!==r.result.totalRows)){
    const permitted=new Set<string>()
    for(const {result:r} of reads)for(const list of [r.statements,r.reportLines])
      if(Array.isArray(list))for(const line of list)if(typeof line==='string')permitted.add(line)
    if([...lines].some(line=>line&&!permitted.has(line)))
      return '只有统计依据时，请只交付所选凭证行，不加标题或额外断言。另有事实需说明时先核实并引用原始资料。'
  }
  // Literal reading must not be an escape hatch from the row-level proof
  // required by inspect_table. Reconstruct only the ranges actually cited.
  if(reads.length&&reads.every(r=>r.op==='inspect_table'||r.op==='read_source')){
    const tables=reads.filter(r=>r.op==='inspect_table').map(r=>r.result)
    if(text&&reads.some(r=>r.op==='read_source')){
      let sheet
      try{sheet=observedRecords(text,reads)}catch{/* Prose is not a table. */}
      if(sheet&&sheet.keys.length>1&&new Set(sheet.keys).size===sheet.keys.length&&
        sheet.body.every(row=>row.values.length===sheet.keys.length)){
        tables.push({columns:sheet.keys,rows:sheet.body})
      }
    }
    let anchored=!tables.length
    for(const r of tables){
      const headers=r.columns
      if(!Array.isArray(headers)||!Array.isArray(r.rows))continue
      for(const row of r.rows){
        if(!object(row)||!Array.isArray(row.values))continue
        const values=row.values
        if(values.length>1&&values.some(v=>typeof v==='string'&&!!v&&lines.has(v)))
          return '多列表中落单的原值不能证明归属。请写整行原文或带定位列的字段值，涉及分组和差异时用计算工具。'
        if(lines.has(values.join(','))||lines.has(values.join('\t')))anchored=true
        if(values.some((v,i)=>!!v&&[...lines].some(line=>line.endsWith(headers[i]+'='+v))))anchored=true
      }
    }
    if(!anchored)return '仅凭表格明细不能交付无对应字段的结论。只摘录时请给出原行或带列名的原值。统计请用 summarize_table，对照、重复或差异请用 compare_sets，按要求引用并复制计算工具签发的相应结果行。'
  }
  const required:{side:string;family:string;seen:boolean}[]=[]
  let hasSetResult=false
  for(const {op,args,result:r} of reads){
    if(!Array.isArray(r.rows))continue
    if(op==='summarize_table'&&Array.isArray(args.group)&&args.group.length){
      for(const row of r.rows.filter(object)){
        const whole=summaryLine(args as AgencyAction,row).some(s=>lines.has(s))
        const fields=new Set<number>()
        statements(row).forEach((s,j)=>{if(whole||lines.has(s))fields.add(j)})
        groups.push(fields)
      }
    }
    if(op!=='compare_sets')continue
    if(Array.isArray(r.statements)&&r.statements.some(s=>lines.has(s)))hasSetResult=true
    if(Array.isArray(r.named)&&r.named.some(v=>object(v)&&typeof v.heading==='string'&&goal.includes(v.heading)&&
       integer(v.value)&&lines.has(v.heading+'='+v.value)))hasSetResult=true
    const aliases=new Map<string,string>()
    if(Array.isArray(r.named))for(const v of r.named)
      if(object(v)&&typeof v.field==='string'&&typeof v.heading==='string'&&goal.includes(v.heading))
        aliases.set(v.field,v.heading)
    for(const canonical of differenceRows(r.rows)){
      const stop=canonical.indexOf('=')
      const field=Object.entries(differenceLabels).find(([,x])=>x===canonical.slice(0,stop))?.[0]
      if(!field)continue
      const alias=aliases.get(field)
      const seen=lines.has(canonical)||!!(alias&&lines.has(alias+canonical.slice(stop)))
      required.push({family:field.endsWith('OnlyKeys')?'only':'repeated',
        side:field.startsWith('left')?'left':'right',seen})
    }
  }
  const all=new Set(groups.flatMap(g=>[...g]))
  if(groups.length&&(!all.size||groups.some(g=>g.size!==all.size)))
    return '分组统计未交齐。每组应交相同的指标。需要整组明细时逐行采用各页 reportLines。只核实了部分时写 partial。'
  const touched=required.filter(x=>x.seen)
  if(reads.some(r=>r.op==='compare_sets')&&!hasSetResult&&!touched.length)
    return '请把比较结果绑定到所引页的计数或键值，按原字段或经确认的自定义标题逐行列出。'
  if(scope!==undefined&&(!object(scope)||!['left','right'].includes(String(scope.side))||
      typeof scope.instruction!=='string'||scope.instruction.trim().length<2||!goal.includes(scope.instruction)||
      !touched.length||touched.some(x=>x.side!==scope.side)))
    return '只列单侧明细时必须说明哪一侧，附本人委托原文，且全部明细须与选择一致。'
  const families=new Set(touched.map(x=>x.family))
  if(required.some(x=>families.has(x.family)&&(!object(scope)||x.side===scope.side)&&!x.seen))
    return '所列差异或重复明细不全。请核对每页的 reportLines。委托明确只列一侧时可附 onlySide 及委托原文。无法列全时写 partial。'
}
