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
  // A series of sentences also parses as one cell per line. Do not expose
  // its first sentence as a column name or silently drop it from the data.
  // Explicit record lists and single-column ledgers still work.
  if(sheet.keys.length===1&&!/^\s*\[/.test(text)&&
    (sheet.keys[0].length>32||/[。！？；!?;]|[.]\s*(?:\r?\n|$)/u.test(text)))return []
  const column={type:'string',enum:sheet.keys}
  const dimensions=unitColumns(sheet)
  const unitNotice=dimensions.length?' 表头可能表示量纲的列为 '+encode(dimensions)+'。核对列含义，不能把不同计量单位或币种直接加总。':''
  const keys={type:'array',items:column,minItems:1,maxItems:8,uniqueItems:true}
  const predicate={type:'object',additionalProperties:false,required:['column','value'],
    properties:{column,value:{type:'string',maxLength:400},not:{type:'boolean'}}}
  const filter={type:'array',items:predicate,maxItems:10}
  const offset={type:'integer',minimum:0,maximum:sheet.body.length*2}
  const names={type:'object',additionalProperties:false,description:'本人指定输出字段、标题或模板时，在首次对比就逐一映射所有非默认标题。每个标题逐字摘自一段连续委托原文。未指定时省略，不自行命名。计数和键明细分别指定。',
    properties:Object.fromEntries(Object.entries(allLabels).map(([k,label])=>[k,{type:'string',
      description:label+(Object.hasOwn(differenceLabels,k)?'，逐项列出键的原值，不计数。':
        '，只输出计数。'+(k==='leftOnly'||k==='rightOnly'?'要列原值请改用 '+k+'Keys。':'')),minLength:1,maxLength:40}]))}
  const tool=(name:string,description:string,properties:Bag,required:string[]):Capability=>({
    name,effect:'read',description,
    ...(['compare_sets','summarize_table'].includes(name)&&{exactEvidencePaths:['statements','reportLines',...(name==='compare_sets'?['namedLines']:[])]}),
    evidencePaths:name==='compare_sets'?['left.unique','left.extraRows','right.unique','right.extraRows','common',
      'leftOnly','rightOnly','rows.key','rows.left','rows.right']:
      name==='inspect_table'?['rows.values']:['matched','rows.key','rows.count','rows.unit','rows.sum','rows.min','rows.max'],
    inputSchema:{type:'object',properties:{...properties,offset},additionalProperties:false,required},
  })
  const help='筛选为同时成立的字段等值条件数组，not=true 排除该值。统计覆盖全部匹配，明细截断时用 nextOffset 翻页。引用时可选本页原值或 statements 中的一整行。'
  return [
    tool('inspect_table','读取获准表的列、行号、总量与明细。原始行中单独一格不能证明归属或差异。集合关系用 compare_sets，分组与统计用 summarize_table。'+help,{where:filter},[]),
    tool('compare_sets','核对两组记录之间的关系，包括各自重复的键、各自独有的键、交集、空键和去重数。一次指定 keys 组合键和 left、right 两组筛选。本人明确规定报告字段名时同一次必须带 names，计数用数量字段，逐个列键用以 Keys 结尾的字段。复制 namedLines 中对应行。没有指定标题则用默认 reportLines。完整核对需两侧非空、无交叠、键和依据齐全。若 matched 少于 totalRows，另须用 read_source 读完并引用每页原文，同时保留对比每页的引用。'+help,
      {keys,left:filter,right:filter,names},['keys','left','right']),
    tool('summarize_table','计算行数、合计和极值。用 metrics 选择委托要求的指标，避免多报。按需筛选或分组，独立的单位列填 unit。对照两组记录的重复与差异用 compare_sets，不能拼接多个小计。按组报告多项用 reportLines，单项用 statements。逐行原样选取，引用对应结果行或 rows 原值。'+unitNotice+help,
      {where:filter,group:{...keys,description:'仅按组统计时填写。全表统计省略。'},
        metrics:{type:'array',minItems:1,maxItems:4,uniqueItems:true,items:{type:'string',enum:['count','sum','min','max']},
          description:'只选要求的指标。行数 count、合计 sum、最小值 min、最大值 max。除行数外都须指定 value。'},
        value:{...column,description:'计算十进制合计或极值的数值列。'},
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
const scopePrefix=/^(?:请|本次|这次)?(?:只|仅)(?:需|要)?(?:统计|计算|汇总|合计|核算|保留|选择|筛选|看|取)\s*/
function selectionClauses(goal:string){
  const clauses=goal.replace(/[ \t]*[=＝][ \t]*/g,'=').split(/[，,。；;！？\n]/).map(s=>s.trim())
  const selected=clauses.filter(s=>scopePrefix.test(s)&&/^[\p{L}\p{N}_.-]+=/u.test(s.replace(scopePrefix,'')))
  return {selected,other:clauses.filter(s=>!selected.includes(s))}
}
export function hasSelection(goal:string){
  return selectionClauses(goal).selected.length>0
}
// A full-table total and a subtotal have different proof requirements.
// Only accept an explicit, positive conjunction written by the owner.
// No inferring values from the data, prefixes, free prose or the model.
export function requestedSelection(goal:string,where:unknown){
  if(!Array.isArray(where)||!where.length||where.length>10||
    /全表|全量|所有行|全部记录|排除|除外|以外|或者|或是|除去|忽略|不要只|不能只/.test(goal))return false
  const terms=new Set<string>()
  for(const item of where){
    if(!object(item)||item.not||typeof item.column!=='string'||typeof item.value!=='string'||
      ![item.column,item.value].every(s=>/^[\p{L}\p{N}_.-]+$/u.test(s)))return false
    terms.add(item.column+'='+item.value)
  }
  if(terms.size!==where.length)return false
  const {selected,other}=selectionClauses(goal)
  if(selected.length!==1)return false
  // A predicate after a comma or in another sentence must not disappear.
  // Only a quoted output template may contain another assignment.
  for(const part of other){
    if(scopePrefix.test(part)||/^(?:且|或|并且|同时|还需|另需)|(?:满足|筛选|限定|过滤|仅限|排除)/.test(part))return false
    if(part.includes('=')&&!/^(?:请)?(?:只|仅)?(?:给|写|输出|返回|展示|列出|交付|格式)[^=]*[「“"『][\p{L}\p{N}_.-]+=(?:数值|值|结果|原值|数字)[」”"』]$/u.test(part))return false
  }
  let rest=selected[0].replace(scopePrefix,'')
  if(rest.split('=').length!==terms.size+1)return false
  while(terms.size){
    const term=[...terms].find(s=>rest.startsWith(s))
    if(!term)return false
    terms.delete(term)
    rest=rest.slice(term.length).trimStart()
    if(terms.size){
      const join=rest.match(/^(?:并且|且|和|与|、|&&)\s*/)?.[0]
      if(!join)return false
      rest=rest.slice(join.length)
    }
  }
  return !rest||/^的[^或且并不]*$/.test(rest)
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
  if(row.count!==undefined)parts.push('行数='+String(row.count))
  if(typeof action.value==='string'){
    const suffix=row.unit===undefined?'':' '+cell(row.unit)
    const label=cell(action.value)
    for(const [k,name] of [['sum','合计'],['min','最小值'],['max','最大值']])
      if(row[k]!==undefined)parts.push(label+name+'='+String(row[k])+suffix)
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

export function operateTable(text:string,action:AgencyAction,goal?:string):Bag{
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
      const requested=Object.entries(labels).map(([field,label])=>{
        if(!Object.hasOwn(allLabels,field)||typeof label!=='string'||!label||label.trim()!==label||
          label.length>40||/[=\r\n]/.test(label)||Object.values(allLabels).includes(label))
          throw Error('仅对原委托明确指定的自定义标题进行字段映射。')
        return {heading:label,metric:allLabels[field],...(Object.hasOwn(values,field)?{value:values[field]}:{field})}
      })
      // Keep the same mapping contract at issue and delivery. A rejected
      // label never changes which records were compared or their direction.
      const named=requested.filter(item=>goal===undefined||goal.includes(item.heading))
      const result=page({...meta,matched,overlap,left,right,common,leftOnly,rightOnly,statements,named,
        coverage:a.empty.length+b.empty.length?'unresolved':'all_keys',keys:action.keys},details,offset,action)
      // Derive aliases from precisely the visible rows, never the model's
      // proposed values. Preserve the canonical lines alongside them.
      const namedLines=named.flatMap(item=>{
        if('value' in item)return [item.heading+'='+item.value]
        if(!Array.isArray(result.reportLines))return []
        return result.reportLines.filter(line=>line.startsWith(item.metric+'=')).map(line=>item.heading+line.slice(item.metric.length))
      })
      const fits=namedLines.length&&namedLines.every(s=>s.length<=500)&&encode(namedLines).length<=3200
      return {...result,...(fits&&{namedLines}),...(named.length<requested.length&&{
        notice:'未在委托连续原文中找到的自定义标题未启用，不能自行拼接。使用工具签发的默认标题，不必重算。'}),
        format:'计数用 statements，逐个键的差异或重复明细用 reportLines。若本人规定其他字段名，只能用 named 已登记的映射，优先整行引用 namedLines；漏填时先用相同参数补齐 names 再交付。保留方向和标题。左右侧分别对应本次查询的 left、right。'}
    }
    const rows=select(sheet,action.where===undefined?[]:action.where)
    if(action.op==='inspect_table')return page({...meta,columns:sheet.keys,matched:rows.length},rows,offset)
    if(action.op!=='summarize_table')throw Error('未知表格操作。')
    const grouped=groupBy(sheet,rows,action.group===undefined?[]:action.group,false)
    const unit=action.unit===undefined?-1:indexOf(sheet,action.unit)
    const value=action.value===undefined?-1:indexOf(sheet,action.value)
    const available=value<0?['count']:['count','sum','min','max']
    const metrics=action.metrics===undefined?available:action.metrics
    if(!Array.isArray(metrics)||!metrics.length||new Set(metrics).size!==metrics.length||
      !metrics.every(m=>typeof m==='string'&&available.includes(m)))throw Error('所选指标不适用。除行数外，还需指定一个数值列。')
    if(unit>=0&&unit===value)throw Error('数值列不能同时作为单位列。无独立单位列时请省略 unit。')
    const dimensions=value<0?[]:unitColumns(sheet).map(k=>indexOf(sheet,k)).filter(i=>i!==value&&i!==unit)
    const details=[...grouped.groups].map(([key,items])=>{
      for(const dim of dimensions){
        if(items.some(row=>!row.values[dim])||new Set(items.map(r=>r.values[dim])).size!==1)
          throw Error('组内存在不同或缺失的量纲候选列「'+sheet.keys[dim]+'」。请核实表头含义，按该列分组或澄清口径。')
      }
      if(unit>=0&&(items.some(r=>!r.values[unit])||new Set(items.map(r=>r.values[unit])).size!==1))
        throw Error('组内单位有缺失或冲突，请先按单位分组。')
      const values:Bag={count:items.length,...(value>=0?moneyStats(items,value):{})}
      return {key:JSON.parse(key),...(unit>=0?{unit:items[0].values[unit]}:{}),
        ...Object.fromEntries(metrics.map(m=>[m,values[m]]))}
    })
    const result=page({...meta,matched:rows.length},details,offset,action)
    const scope=rows.length!==sheet.body.length?
      requestedSelection(goal??'',action.where)?'本人明确限定了这些等值条件。完整交付还需同时引用原件每一页和本次结果。':
        '这里只覆盖筛选子集，不能据此宣称完成全表核算。范围不明确时请说明缺口。':''
    return {...result,format:scope+'交付时正文只能复制本次计算签发的结果行，每行按原样保留组名、符号和单位。每组只需某一项指标时，从 statements 中为各组挑出该指标的整行，用换行连接，不得改写或补充其他指标。需要全部指标时可选 reportLines。'}
  }catch(e){return {error:e instanceof Error?e.message:'无法核对这份表。'}}
}
