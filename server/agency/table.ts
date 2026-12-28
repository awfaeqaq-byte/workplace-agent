import type {AgencyAction,Bag,Capability} from '../../shared/agency.ts'
import {table} from '../tabular.ts'
import {encode,forbidden,hash,object} from './json.ts'

type Sheet=ReturnType<typeof table>
type Row=Sheet['body'][number]
function parse(text:string){
  if(text.length>200_000)throw Error('表格超过本次试算范围。')
  const data=table(text)
  const {keys,body}=data
  if(!body.length||!keys.length||keys.length>80||new Set(keys).size!==keys.length||
     keys.some(k=>!k.trim()||!k.isWellFormed()||k.includes('\0')||forbidden(k)||k.length>96)||
     body.some(r=>r.values.length!==keys.length||r.values.some(v=>!v.isWellFormed()||v.includes('\0'))))
    throw Error('需要唯一表头和列数一致的记录。')
  return data
}
// An explicit JSON record list must not fall back to free-text arithmetic after
// losing a key or the digits of a number. Ordinary text and Markdown stay readable.
export function recordListIssue(text:string):string|undefined{
  if(!/^\s*\[\s*\{/.test(text))return
  try{parse(text)}catch{
    return '无法无损核对这份 JSON 台账。请检查字段是否唯一、各行列名是否一致，并将小数或大整数写为十进制文本。修正后再委托。'
  }
}
export function tableCapabilities(text:string):Capability[]{
  let sheet:Sheet
  try{sheet=parse(text)}catch{return []}
  const column={type:'string',enum:sheet.keys}
  const dimensions=unitColumns(sheet)
  const unitNotice=dimensions.length?' 表头可能表示量纲的列为 '+encode(dimensions)+'。核对列含义，不能把不同计量单位或币种直接加总。':''
  const keys={type:'array',items:column,minItems:1,maxItems:8,uniqueItems:true}
  const predicate={type:'object',additionalProperties:false,required:['column','value'],
    properties:{column,value:{type:'string',maxLength:400},not:{type:'boolean'}}}
  const filter={type:'array',items:predicate,maxItems:10}
  const offset={type:'integer',minimum:0,maximum:sheet.body.length*2}
  const names={type:'object',additionalProperties:false,description:'委托指定计数或差异键的标题时，逐项映射到原始标题。数量和具体键值分别指定。交付时键值每行一个，组合键使用 JSON 数组。',
    properties:Object.fromEntries(Object.entries(allLabels).map(([k,label])=>[k,{type:'string',description:label,minLength:1,maxLength:40}]))}
  const tool=(name:string,description:string,properties:Bag,required:string[]):Capability=>({
    name,effect:'read',description,
    ...(['compare_sets','summarize_table'].includes(name)&&{exactEvidencePaths:['statements','reportLines']}),
    evidencePaths:name==='compare_sets'?['left.unique','left.extraRows','right.unique','right.extraRows','common',
      'leftOnly','rightOnly','rows.key','rows.left','rows.right']:
      name==='inspect_table'?['rows.values']:['matched','rows.key','rows.count','rows.unit','rows.sum','rows.min','rows.max'],
    inputSchema:{type:'object',properties:{...properties,offset},additionalProperties:false,required},
  })
  const help='筛选为同时成立的字段等值条件数组，not=true 排除该值。统计覆盖全部匹配，明细截断时用 nextOffset 翻页。引用时可选本页原值或 statements 中的一整行。'
  return [
    tool('inspect_table','读取获准表的列、行号、总量与明细。原始行中单独一格不能证明归属或差异。集合关系用 compare_sets，分组与统计用 summarize_table。'+help,{where:filter},[]),
    tool('compare_sets','按 keys 组合键比较两组不同筛选 left 和 right。交付时可按需整行复制 reportLines 里的枚举结果。统计两边去重数、空键、重复、交集及差集。完整核对需两侧非空、无交叠、键和依据齐全。若 matched 少于 totalRows，另须用 read_source 读完并引用每页原文，同时保留对比每页的引用。'+help,
      {keys,left:filter,right:filter,names},['keys','left','right']),
    tool('summarize_table','默认统计全表行数。求全表合计只填 value。按需筛选或分组。若有独立的单位列，指定 unit 防止组内单位混算。交付统计（含部分结果）时，逐组同一行报告多项指标用 reportLines，单项用 statements。逐行原样选取，不附加数量或序号，引用对应结果行或 rows 原值。'+unitNotice+help,
      {where:filter,group:{...keys,description:'仅按组统计时填写。全表统计省略。'},
        value:{...column,description:'要求和的十进制数值列。'},
        unit:{...column,description:'仅用于存放计量单位的独立列。无此列时省略，不能与 value 同列。'}},[]),
  ]
}

export const metricLabels:Record<string,string>={leftUnique:'左侧去重数',rightUnique:'右侧去重数',common:'共同键数',
  leftOnly:'仅左侧',rightOnly:'仅右侧',leftExtra:'左侧重复行',rightExtra:'右侧重复行'}
export const differenceLabels={leftOnlyKeys:'仅左侧的键',rightOnlyKeys:'仅右侧的键',
  leftRepeatedKeys:'左侧重复的键',rightRepeatedKeys:'右侧重复的键'} as const
const allLabels:Record<string,string>={...metricLabels,...differenceLabels}
function indexOf(sheet:Sheet,name:unknown){
  const i=typeof name==='string'?sheet.keys.indexOf(name):-1
  if(i<0)throw Error('请核对字段。')
  return i
}
function select(sheet:Sheet,filter:unknown){
  if(!Array.isArray(filter)||filter.length>10)throw Error('筛选条件应为数组。')
  const conditions=filter.map(f=>{
    if(!object(f)||typeof f.value!=='string'||Object.keys(f).some(k=>!['column','value','not'].includes(k))||
       f.not!==undefined&&typeof f.not!=='boolean')throw Error('筛选条件格式错误。')
    return {i:indexOf(sheet,f.column),value:f.value,not:f.not===true}
  })
  return sheet.body.filter(r=>conditions.every(c=>(r.values[c.i]===c.value)!==c.not))
}
function groupBy(sheet:Sheet,rows:Row[],columns:unknown,skipEmpty:boolean){
  if(!Array.isArray(columns)||columns.length>8||new Set(columns).size!==columns.length)
    throw Error('请指定不重复的分组键。')
  const fields=columns.map(k=>indexOf(sheet,k))
  const groups=new Map<string,Row[]>()
  const empty:Row[]=[]
  for(const row of rows){
    const values=fields.map(i=>row.values[i])
    if(skipEmpty&&values.includes('')){empty.push(row);continue}
    const key=encode(values)
    const group=groups.get(key)??[]
    group.push(row)
    groups.set(key,group)
  }
  return {groups,empty}
}
function counts(x:ReturnType<typeof groupBy>){
  return {unique:x.groups.size,missingKey:x.empty.length,extraRows:[...x.groups.values()].reduce((a,g)=>a+g.length-1,0)}
}
// Never compare pre-rounded totals, and never coerce business identifiers to numbers.
function unitColumns(sheet:Sheet){
  // Hints only. Do not guess a unit from the values themselves.
  const names=new Set(['计量单位','单位','币种','计价单位','货币代码','unit','units','uom','unitofmeasure','currency','currencycode'])
  return sheet.keys.filter(k=>names.has(k.normalize('NFKC').toLowerCase().replace(/[\s_-]/gu,'')))
}
function moneyStats(rows:Row[],i:number){
  const entries=rows.map(r=>{
    const cell=r.values[i]
    if(!/^[+-]?\d{1,48}(?:\.\d{1,24})?$/.test(cell))throw Error(r.ref+'并非完整十进制数，未计算部分合计。')
    return {digits:BigInt(cell.replace('.','')),scale:(cell.split('.')[1]??'').length}
  })
  const scale=Math.max(...entries.map(v=>v.scale))
  const numbers=entries.map(v=>v.digits*10n**BigInt(scale-v.scale))
  function decimal(v:bigint){
    const digits=String(v<0n?-v:v).padStart(scale+1,'0')
    const fraction=scale?digits.slice(-scale).replace(/0+$/,''):''
    return (v<0n?'-':'')+(scale?digits.slice(0,-scale):digits)+(fraction?'.'+fraction:'')
  }
  return {sum:decimal(numbers.reduce((a,b)=>a+b,0n)),min:decimal(numbers.reduce((a,b)=>a<b?a:b)),
    max:decimal(numbers.reduce((a,b)=>a>b?a:b))}
}
// Derive display strings from typed calculations. A valid number alone never
// proves which metric it describes. Group and unit travel with the value.
export function statements(row:Bag){
  const group=Array.isArray(row.key)&&row.key.length?encode(row.key)+' · ':''
  const unit=typeof row.unit==='string'?' '+encode(row.unit):''
  const labels=[['count','行数'],['sum','合计'],['min','最小值'],['max','最大值']]
  return labels.filter(([key])=>row[key]!==undefined).map(([key,label])=>
    group+label+'='+String(row[key])+(key==='count'?'':unit))
}
// A whole group can be delivered in one verified line without asking the
// model to transcribe individual numbers into arbitrary prose or column order.
function cell(value:unknown){
  const s=String(value)
  return s&&s.trim()===s&&!/[|\r\n=\t"\\\u2028\u2029]/u.test(s)?s:
    encode(s).replaceAll('|','\\u007c').replaceAll('=','\\u003d').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')
}
export function summaryLine(action:AgencyAction,row:Bag){
  const groups=Array.isArray(action.group)?action.group:[]
  const keys=Array.isArray(row.key)?row.key:[]
  const parts=groups.map((g,i)=>'分组「'+cell(g)+'」='+cell(keys[i]))
  if(!parts.length)return []
  parts.push('行数='+String(row.count))
  if(typeof action.value==='string'){
    const suffix=row.unit===undefined?'':' '+cell(row.unit)
    const label=cell(action.value)
    parts.push(label+'合计='+String(row.sum)+suffix,label+'最小值='+String(row.min)+suffix,
      label+'最大值='+String(row.max)+suffix)
  }
  const full=parts.join(' | ')
  return [full]
}
export function differenceRows(rows:unknown[],labels=new Map<string,string>()){
  const lines:string[]=[]
  for(const row of rows){
    if(!object(row)||!Array.isArray(row.key)||!row.key.length||!row.key.every(k=>typeof k==='string'&&k)||
       typeof row.left!=='number'||!Number.isSafeInteger(row.left)||row.left<0||
       typeof row.right!=='number'||!Number.isSafeInteger(row.right)||row.right<0)continue
    const key=row.key.length===1&&!/^\[|[=\r\n\u2028\u2029]/u.test(row.key[0])?row.key[0]:
      encode(row.key).replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')
    const add=(field:keyof typeof differenceLabels)=>{
      lines.push(differenceLabels[field]+'='+key)
      if(labels.has(field))lines.push(labels.get(field)+'='+key)
    }
    if(row.left>0&&row.right===0)add('leftOnlyKeys')
    if(row.right>0&&row.left===0)add('rightOnlyKeys')
    if(row.left>1)add('leftRepeatedKeys')
    if(row.right>1)add('rightRepeatedKeys')
  }
  return lines
}
function page(meta:Bag,details:Bag[],offset:number,action?:AgencyAction){
  const summary=action?.op==='summarize_table'
  if(!Number.isSafeInteger(offset)||offset<0||offset>details.length)throw Error('明细偏移量无效。')
  const rows:Bag[]=[]
  const display:string[]=[],reportLines:string[]=[]
  let reportComplete=true
  let size=encode(meta).length
  for(const row of details.slice(offset)){
    const lines=summary?statements(row):[]
    const report=summary?summaryLine(action,row):action?.op==='compare_sets'?differenceRows([row]):[]
    size+=encode(row).length+1+(summary?encode(lines).length:0)
    // Optional rendering must not crowd raw evidence off the page.
    if(size>3600||rows.length>=40)break
    if(encode(reportLines).length+encode(report).length<=3200&&report.every(s=>s.length<=500))reportLines.push(...report)
    else reportComplete=false
    rows.push(row)
    display.push(...lines)
  }
  if(!rows.length&&offset<details.length)throw Error('明细记录过长，未展示部分行。请按原件核实。')
  const more=offset+rows.length<details.length
  return {...meta,totalDetails:details.length,offset,rows,...(summary?{statements:display}:{}),
    ...(reportComplete&&reportLines.length>0&&{reportLines}),truncated:more||offset>0,...(more?{nextOffset:offset+rows.length}:{})}
}

export function operateTable(text:string,action:AgencyAction):Bag{
  try{
    const sheet=parse(text)
    const meta={source:hash(text).slice(0,16),totalRows:sheet.body.length}
    const offset=action.offset===undefined?0:Number(action.offset)
    if(action.op==='compare_sets'){
      if(!Array.isArray(action.keys)||!action.keys.length||!Array.isArray(action.left)||!Array.isArray(action.right))
        throw Error('请指定双方筛选和组合键。')
      const leftRows=select(sheet,action.left),rightRows=select(sheet,action.right)
      const matched=new Set([...leftRows,...rightRows]).size
      const overlap=leftRows.length+rightRows.length-matched
      const a=groupBy(sheet,leftRows,action.keys,true)
      const b=groupBy(sheet,rightRows,action.keys,true)
      const details:Bag[]=[]
      const refs=(v:Row[])=>v.slice(0,8).map(r=>r.ref)
      let common=0
      for(const key of new Set([...a.groups.keys(),...b.groups.keys()])){
        const left=a.groups.get(key)??[],right=b.groups.get(key)??[]
        if(left.length&&right.length)common++
        if(left.length!==1||right.length!==1)details.push({key:JSON.parse(key),left:left.length,right:right.length,
          leftRefs:refs(left),rightRefs:refs(right),refsTruncated:left.length>8||right.length>8})
      }
      for(const [side,empty] of [['left',a.empty],['right',b.empty]] as const)
        for(const row of empty)details.push({side,missingKey:row.ref})
      const left=counts(a),right=counts(b),leftOnly=left.unique-common,rightOnly=right.unique-common
      const values:Record<string,number>={leftUnique:left.unique,rightUnique:right.unique,common,leftOnly,rightOnly,
        leftExtra:left.extraRows,rightExtra:right.extraRows}
      const statements=Object.entries(values).map(([key,v])=>metricLabels[key]+'='+v)
      const labels=action.names??{}
      if(!object(labels)||new Set(Object.values(labels)).size!==Object.keys(labels).length)throw Error('统计与明细标题须唯一。')
      const named=Object.entries(labels).map(([field,label])=>{
        if(!Object.hasOwn(allLabels,field)||typeof label!=='string'||!label||label.trim()!==label||
          label.length>40||/[=\r\n]/.test(label)||Object.values(allLabels).includes(label))
          throw Error('仅对原委托明确指定的自定义标题进行字段映射。')
        return {heading:label,metric:allLabels[field],...(Object.hasOwn(values,field)?{value:values[field]}:{field})}
      })
      return page({...meta,matched,overlap,left,right,common,leftOnly,rightOnly,statements,named,
        coverage:a.empty.length+b.empty.length?'unresolved':'all_keys',keys:action.keys},details,offset,action)
    }
    const rows=select(sheet,action.where===undefined?[]:action.where)
    if(action.op==='inspect_table')return page({...meta,columns:sheet.keys,matched:rows.length},rows,offset)
    if(action.op!=='summarize_table')throw Error('未知表格操作。')
    const grouped=groupBy(sheet,rows,action.group===undefined?[]:action.group,false)
    const unit=action.unit===undefined?-1:indexOf(sheet,action.unit)
    const value=action.value===undefined?-1:indexOf(sheet,action.value)
    if(unit>=0&&unit===value)throw Error('数值列不能同时作为单位列。无独立单位列时请省略 unit。')
    const dimensions=value<0?[]:unitColumns(sheet).map(k=>indexOf(sheet,k)).filter(i=>i!==value&&i!==unit)
    const details=[...grouped.groups].map(([key,items])=>{
      for(const dim of dimensions){
        if(items.some(row=>!row.values[dim])||new Set(items.map(r=>r.values[dim])).size!==1)
          throw Error('组内存在不同或缺失的量纲候选列「'+sheet.keys[dim]+'」。请核实表头含义，按该列分组或澄清口径。')
      }
      if(unit>=0&&(items.some(r=>!r.values[unit])||new Set(items.map(r=>r.values[unit])).size!==1))
        throw Error('组内单位有缺失或冲突，请先按单位分组。')
      return {key:JSON.parse(key),count:items.length,...(unit>=0?{unit:items[0].values[unit]}:{}),
        ...(value>=0?moneyStats(items,value):{})}
    })
    return page({...meta,matched:rows.length},details,offset,action)
  }catch(e){return {error:e instanceof Error?e.message:'无法核对这份表。'}}
}
