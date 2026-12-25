import {crmHeaders,noticeHeaders} from '../../shared/research-crm.ts'
import {looksInjected} from './research-review.ts'

const aliases:Record<string,string[]>={
  询盘编号:['商机编号','询盘ID','商机ID','inquiry_id','lead_id'],
  项目编号:['项目号','招标编号','项目ID','project_id'],
  客户编号:['客户ID','企业编号','单位编号','customer_id','account_id'],
  客户全称:['客户名称','企业全称','客户','customer_name'],
  主体全称:['采购人','采购单位','招标人','招标单位','项目主体','主体','企业全称','客户全称','buyer'],
  地区:['区域','城市','所在地','region'],
  确认日期:['日期','确认日','确认时间','confirmed_at','date'],
  发布日期:['日期','公告日期','发布时间','published_at','date'],
  状态:['商机状态','询盘状态','公告类型','status'],
  主题:['行业','方向','产品类别','业务方向','category','topic'],
  渠道:['来源渠道','获客渠道','channel'],
  来源:['发布方','原件编号','source']
}
export const key=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,'')
// oxlint-disable-next-line no-control-regex -- Reject or strip control bytes at the input boundary.
const valid=(s:string)=>s.length<=90&&!/[\n\r<>\u0000-\u001f]/.test(s)&&!looksInjected(s)
const id=/^[\p{L}\d][\p{L}\d./_-]{1,44}$/u
export const day=86_400_000
export const iso=(date:number)=>new Date(date).toISOString().slice(0,10)
export function dayOf(s:string){
  const m=s.match(/^(20\d\d)[年.\-/](\d\d?)[月.\-/](\d\d?)日?$/)
  if(!m)return
  const date=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0')
  const t=Date.parse(date)
  if(Number.isFinite(t)&&iso(t)===date)return t
}

// A physical line is the unit of proof. Multiline quoted cells are rejected
// rather than silently shifting row numbers. TSV from an HTML table also works.
function cells(line:string,sep:string){
  const result:string[]=[]
  let quoted=false,closed=false,cell=''
  for(let i=0;i<line.length;i++){
    const c=line[i]
    if(quoted&&c==='"'&&line[i+1]==='"'){cell+='"';i++;continue}
    if(quoted&&c==='"'){quoted=false;closed=true;continue}
    if(!quoted&&c===sep){result.push(cell.trim());cell='';closed=false;continue}
    if(!quoted&&c==='"'&&!closed&&!cell.trim()){quoted=true;cell='';continue}
    if(!quoted&&(c==='"'||closed&&c.trim()))throw Error('表格引号格式错误，请检查每条记录。')
    cell+=c
  }
  if(quoted)throw Error('请将每条记录放在一行，检查引号是否闭合。')
  return [...result,cell.trim()]
}

export function table(raw:string){
  const text=raw.replace(/^\uFEFF/,'')
  if(text.trimStart().startsWith('[')){
    let data:unknown
    try{data=JSON.parse(text)}catch{throw Error('请检查 JSON 数组格式。')}
    if(!Array.isArray(data)||!data.length||data.some(s=>!s||typeof s!=='object'||Array.isArray(s)))
      throw Error('需要由记录组成的 JSON 数组。')
    const keys=Object.keys(data[0])
    if(data.some(row=>Object.keys(row).length!==keys.length||keys.some(k=>!Object.hasOwn(row,k))))throw Error('每条 JSON 记录必须保留相同字段。')
    return {keys,body:data.map((row,index)=>({ref:'第 '+(index+1)+' 条',values:keys.map(k=>{
      if(row[k]==null)return ''
      if(typeof row[k]!=='string'&&!Number.isSafeInteger(row[k]))throw Error('字段只接受文本或整数。')
      return String(row[k]).trim()
    })}))}
  }
  const [first,...lines]=text.split(/\r?\n/).map((line,i)=>({line,i})).filter(s=>s.line.trim())
  if(!first||!lines.length)throw Error('请提供带表头的明细，每行一条记录。')
  const sep=first.line.includes('\t')?'\t':','
  return {keys:cells(first.line,sep),body:lines.map(({line,i})=>({ref:'第 '+(i+1)+' 行',values:cells(line,sep)}))}
}

