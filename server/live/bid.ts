import {z} from 'zod'
import type {LiveJob,LiveRun} from '../../shared/live.ts'
import {bidColumns,bidPhase,receiptFields,type BidGrant,type BidRecord,type BidRevision,type BidReport} from '../../shared/bid.ts'
import {runRules} from '../../shared/monitor.mjs'
import {localInput} from './feed.ts'
import {sensitive} from '../chat/content.ts'
import {decideFollowUp} from './decisions.ts'
import {hash,looksInjected} from './research-review.ts'
import {dayOf,iso,table} from './research-crm-table.ts'

const safe=(n:number,min=1)=>z.string().trim().min(min).max(n).refine(s=>!sensitive(s)&&!looksInjected(s)&&!/[\0<>]/.test(s))
export const bidSchema=z.strictObject({confirmed:z.literal(true),project:safe(72,2),lot:safe(45),party:safe(125,4),receipt:safe(1300,20),archive:safe(90,2)})
const clean=(v:string)=>v.normalize('NFKC').trim().replace(/\s+/gu,' ')
const code=(v:string)=>clean(v).toUpperCase()
const identifier=/^[\p{L}\p{N}][\p{L}\p{N}._/()（）-]{0,71}$/u
const legal=/(?:公司|集团|中心|银行|大学|学院|医院|研究所|研究院|事务所|学校|商行|工作室|厂|合作社|企业|协会|商社|有限公司|有限合伙\)|Ltd\.?|Inc\.?|LLC|Corp\.?)$/i
const identifierOK=(v:string)=>identifier.test(clean(v))&&!/^(?:未知|待定|不详|没有|未确认|暂无)$/u.test(clean(v))

// The bidding receipt establishes the exact object of the watch. It is never
// a delivery receipt for a later confirmation letter. Preserve leading zeros.
export function bidScope(b:BidGrant){
  if(!bidSchema.safeParse(b).success||!identifierOK(b.project)||!identifierOK(b.lot)||!legal.test(clean(b.party)))
    throw Error('请确认资料权限，填写完整项目编号、标段、投标主体法定全称和来源。')
  const values=new Map<string,string>()
  for(const line of b.receipt.trim().split(/[;；\r\n]+/)){
    if(!line.trim())continue
    const parts=line.match(/^\s*([^：:]+)[:：]\s*(.+)\s*$/)
    const field=parts?.[1].trim()
    if(!field||!parts||!receiptFields.includes(field)||values.has(field))throw Error('投标回执应使用五个唯一字段，每行一项。')
    values.set(field,parts[2].trim())
  }
  if(!identifierOK(values.get('投标回执编号')??'')||!['投标文件已接收','投标已受理','已接收投标文件'].includes(values.get('投标状态')??''))
    throw Error('需要已接收投标文件的投标回执，不能用邮件、候选通知或确认函回执代替。')
  if(code(values.get('项目编号')??'')!==code(b.project)||code(values.get('标段')??'')!==code(b.lot)||
    clean(values.get('投标主体')??'')!==clean(b.party))throw Error('投标回执的项目编号、标段或法定全称与本次核查不符。')
  return hash([code(b.project),code(b.lot),clean(b.party)])
}

