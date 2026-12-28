import {isDeepStrictEqual} from 'node:util'
import type {Decision,Evidence} from '../shared/sales.ts'

// Trusted business configuration. Connectors can supply different project and
// material keys without giving the model a way to extend the mandate.
export type SalesCatalog=Readonly<Record<string,{
  label:string; materials:Readonly<Record<string,string>>
}>>
const equipment={conveyor:'输送机',crane:'起重机'}
export const salesCatalog:SalesCatalog={
  L1:{label:'一号线',materials:equipment},
  L2:{label:'二号线',materials:equipment},
  L4:{label:'四号线',materials:equipment},
}

export type Mandate={
  scope:string; at:number; previous?:readonly Evidence[]; catalog?:SalesCatalog
}
export type InquiryKey={subject:string;customerId:string;project:string}
export type Opportunity={line:string;product:string}
type Next=
  |{read:'customer'}
  |{read:'inquiry';key:InquiryKey}
  |{decision:Decision;opportunity?:Opportunity}

const present=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()
const key=(s:unknown):s is string=>present(s)&&s===s.trim()
const positive=(n:number)=>Number.isSafeInteger(n)&&n>0

// An assessment may mark a source as conflicting. It may never promote an
// unconfirmed record or alter any other source field.
export function grounded(record:Evidence,source:Evidence){
  return present(record.quote)&&typeof record.confirmed==='boolean'&&
    (!record.confirmed||source.confirmed===true)&&isDeepStrictEqual(record,{...source,confirmed:record.confirmed})
}

// Match a whole line designation. A suffix of a longer line (e.g. 四号线
// inside 十四号线) is a different project even if both use the same part.
function includesLabel(text:string,label:string,wholeProduct=false){
  const normalized=text.normalize('NFKC').replace(/\s+/gu,'')
  const needle=label.normalize('NFKC').replace(/\s+/gu,'')
  const prefix=/^[〇零一二三四五六七八九十百千万两\d]/u.test(needle)?/[〇零一二三四五六七八九十百千万两\d]/u:/[a-z0-9]/i
  for(let i=normalized.indexOf(needle);i>=0;i=normalized.indexOf(needle,i+1)){
    if(i&&prefix.test(normalized[i-1]))continue
    if(wholeProduct&&/^(?:的)?(?:配件|备件|附件|零部件|耗材)/.test(normalized.slice(i+needle.length)))continue
    return true
  }
  return false
}

// Keep question marks on the clause they qualify. A question about a later
// purchase must not change what the text says about an earlier inquiry.
const clauses=(text:string)=>text.normalize('NFKC').split(/[,、。!;\n]+|(?<=\?)/).map(s=>s.replace(/\s+/gu,'')).filter(Boolean)
const question=/\?|是否|与否|有无|能否|有没有|会不会|[吗么]$/
const unresolved=/(?:未|待)(?:核实|核验|确认|证实|确定|查明)|待定|存疑|不确定|不详|未知|如果|假设|一旦|倘若|^若/
const denied=/不存在|不属实|为假|为空|无效|无关|未发生|否认|没有$|无(?:此事|计划|记录|意向)?$|(?:^|[:=])否$/
const withdrawn=/取消|撤销|撤回|作废|终止|失效|误录|否决|暂缓/
const negatedWithdrawal=new RegExp('(?:未|没有|不曾)(?:被|予以|曾)?(?:'+withdrawn.source+')','g')
const uncertain=(claim:string)=>question.test(claim)||unresolved.test(claim)||denied.test(claim)

