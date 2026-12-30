import {crmHeaders,crmRegionKey,noticeHeaders} from '../../shared/research-crm.ts'
import {looksInjected} from './research-review.ts'
import {table} from '../tabular.ts'
export {table} from '../tabular.ts'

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
export const key=crmRegionKey
// oxlint-disable-next-line no-control-regex -- Reject or strip control bytes at the input boundary.
const valid=(s:string)=>s.length<=90&&!/[\n\r<>\u0000-\u001f]|\p{Cf}/u.test(s)&&!looksInjected(s)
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
    if(!id.test(f.询盘编号)||!id.test(f.项目编号)||!id.test(f.客户编号)||!f.客户全称||!f.主题||!f.状态||date==null)
      throw Error(ref+'缺少有效的编号、主体、主题、状态或确认日期。日期请使用 YYYY-MM-DD。')
    return {row:ref,lead:f.询盘编号,project:f.项目编号,customer:f.客户编号,party:f.客户全称,region:f.地区,
      status:f.状态,topic:f.主题,channel:f.渠道,date}
  })
  return {rows,fields}
}
export type News={
  project:string;party:string;region:string;topic:string;status:string;source:string;date?:number
}
export const published=/^(招标|公开招标|采购|采购公告|扩建|扩建公告|招标公告|公开招标公告|已发布|扩产|扩产公告)$/
const event=/撤销|撤回|撤单|失效|作废|暂停|终止|取消|更正|废标|流标|截止|过期|结束|关闭/
const subject='(?:(?:本次|原|本|该)?(?:项目|公告|公示|招标|采购|招标公告|采购公告))?'
const denied=new RegExp('^'+subject+'(?:(?:尚|并|暂|仍|还|从)?未(?:曾)?|(?:并)?没有)(?:被)?(?:'+event.source+')$')
const effective=new RegExp('^'+subject+'(?:现已|已|现)?(?:正式|被)?(?:'+event.source+')(?:公告|通知|公示|通告|决定)?$')
const tentative=/征求|草案|拟于|计划|意向|可能|传闻|是否|尚未|预计|不确定|(?:未|待|需)(?:重新|另行|再次|二次)?(?:确认|核)|待定|申请中|[?？]/
// A bare qualification such as “待核” applies to the adjacent status.
// A separate clause about a later action does not retract an established fact.
const subsequent=/后续|下一(?:步|轮|期)|恢复|重启|重发|重招|(?:重新|另行|再次|二次)(?:发布|招标|采购|开标|公示|公告|启动)/
const qualifies=(part?:string)=>!!part&&tentative.test(part)&&!subsequent.test(part)

// A negation qualifies one action only. It cannot supply a missing status,
// or hide a second, affirmative cancellation in the same record.
export function readStatus(text:string){
  const parts=text.normalize('NFKC').trim().replace(/[.!]+$/,'').split(/[,;。!、/|()[\]【】]+|并且|并(?=未|没有)|而且|以及|且|但(?:是)?|却/)
    .map(part=>part.trim().split(/\s+/).filter(word=>!denied.test(word)).join(' '))
    .filter(part=>part&&!denied.test(part.replace(/\s+/g,'')))
  const withdrawn=parts.find((part,i)=>effective.test(part)&&!qualifies(parts[i-1])&&!qualifies(parts[i+1]))
  return {label:parts.length===1?parts[0]:'',withdrawn,parts,
    uncertain:!withdrawn&&parts.some(part=>tentative.test(part)||event.test(part))}
}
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
  // Repeated labels and aliases must agree, irrespective of their order.
  function field(line:string,label:string){
    const tag=new RegExp('(?:^|[，,；;\\s])(?:'+label+')\\s*[：:=]([^，,；;。\\n]*)','g')
    const values=[...line.matchAll(tag)].map(m=>m[1].trim())
    return values.length&&values.every(v=>valid(v)&&key(v)===key(values[0]))?values[0]:''
  }
  for(const [n,line] of text.split(/[。\n]+/).entries()){
    if(looksInjected(line)||line.length>450)continue
    const ids=[...line.matchAll(/(?:项目编号|项目号|招标编号)[：:= ]+([^，,；;\s]*)/gu)]
    if(ids.length!==1||!id.test(ids[0][1]))continue
    const tags=/(?:^|[，,；;\s])(?:状态|公告类型)\s*[：:=]/g
    const context=readStatus(line.replace(tags,'，'))
    const labels=new Set(line.split(tags).slice(1).flatMap(value=>{
      const raw=value.split(/[，,；;]/,1)[0].trim()
      const {label,parts}=readStatus(raw)
      return raw&&!parts.length?[]:[label]
    }))
    // A publication phase and its type can coexist. Conflicting types or an
    // unrecognised second tag must not be hidden by a positive first tag.
    if(labels.size===2&&[...labels].every(label=>published.test(label)))labels.delete('已发布')
    const status=context.withdrawn??(context.uncertain||labels.size>1?'待确认':[...labels][0]??'')
    result.push({project:ids[0][1],party:field(line,'采购人|招标人|主体全称|采购单位|招标单位|项目主体'),
      region:field(line,'地区|区域|所在地'),topic:field(line,'主题|产品类别|行业'),
      date:dayOf(field(line,'公告日期|发布日期|日期')),status,source:source+' 第 '+(n+1)+' 段'})
  }
  return result
}