function revision(raw:string){
  const match=clean(raw).match(/^(?:[vV]|第)?(\d{1,7}(?:\.\d{1,7}){0,3})版?$/)
  if(!match)return
  const parts=match[1].split('.').map(Number)
  while(parts.length>1&&parts.at(-1)===0)parts.pop()
  return parts.join('.')
}
function order(a:string,b:string){
  const left=a.split('.').map(Number),right=b.split('.').map(Number)
  for(let i=0;i<4;i++)if((left[i]??0)!==(right[i]??0))return (left[i]??0)-(right[i]??0)
  return 0
}
type Row={no:string;version:string;date:string;publisher:string;row:string;text:string}
const withdraw=/撤销|撤回|废标|流标|作废|终止|取消中标|取消采购|失效/
const corrected=/更正|勘误|纠正|变更|修订|澄清|中止|暂停/
const uncertain=/未中标|非中标|并非|未确定|未确认|未生效|未公布|未发布|未获|未通过|待审|未审|待批|无法确定|不予|不是|不再|暂不|不属|不成立|不生效|不适用|不授予|不授标|未授标|未授予|未予|待生效|不具效力|无效|拒绝|预计|可能|计划|听说|传闻|尚未|草稿|意向|拟中标|拟定|建议|尚待|待定|若|如果|[?？]|仅供参考|未撤销|未撤回|未更正/
const tentative=/候选|公示期|推荐名单|评审排名|预中标/
// Table columns establish a candidate match, never a reason to ignore a
// contradictory identifier later in the quoted notice. Keep leading zeroes.
function contradictoryScope(body:string,b:BidGrant){
  const lot=(value:string)=>code(value).replace(/^第\s*/,'').replace(/\s*(?:标段|合同包|包件)$/,'')
  const expected=lot(b.lot)
  for(const m of body.matchAll(/(?:项目|采购|招标)(?:编号|号)(?:\s*(?:为|是|:|=)\s*|\s+)([^。;，,、 ]+)/g))
    if(code(m[1])!==code(b.project))return true
  for(const m of body.matchAll(/(?:标段|合同包|包件)(?:编号|号)?(?:\s*(?:为|是|:|=)\s*|\s+)(?:第\s*)?([^。;，,、 ]+)/g))
    if(lot(m[1])!==expected)return true
  for(const m of body.matchAll(/(?:^|第|适用于?|仅限于?|[。;，,、])\s*([a-z\d._/-]+|[零〇一二三四五六七八九十百]+)\s*(?:标段|合同包|包件)/gi))
    if(lot(m[1])!==expected)return true
  return false
}
function parseRecord(row:Row,type:string,b:BidGrant,today:string):BidRecord{
  const body=clean(row.text)
  const both=type+' '+body
  const mark=(kind:BidRecord['kind'],reason:string):BidRecord=>({...row,kind,reason})
  if(!row.publisher||!body||!dayOf(row.date)||row.date>today||looksInjected(both)||/转载|转发|摘要|自媒体|未知|不详/.test(row.publisher))
    return mark('review','发布方、发布日期或原文无法核实，请先查正式原件。')
  if(/(?:未|没有|无需|不|尚未)(?:撤销|撤回|更正|终止|变更)|是否|[?？]/.test(both))return mark('review','含否定或疑问表述，无法确认当前状态。')
  if(withdraw.test(both))return mark('withdrawn','发现撤销、终止或作废线索。暂停使用此前的结果和私稿。')
  if(corrected.test(both))return mark('correction','公告有更正或变更。需核对替代版本，旧稿暂停使用。')
  if(tentative.test(both))return mark('candidate','候选名单或公示期只能说明当前进度，不能确认为正式中标。')
  if(!/^(?:正式结果|正式中标结果|正式中标公告|正式结果公告|中标公告|中标结果公告|中标通知书|成交结果公告|成交公告)$/.test(type)||uncertain.test(both))
    return mark('review','未定位明确的正式结果，或正文存在条件和不确定表述。')
  const named=[...body.matchAll(/(?:^|[。;，,、 ])(?:中标人|中标单位|中标供应商|成交供应商|成交人|成交单位)\s*(?:为|是|:)\s*([^。;，,、]+)/g)]
  const firm=clean(b.party)
  if(named.length!==1||clean(named[0][1])!==firm||/[、]/.test(body))
    return mark('review','正文须唯一写明中标人或成交单位的法定全称，不能只凭表头认定。')
  if(contradictoryScope(body,b))return mark('review','原文中的项目编号或标段与表格相矛盾，请核实公告适用范围。')
  return mark('result','公告类型、项目、标段、主体全称与中标人原句相符。原件真伪及办理方式仍需本人核实。')
}