// Structured identifiers are authoritative for lookup. Explicit contrary
// statements in the excerpt are a reason to stop, never a new lookup target.
function contradicts(record:Evidence,stage:'notice'|'customer'|'inquiry',customerId?:string){
  const text=record.quote.normalize('NFKC')
  const other=(pattern:RegExp,expected?:string)=>[...text.matchAll(pattern)].some(m=>m[1]!==expected)
  if(other(/(?:主体|企业)\s*(?:编号|编码|代码|ID)\s*[:=]?\s*([a-z0-9][a-z0-9_-]*)/gi,record.subject))return true
  if(stage!=='customer'&&other(/项目\s*(?:编号|编码|代码|ID)?\s*[:=]?\s*([a-z0-9][a-z0-9_-]*)/gi,record.project))return true
  // A parenthesized code can identify the project or material as well as the
  // company. Resolve only identifiers supplied for this stage, never guess one.
  const ids=[record.subject]
  if(stage==='customer')ids.push(record.id)
  else ids.push(record.project)
  if(stage==='inquiry')ids.push(customerId,record.material)
  if([...text.matchAll(/\(\s*([a-z]+[-_][a-z0-9_-]*\d[a-z0-9_-]*)\s*\)/gi)].some(m=>!ids.includes(m[1])))return true
  if(stage==='customer'){
    // readOwn vouches for ownership. The excerpt may omit the owner's name,
    // but an explicit reassignment or disputed owner stops the next read.
    const claim=text.replace(/\s+/gu,'').replace(/(?:未|没有|并无)(?:曾|被)?(?:转交|移交|转移|转给)/g,'')
    return other(/客户(?:编号|编码|ID)\s*[:=]?\s*([a-z0-9][a-z0-9_-]*)/gi,record.id)||
      clauses(claim).some(part=>/归属|经办|负责|本人|名下/.test(part)&&uncertain(part))||
      /(?:不再?|非|未)(?:属于?|归属?于?|由|是)?(?:本人|我)|(?:本人|我)已?不再?(?:负责|跟进|经办)/.test(claim)||
      /(?:转交|移交|转给|转由|改由|划归)(?!给?(?:本人|我))|(?:由|归|属于)(?:其他|别的|他人|同事|别人)/.test(claim)||
      /(?:归属|经办人|负责人)(?:尚未|未|不明|待|有争议|另有其人)/.test(claim)
  }
  return stage==='inquiry'&&(
    other(/客户(?:编号|编码|ID)?\s*[:=]?\s*([a-z0-9][a-z0-9_-]*)/gi,customerId)||
    other(/物料(?:编号|编码|代码|ID)\s*[:=]?\s*([a-z0-9][a-z0-9_-]*)/gi,record.material))
}

// A claim must bind the event to one catalog target in the same clause.
// A subsequent status may refer back to that claim without repeating its name.
function supportsEvent(quote:string,catalog:SalesCatalog,project:string,product?:string){
  const {label:line,materials}=catalog[project]
  const alternatives=Object.values(catalog).map(entry=>entry.label).filter(label=>present(label)&&!line.includes(label))
  const otherProducts=product?Object.values(materials).filter(name=>present(name)&&!product.includes(name)):[]
  const event=product?/询价|询盘|问价/:/扩建|扩产|扩容/
  const reference=product?/[本此该]单|这笔|该记录/:/[本此该](?:次|项)?(?:项目|计划|公告)/
  let supported=false,current=false
  for(const clause of clauses(quote)){
    const claim=clause.replace(negatedWithdrawal,'')
    const linked=includesLabel(claim,line)
    const item=linked&&(!product||includesLabel(claim,line+product,true)||includesLabel(claim,line+'的'+product,true))
    const match=event.exec(claim)
    const other=/旧项目|另一项目|其他项目/.test(claim)||alternatives.some(name=>includesLabel(claim,name))||
      (claim.match(/[〇零一二三四五六七八九十百千万两\d]+号线/gu)??[]).some(name=>!line.includes(name))||
      otherProducts.some(name=>includesLabel(claim,name,true))
    if(other){
      // A single predicate beside multiple targets is too ambiguous to use.
      if(item&&match)return false
      current=false
      continue
    }
    // Only an event, its subject, or a status referring back to it can
    // qualify the evidence. A question about specifications is independent.
    const direct=!!match||item||reference.test(claim)
    if(!direct){
      if(!current||/订单|下单|采购|清单|预算|交付|交期|报价/.test(claim))continue
      if(!withdrawn.test(claim)&&!denied.test(claim)&&!/(?:属实|有效|此事|事实|核查|状态|结论)|^(?:待定|未确认)$/.test(claim))continue
    }
    if(withdrawn.test(claim)||uncertain(claim))return false
    if(!match)continue
    const before=claim.slice(0,match.index),after=claim.slice(match.index+match[0].length)
    if(/未(?!来)|没有|并无|暂无|无此|无任何|无$|^无|不(?:曾|再|会|计划|打算|拟|考虑|涉及|包括|$)/.test(before))return false
    // Planned expansion is relevant. An inquiry must already have occurred.
    if(product&&(/计划|打算|拟|将|准备|预计/.test(before)||/^(?:计划|意向|安排)/.test(after)))return false
    if(item){current=true;supported=true}
  }
  return supported
}