function decode(raw:string,notice=false,online=false){
  const {keys,body}=table(raw)
  if(body.length>600||keys.length>32)throw Error('请将本次导出控制在 600 条以内，最多 32 列。')
  if(new Set(keys.map(key)).size!==keys.length||keys.some(k=>!valid(k)||!k))throw Error('表头为空或重复，无法核实来源字段。')
  const headers=(notice?noticeHeaders:crmHeaders).split(',').filter(k=>!online||k!=='来源')
  const columns=headers.map(field=>{
    const names=[field,...aliases[field]].map(key)
    const indexes=keys.flatMap((k,i)=>names.includes(key(k))?[i]:[])
    if(!indexes.length&&field==='渠道')return -1
    if(indexes.length!==1)throw Error('请提供唯一的「'+field+'」列。')
    return indexes[0]
  })
  const fields=headers.map((field,i)=>field+' ← '+(keys[columns[i]]??'未提供'))
  const records=body.map(({ref,values})=>{
    if(values.length!==keys.length)throw Error(ref+'与表头列数不符。')
    if(columns.some(i=>i>=0&&!valid(values[i])))throw Error(ref+'含过长字段或可疑指令。')
    const field=Object.fromEntries(headers.map((k,i)=>[k,values[columns[i]]??'']))
    return {ref,field}
  })
  return {records,fields}
}

export type Enquiry={
  row:string;lead:string;project:string;customer:string;party:string;region:string;topic:string
  status:string;channel:string;date:number
}
export function enquiries(raw:string){
  const {records,fields}=decode(raw)
  const rows:Enquiry[]=records.map(({ref,field:f})=>{
    const date=dayOf(f.确认日期)
    if(!id.test(f.询盘编号)||!id.test(f.项目编号)||!id.test(f.客户编号)||!f.客户全称||!f.地区||!f.主题||!f.状态||date==null)
      throw Error(ref+'缺少有效的编号、主体、地区、主题、状态或确认日期。日期请使用 YYYY-MM-DD。')
    return {row:ref,lead:f.询盘编号,project:f.项目编号,customer:f.客户编号,party:f.客户全称,region:f.地区,
      status:f.状态,topic:f.主题,channel:f.渠道,date}
  })
  return {rows,fields}
}
export type News={
  project:string;party:string;region:string;topic:string;status:string;source:string;date?:number
}
export const cancelled=/已?撤销|失效|作废|暂停|终止|取消|更正|撤回|废标|流标|撤单|已截止|已过期|已结束|已关闭/
export const tentative=/征求|草案|拟于|计划|意向|可能|传闻|是否|尚未|未确认|预计|不确定|取消前|(?:未|无需|不予|并非)(?:取消|撤销|更正|作废|终止)|[?？]/
export function publications(raw:string,source?:string):News[]{
  const {records}=decode(raw,true,!!source)
  return records.map(({ref,field:f})=>{
    if(!id.test(f.项目编号)||!source&&!f.来源)throw Error(ref+'缺少有效项目编号或原件来源。')
    return {project:f.项目编号,party:f.主体全称,region:f.地区,topic:f.主题,status:f.状态,date:dayOf(f.发布日期),
      source:source?source+' '+ref:'[2] '+ref+' · '+f.来源}
  })
}

// A page is untrusted. Never join a number in one paragraph with a company
// in another. Only explicit labelled fields in the same sentence can match.
export function online(text:string,source:string):News[]{
  try{return publications(text,source)}catch{/* A prose page is not a table. */}
  const result:News[]=[]
  const field=(line:string,label:string)=>line.match(new RegExp('(?:^|[，,；;\\s])(?:'+label+')[：:=]\\s*([^，,；;。\\n]{1,75})'))?.[1]?.trim()??''
  for(const [n,line] of text.split(/[。\n]+/).entries()){
    if(looksInjected(line)||line.length>450)continue
    const ids=[...line.matchAll(/(?:项目编号|项目号|招标编号)[：:= ]+([\p{L}\d./_-]{2,44})/gu)]
    if(ids.length!==1||!id.test(ids[0][1]))continue
    const status=tentative.test(line)?'待确认':cancelled.test(line)?'撤销或更正':field(line,'状态|公告类型')
    result.push({project:ids[0][1],party:field(line,'采购人|招标人|主体全称|采购单位|招标单位|项目主体'),
      region:field(line,'地区|区域|所在地'),topic:field(line,'主题|产品类别|行业'),
      date:dayOf(field(line,'公告日期|发布日期|日期')),status,source:source+' 第 '+(n+1)+' 段'})
  }
  return result
}