function archive(raw:string,b:BidGrant,prior:BidRevision[],today:string){
  const headers=bidColumns.split(',')
  const empty=[bidColumns,headers.join('\t'),'[]'].includes(raw.trim())
  const {keys,body}=empty?{keys:headers,body:[]}:table(raw)
  if(body.length>600||keys.length>24||new Set(keys).size!==keys.length||!headers.every(h=>keys.includes(h)))
    throw Error('请核对公告档案表头，每行一份公告。单次最多 600 行、24 列。')
  const index=new Map(prior.map(v=>[v.id,v]))
  const observed=new Map<string,BidRevision>()
  const selected=new Map<string,BidRecord>()
  const seen=new Set<string>()
  let duplicates=0,matched=0
  for(const {values,ref} of body){
    if(values.length!==keys.length)throw Error('公告档案 '+ref+' 与表头列数不一致。')
    const [no,token,project,lot,party,type,rawDate,publisher,text]=headers.map(h=>values[keys.indexOf(h)])
    if(code(project)!==code(b.project)||code(lot)!==code(b.lot)||clean(party)!==clean(b.party))continue
    matched++
    const version=revision(token)
    if(!identifierOK(no)||!version||text.length>1500||publisher.length>90||type.length>40)
      throw Error('公告档案 '+ref+' 编号、版本或篇幅无法核实。版本使用 1 或 1.2 等数字。')
    const d=dayOf(rawDate),date=d?iso(d):''
    const id=hash(code(no))
    const record=parseRecord({no,version,publisher,row:ref,text,date},clean(type),b,today)
    const digest=hash([id,version,date,clean(publisher),clean(type),clean(text)])
    if(seen.has(digest)){duplicates++;continue}
    seen.add(digest)
    const known=index.get(id)
    const latest=observed.get(id)
    if(latest&&order(version,latest.version)<0){
      if(date>latest.date){
        const active=selected.get(id)!
        active.kind='review'
        active.reason='同号同版内容冲突，或新版本日期倒退。请以新的明确版本重新核实。'
        latest.conflict=true
        latest.kind='review'
      }
      continue
    }
    const clash=[latest,known].some(v=>v&&(v.version===version&&(v.digest!==digest||v.conflict)||order(v.version,version)<0&&v.date>date))
    if(clash){
      record.kind='review'
      record.reason='同号同版内容冲突，或新版本日期倒退。请以新的明确版本重新核实。'
    }
    observed.set(id,{id,digest,version,date,kind:record.kind,...(clash?{conflict:true}:{})})
    selected.set(id,record)
  }
  let missing=false
  for(const [id,known] of index){
    const fresh=observed.get(id)
    if(fresh&&order(fresh.version,known.version)>=0)continue
    selected.delete(id)
    if(known.kind!=='candidate')missing=true
  }
  let newVersions=0
  for(const [id,entry] of observed){
    const prior=index.get(id)
    if(!prior||order(prior.version,entry.version)<0)newVersions++
    if(!prior||order(prior.version,entry.version)<=0)index.set(id,entry)
  }
  if(index.size>600)throw Error('本标段累计公告编号已超过 600 个，请人工核对完整档案。')
  const ordered=[...selected.values()].sort((a,b)=>b.date.localeCompare(a.date)||a.no.localeCompare(b.no))
  return {checked:body.length,matched,duplicates,newVersions,
    records:ordered,missing,index:[...index.values()].sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id)).slice(0,600)}
}

function resolve(records:BidRecord[],missing:boolean):{state:BidReport['state'];reason:string;winner?:BidRecord}{
  if(missing)return {state:'review',reason:'此前保留的版本未在本次档案出现，或只读到旧版。请核实完整档案，暂停沿用前次结果。'}
  const cancelled=records.find(r=>r.kind==='withdrawn')
  if(cancelled)return {state:'withdrawn',reason:cancelled.reason}
  const warning=records.find(r=>r.kind==='correction'||r.kind==='review')
  if(warning)return {state:'review',reason:warning.reason}
  const results=records.filter(r=>r.kind==='result')
  if(results.length>1)return {state:'review',reason:'出现多个不同编号的正式结果，需核查是否转载或变更。'}
  if(results.length){
    const winner=results[0]
    if(records.some(r=>r.kind==='candidate'&&r.date>winner.date))return {state:'review',reason:'正式结果之后又有候选公示，需核对是否重新评审。'}
    return {state:'result',reason:winner.reason,winner}
  }
  if(records.length)return {state:'candidate',reason:records[0].reason}
  return {state:'quiet',reason:'本次档案内未检索到与投标凭据完全匹配的结果，不能推断外部尚未发布。'}
}

function responseDue(s:string){
  const entries=[...s.matchAll(/(?:确认函|回函)(?:提交)?截止(?:时间|日期)?[：:\s]*([0-9]{4}-[0-9]{2}-[0-9]{2})[ T](\d\d:\d\d)(?![:\d])/g)]
  if(entries.length!==1||dayOf(entries[0][1])==null||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(entries[0][2]))return
  return new Date(entries[0][1]+'T'+entries[0][2]+':00+08:00').toISOString()
}

