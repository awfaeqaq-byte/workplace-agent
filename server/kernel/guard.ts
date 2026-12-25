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
// Citation and quantity checks deliberately favour withholding a draft.
// The page list comes from the reader, never from interpreting tags in HTML.
export function reviewText(answer:string,raw:string,web:string,computed?:string,documents?:string[]){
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
  for(const line of answer.split(/\n|(?<=。|！|？)/)){
    const refs=line.match(citation)??[]
    if(numbers(line).some(n=>!refs.some(r=>sources.get(r)?.has(n))))
      return '草稿中的数字、正负号或单位无法在同句标明的资料中核实'
  }
  if(/已(?:经)?[^。！？\n]{0,16}(?:提交|转账|发送|安排|通知|修改|购买|审批通过|下单|创建工单)/.test(answer))return '草稿声称执行了未授权的操作'
  if(/未确认|尚待|待核实|待定|暂不确定/.test(raw)&&!/(?:未|尚|待|需|疑|不确定)/.test(answer))return '草稿遗漏了未确认状态'
  return ''
}
export function primaryText(raw:string,web:string,computed?:string){
  const list=[raw?'[D] '+raw.slice(0,1150).toWellFormed():'',web.slice(0,1550).toWellFormed(),computed?'[C] '+computed.slice(0,750).toWellFormed():'']
  return '可核对的原始片段\n\n'+list.filter(Boolean).join('\n\n')+'\n\n模型草稿未通过核对，仅保留原文和已算出的结果。'
}