// Positions represent actual completed reads. An explicit undefined response
// is distinct from a tool that has not been called yet.
export function assessSales(input:Mandate,reads:readonly (Evidence|undefined)[]):Next{
  const evidence:Evidence[]=[]
  const wait=(reason:string,missing:string):Next=>({decision:{status:'waiting',reason,missing,evidence}})
  const silent=(reason:string):Next=>({decision:{status:'silent',reason,evidence}})
  function observe(record:Evidence,kind:string):Next|undefined{
    if(!key(record.id)||!positive(record.version)||!positive(record.line)||!present(record.quote)||
      !present(record.source)||!Number.isSafeInteger(record.at)||!Number.isSafeInteger(input.at)||record.at>input.at)
      return wait(kind+'缺少可用原文、版本或本轮有效时间。',kind+'原件')
    if(evidence.some(e=>e.id===record.id))return wait('不同来源使用了同一个编号，请核对原件。',kind+'独立编号')
    const old=input.previous?.find(e=>e.id===record.id)
    if(old&&(old.version>record.version||old.version===record.version&&!grounded(old,record)))
      return wait(kind+'版本回退或同一版本内容发生变化。',kind+'当前版本')
    evidence.push({...record})
    if(record.confirmed!==true||!key(record.subject)){
      evidence.at(-1)!.confirmed=false
      return !key(record.subject)?wait('企业主体编号不全，暂不继续关联。','企业主体编号'):
        wait(kind+'尚未核实，暂不继续关联。',kind+'确认记录')
    }
  }
  const [news,customer,inquiry]=reads
  if(!news)return wait('公开来源还没有可核验的扩建计划。','最新扩建公告')
  const noticeProblem=observe(news,'公告')
  if(noticeProblem)return noticeProblem
  const project=news.project
  if(!key(project))return wait('扩建公告缺少可核实的项目编号。','项目编号')
  if(input.scope!=='all'&&project!==input.scope)return silent('公告项目超出当前委托范围，已停止关联。')
  const catalog=input.catalog??salesCatalog
  const entry=Object.hasOwn(catalog,project)?catalog[project]:undefined
  if(!entry||!present(entry.label))return wait('公告项目尚未在已授权目录中核实。','项目目录')
  const line=entry.label
  if(contradicts(news,'notice')||!supportsEvent(news.quote,catalog,project)){
    evidence[0].confirmed=false
    return wait('公告原文无法证实当前项目的扩建计划仍然有效，暂停跟进。','有效项目公告')
  }
  if(reads.length===1)return {read:'customer'}
  if(!customer)return wait('客户名册仍在同步，保留公告，名册齐备后再匹配。','客户名册')
  const customerProblem=observe(customer,'客户档案')
  if(customerProblem)return customerProblem
  if(contradicts(customer,'customer')){
    evidence[1].confirmed=false
    return wait('名册原文与客户、主体编号或本人归属不一致，暂不读取询价。','客户归属依据')
  }
  if(news.subject!==customer.subject){
    evidence[1].confirmed=false
    return silent('同名客户的企业主体不同，已停止关联，未读取询价。')
  }
  if(reads.length===2)return {read:'inquiry',key:{subject:customer.subject!,customerId:customer.id,project}}
  if(!inquiry)return wait('已核实扩建公告与客户归属，还缺'+line+'的历史询价。',line+'历史询价')
  const inquiryProblem=observe(inquiry,'询价')
  if(inquiryProblem)return inquiryProblem
  const product=key(inquiry.material)&&Object.hasOwn(entry.materials,inquiry.material)?entry.materials[inquiry.material]:undefined
  if(inquiry.subject!==customer.subject||inquiry.project!==project||!present(product)||product!==inquiry.product||
    contradicts(inquiry,'inquiry',customer.id)||!supportsEvent(inquiry.quote,catalog,project,product)){
    evidence[2].confirmed=false
    return wait('询价与'+line+'项目、主体或物料目录不符，暂缓备稿。',line+'的匹配询价')
  }
  const suggestion='建议向客户确认'+line+product+'的规格是否有调整。历史询价只能证明曾经询过价，尚无新订单依据。'
  return {decision:{status:'review',reason:'企业主体、产线和物料均已核实。',evidence,suggestion,verification:'rules'},
    opportunity:{line,product}}
}

export function privateDraft({line,product}:Opportunity,signer?:string){
  return '您好！\n\n想再确认一下，上次询价的'+line+product+'规格是否有调整？如果有新的参数或交付要求，欢迎随时告诉我，方便我们提前核对。\n\n祝好'+
    (signer?'，\n'+signer:'！')
}
