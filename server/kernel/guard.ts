const citation=/\[(?:P\d+|D|C)\]/g
const quantity=/([+-]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?)\s*(个百分点|亿元|万元|千元|美元|欧元|港元|人民币|公里|千米|千瓦时|千瓦|千克|公斤|小时|分钟|%|‰|元|万|亿|件|台|套|吨|克|米|秒|kg|km|mm|kw|cny|usd|eur)?/gi
// Compare decimal text to avoid rounding distinct large record IDs into the
// same JS number. Preserve signs and units, including percentage points.
function numbers(s:string){
  const plain=s.normalize('NFKC').replace(/[−﹣]/g,'-').replace(citation,'').replace(/^\s*\d+\.\s+/gm,'')
  return Array.from(plain.matchAll(quantity),m=>{
    const value=m[2].toLowerCase().replaceAll(',','').replace(/^0+(?=\d)/,'').replace(/(\.\d*?)0+(?=e|$)/,'$1').replace(/\.(?=e|$)/,'')
    return (m[1]==='-'?'-':'')+value+'|'+(m[3]??'').toLowerCase()
  })
}
// Built-in recipes return an array of measurement rows. Never show a partial
// JSON value to the reviewer or let a hidden row support an assertion.
export function computationExcerpt(computed:string,limit=1800){
  if(computed.length<=limit)return computed
  const rows=JSON.parse(computed)
  if(!Array.isArray(rows))throw Error('计算结果格式不符，请核对主指标。')
  const selected:string[]=[]
  let length=2
  for(const row of rows){
    const entry=JSON.stringify(row)
    length+=entry.length+(selected.length?1:0)
    if(length>limit)break
    selected.push(entry)
  }
  return '['+selected.join(',')+']'
}
type Measurement={group:string;value:string;count:string}
function measurements(computed:string,field:string):Measurement[]{
  const rows=JSON.parse(computed)
  if(!Array.isArray(rows))return []
  return rows.flatMap(row=>row&&Object.hasOwn(row,field)&&Object.hasOwn(row,'组')?
    [{group:String(row.组),value:numbers(String(row[field]))[0],count:numbers(String(row.记录数))[0]}]:[])
}
// Each statement must fit one result row, including any accompanying count.
// Start a new statement at a literal group name. A numeric key alone could be a
// measurement. Match the longest label first and never use data as a pattern.
function checkMeasurements(line:string,metric:string,rows:Measurement[]){
  const groups=rows.filter(r=>r.group&&!/^[\d.]+$/.test(r.group)&&line.includes(r.group))
    .sort((a,b)=>b.group.length-a.group.length)
  let scope=rows,cited=false,start=0
  const matches=(claim:string)=>{
    const parts=claim.split(/[，、；;()（）]|,(?!\d{3}\b)|(?=记录数|行数|条数|合计|平均值|最大值|最小值)/)
    for(const part of parts){
      const seen=numbers(part)
      if(!seen.length)continue
      const count=metric!=='记录数'&&/记录数|行数|条数|\d\s*(?:条|行)(?:记录|数据|明细)/.test(part)
      scope=scope.filter(row=>seen.every(value=>value===(count?row.count:row.value)))
      if(!scope.length)return false
      if(!count)cited=true
    }
    return true
  }
  for(let i=0;i<line.length&&groups.length;i++){
    const named=groups.find(r=>line.startsWith(r.group,i))
    if(!named)continue
    if(!matches(line.slice(start,i)))return 'mismatch'
    scope=[named]
    start=i+named.group.length
    i=start-1
  }
  if(!matches(line.slice(start)))return 'mismatch'
  return cited?'cited':'absent'
}
const unsupportedQuantity='草稿中的数字、正负号或单位无法在同句标明的资料中核实'
const wrongField='草稿中的分组或指标与试算字段不符'
// These fixed messages are safe to put back in instructions. The rejected
// model text and the contents of source documents never become instructions.
export function correctionFor(problem:string){
  if(problem===unsupportedQuantity||problem===wrongField)
    return problem+'。请精简重写。第一句仅给出一个分组和对应主指标的原值 [C]。第二句只摘录公开资料中一条原话并标注其网页编号。第三句说明比较条件或缺口，不加数字。省略行数与明细。'
}
// Citation and quantity checks deliberately favour withholding a draft.
// The page list comes from the reader, never from interpreting tags in HTML.
export function reviewText(answer:string,raw:string,web:string,computed?:string,documents?:string[],requirePublic=false,metric?:string){
  const sources=new Map<string,Set<string>>()
  if(raw)sources.set('[D]',new Set(numbers(raw)))
  if(computed)sources.set('[C]',new Set(numbers(computed)))
  if(documents)documents.forEach((part,i)=>sources.set('[P'+(i+1)+']',new Set(numbers(part))))
  else for(const chunk of web.split(/(?=^\[P\d+\])/m)){
    const label=chunk.match(/^\[P\d+\]/)?.[0]
    if(label)sources.set(label,new Set(numbers(chunk)))
  }
  const references=answer.match(citation)??[]
  if(!references.length||references.some(r=>!sources.has(r)))return '引用缺失或指向不存在的材料'
  if(/已(?:经)?[^。！？\n]{0,16}(?:提交|转账|发送|安排|通知|修改|购买|审批通过|下单|创建工单)/.test(answer))return '草稿声称执行了未授权的操作'
  let citedPage=false,citedResult=false
  const output=sources.get('[C]')
  const measured=metric&&computed?measurements(computed,metric):undefined
  for(const line of answer.split(/\n|(?<=。|！|？)/)){
    const refs:string[]=line.match(citation)??[]
    const values=numbers(line)
    if(values.some(n=>!refs.some(r=>sources.get(r)?.has(n))))
      return unsupportedQuantity
    // A list of detached tags is not a review. A numerical calculation
    // must also be quoted in the sentence citing its actual output.
    if(!/[\p{L}\p{N}]/u.test(line.replace(citation,'')))continue
    if(requirePublic&&refs.some(r=>r.startsWith('[P')&&
      (values.length?values.some(n=>sources.get(r)?.has(n)):!refs.includes('[C]')&&!refs.includes('[D]'))))citedPage=true
    if(output&&refs.includes('[C]')){
      if(measured&&metric){
        const check=checkMeasurements(line,metric,measured)
        if(check==='mismatch')return wrongField
        if(check==='cited')citedResult=true
      }else if(!output.size||values.some(n=>output.has(n)))citedResult=true
    }
  }
  if(requirePublic&&!citedPage)return '草稿没有引用本次查到的公开原文'
  if(output&&!citedResult)return '草稿没有引用本次实际试算结果'
  if(/未确认|尚待|待核实|待定|暂不确定/.test(raw)&&!/(?:未|尚|待|需|疑|不确定)/.test(answer))return '草稿遗漏了未确认状态'
  return ''
}
export function primaryText(raw:string,web:string,computed?:string){
  const list=[raw?'[D] '+raw.slice(0,1150).toWellFormed():'',web.slice(0,1550).toWellFormed(),computed?'[C] '+computed.slice(0,750).toWellFormed():'']
  return '可核对的原始片段\n\n'+list.filter(Boolean).join('\n\n')+'\n\n模型草稿未通过核对，仅保留原文和已算出的结果。'
}