export async function investigateBid(job:LiveJob,signal:AbortSignal):Promise<LiveRun>{
  signal.throwIfAborted()
  const b=job.bid!
  if(job.policy||job.crm||job.query||job.urls.length||job.research||job.onSignal)throw Error('投标职责只查本人授权的本机公告档案。')
  const target=bidScope(b)
  const at=new Date().toISOString(),today=iso(Date.parse(at)+8*3600000)
  const {text:raw,feedVersion}=await localInput(job,signal)
  signal.throwIfAborted()
  if(!raw||raw.length>30000||sensitive(raw))throw Error('请检查公告档案是否完整、可读且不含敏感凭据。')
  const prev=job.runs[0],old=prev?.bid?.target===target?prev.bid:undefined
  const data=archive(raw,b,old?.index??[],today)
  const {state,reason,winner}=resolve(data.records,data.missing)
  const deadline=winner&&responseDue(winner.text)
  const due=!!deadline&&Date.parse(deadline)<=Date.parse(at)
  // PG JSONB can reorder properties. Hash explicit tuples so reruns and
  // archive row order do not change a decision. A new historical candidate
  // cannot trigger a second alert for the same confirmed result.
  const decisive=data.index.filter(v=>!winner||v.kind==='result').map(v=>
    [v.id,v.version,v.conflict?'conflict':v.digest,v.kind]).sort(([a],[b])=>a.localeCompare(b))
  const key=hash([target,state,decisive,reason,due]).slice(0,24)
  const cause=winner??data.records.find(x=>x.reason===reason)
  const display=cause?[cause,...data.records.filter(v=>v!==cause)]:data.records
  const same=old?.key===key
  const r:BidReport={state,reason,archive:b.archive,target,key,checked:data.checked,matched:data.matched,duplicates:data.duplicates,
    newVersions:data.newVersions,records:display.slice(0,20),index:data.index,deadline,due}
  const evidence=[b.receipt,...r.records.map(v=>v.no+' 第 '+v.version+' 版 · '+v.publisher+' · '+v.date+'\n'+v.text)]
    .map((excerpt,i)=>({url:'',title:i?b.archive+' · '+r.records[i-1].row:'本人提供的投标回执',excerpt,at,digest:hash(excerpt)}))
  const steps=['核对投标回执',old?'重读同一档案':'首轮回查存量','核实主体与标段','比对公告版本']
  const report:LiveRun={goal:job.goal,at,feedVersion,bid:r,summary:'投标结果核验 · '+bidPhase[state]+'。'+reason,findings:[],next:[],changes:[],evidence,
    metrics:[],warnings:[],steps,reused:false,trace:['仅核对导入的投标回执和公告档案。未访问采购平台、联网搜索或操作外部系统。',
      '档案共 '+r.checked+' 行，目标匹配 '+r.matched+' 行，折叠同文重复 '+r.duplicates+' 行。未将其他标段或相似企业名称作为依据。']}
  if(winner){
    r.draft='中标结果确认函（内部草稿）\n'+winner.publisher+'：\n我方 '+b.party+' 已查阅 '+winner.no+' 第 '+winner.version+
      ' 版公告。该公告列明项目 '+b.project+'、标段 '+b.lot+' 的中标人为我方。请确认后续手续、办理入口与期限。\n经办人及签署信息待补。'
    r.draftVersion=hash([target,winner.no,winner.version,winner.text,r.draft]).slice(0,16)
    steps.push('准备内部私稿')
    report.next.push('本人核对平台原件、签署权限和提交期限。草稿没有提交，投标回执不能作为确认函回执。')
    if(due){report.summary='原文标注的回函截止时间已到，请立即核对平台记录。'+report.summary;report.changes.push('回函截止时点已到，尚未核实任何提交记录。')}
  }else report.next.push('保留投标凭据，按原计划复查档案。请核对平台最新有效原件。')
  if(state==='review'||state==='withdrawn'||state==='result'){
    report.signal=key
    if(!same)report.attention={at,text:report.summary}
  }
  if(old?.draftVersion&&old.draftVersion!==r.draftVersion){
    report.replaces=prev.signal
    report.reassessment='此前私稿的结果依据已变化，暂停使用旧稿。'
    report.changes.unshift(report.reassessment)
    report.signal=key
    report.attention={at,text:report.reassessment}
  }
  if(old&&!same&&report.signal)report.changes.push('本次匹配公告的版本、状态或回函时点发生变化。')
  if(!report.signal&&old&&!same)report.trace.push('仅更新进度，没有产生正式结果提醒。')
  if(same)report.trace.push('匹配对象和版本未变，继续保留原定复查安排。')
  decideFollowUp(job,report,runRules('',{fields:[],terms:[]}),same)
  signal.throwIfAborted()
  return report
}
