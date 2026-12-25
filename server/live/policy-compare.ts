import {createHash} from 'node:crypto'
import type {PolicyLine,PolicyClause,PolicyReport,PolicyInput} from '../../shared/policy.ts'
import type {LiveEvidence,LiveRun} from '../../shared/live.ts'
import {looksInjected} from './research-review.ts'
export const fingerprint=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,24)
const today=(at:string)=>new Date(Date.parse(at)+8*3600000).toISOString().slice(0,10)
const numbering=/^(第[〇零一二三四五六七八九十百千\d]+条(?:之[一二三四五六七八九十\d]+)?|\d{1,3}(?:\.\d{1,3}){1,4}(?:条)?|[（(][一二三四五六七八九十\d]+[）)]|\d{1,3}[、.])/
const draft=/征求意见稿|讨论稿|草案|拟议|尚未正式发布|征求公众意见|意见征集稿/
const expired=/^(?:[《「].{1,70}[》」]|本(?:办法|规定|通知|规则|文件|公告|条款))?.{0,6}(?:已(?:经)?(?:撤销|撤回|失效|废止)|不再有效|停止施行|作废公告)|关于(?:撤销|废止|撤回).{1,60}(?:通知|公告|决定)/
const qualifier=/除外|另有规定|不适用|豁免|例外|可以不|另行|但(?:是|不|有|经|对|在)|经.{1,14}(?:同意|批准|许可)|仅限|特殊情形|视情况|如果|前提是|可免/
const legal=/必须|应当|应在|应于|应同时|应将|应向|应(?=提供|列明|展示|记录|保存|保留|告知|披露|报送|报告|提交|履行|明确|建立)|须|禁止|严禁|不得|不允许|不应|不少于|至少|不低于|不超过|不高于|最多|不得晚于/
const counter=/撤回|暂停实施|修正|更正|废止|澄清|豁免|撤销|不再适用|例外|延期施行|征求意见截止/
const concepts:[string,RegExp][]=[
  ['费用明细',/费用明细|收费明细|费用项目|收费项目|明细费用|各项费用|费用清单|分项金额/],
  ['应付合计',/应付合计|费用合计|应付金额|应付总额|收费总额|应付总价|应付总金额|费用总额|合计|总价/],
  ['记录留存',/保存|保留|留存|保存期|存档|归档/],
  ['客户通知',/通知客户|告知用户|告知客户|通知用户|用户通知/],
  ['风险提示',/风险提示|提示风险|风险揭示/],
  ['信息披露',/信息披露|披露信息|披露事项|信息公示|公开披露/],
  ['客户授权',/客户同意|用户同意|本人同意|书面同意|明确同意|明示同意|单独同意/],
  ['共享数据',/对外共享|共享.{0,6}(?:信息|数据)|转交第三方|提供给第三方|向第三方提供/],
  ['身份核验',/身份验证|身份核查|身份核验|核验身份|客户身份识别|实名验证/],
  ['事件报告',/报送|上报|报告.{0,10}(?:事故|事件)|事故报告|事件报告/],
  ['培训',/培训/],['审批',/审批|审核批准/],['退款',/退款|退回款项/],['删除数据',/删除.{0,6}(?:数据|信息)|销毁.{0,6}记录/],
]
const byTopic=(topic:string)=>concepts.find(([n])=>n===topic)?.[1]
function split(text:string){
  const rows:PolicyLine[]=[]
  let ref=''
  for(const [i,line] of text.split(/\r?\n/).entries()){
    for(const part of line.split(/(?<=。|；|！|？)|(?=第[〇零一二三四五六七八九十百千\d]+条)/)){
      const s=part.trim()
      if(!s)continue
      const num=s.match(numbering)?.[1]
      if(num)ref=num
      rows.push({ref:(ref?ref+' · ':'')+'第 '+(i+1)+' 行',text:s})
    }
  }
  return rows
}
function day(parts:string[]){
  const [year,month,d]=parts
  const date=[year,month.padStart(2,'0'),d.padStart(2,'0')].join('-')
  if(Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date)return date
}
function scopeDate(rows:PolicyLine[],at:string):Pick<PolicyReport,'stage'|'effective'|'stageLine'|'scope'|'validThrough'>{
  const notice=rows.find(x=>expired.test(x.text))??rows.find(x=>draft.test(x.text))
  const scope=rows.find(x=>/适用范围|适用于|适用对象|适用主体/.test(x.text))?.text.slice(0,320)
  const list=rows.filter(x=>/生效|施行|实施日期|起实施/.test(x.text)&&/20\d\d\s*[年.\-/]/.test(x.text))
  const end=rows.filter(x=>/有效(?:期)?(?:至|截止|截至|为)|有效期届满/.test(x.text.replace(/\s/g,'')))
  const stageLine=[...new Set([notice,list[0],end[0]].flatMap(s=>s?[s.text.slice(0,320)]:[]))].join(' ')
  const m=list[0]?.text.replace(/\s/g,'').match(/(20\d\d)[年.\-/](\d\d?)[月.\-/](\d\d?)日?(?:起|开始)?(?:施行|实施|生效)|(?:实施|施行|生效)(?:日期|时间)?[：:]?(20\d\d)[年.\-/](\d\d?)[月.\-/](\d\d?)/)
  const tentative=/预计|拟于|计划|延期|尚待/
  const effective=m&&list.length===1&&!tentative.test(list[0].text)?day(m.slice(1).filter(Boolean)):undefined
  const expires=end[0]?.text.replace(/\s/g,'').match(/有效(?:期)?(?:至|截止|截至)(?:到|日期|至)?[：:]?(20\d\d)[年.\-/](\d\d?)[月.\-/](\d\d?)日?(?=[，,。；;]|止|$)/)
  const validThrough=expires&&end.length===1&&!tentative.test(end[0].text)?day(expires.slice(1)):undefined
  const stage:PolicyReport['stage']=notice?expired.test(notice.text)?'withdrawn':'draft':
    !effective||end.length&&(!validThrough||validThrough<effective)?'unclear':
      effective>today(at)?'upcoming':validThrough&&validThrough<today(at)?'expired':'dated'
  return {scope,stageLine,effective,validThrough,stage}
}

function number(raw:string){
  if(/^\d+$/.test(raw))return Number(raw)
  const digit=(s:string)=>'零一二三四五六七八九'.indexOf(s.replace('两','二'))
  if(!raw.includes('十'))return digit(raw)
  const [a,b]=raw.split('十')
  return (a?digit(a):1)*10+(b?digit(b):0)
}
function bound(s:string){
  const units=[...s.matchAll(/(?:至少|不得少于|不得低于|不少于|不低于|不得超过|不超过|最多|不高于|须在|应在|最迟)?\s*(\d{1,6}|[一二三四五六七八九十两]{1,3})\s*(?:个\s*)?(工作日|自然日|小时|分钟|年|月|日|天|次|%)/g)]
  if(units.length!==1)return
  const [raw,n,unit]=units[0]
  const value=number(n)
  if(value<0||!/^(?:\d+|[一二三四五六七八九两]|[一二三四五六七八九]?十[一二三四五六七八九]?)$/.test(n))return
  const compare=/最多|不得超过|不超过|不高于|最迟/.test(raw)||s.includes(raw+'内')?'max':
    /至少|不得少于|不得低于|不少于|不低于/.test(raw)||s.includes(raw+'以上')?'min':'fixed'
  return {unit,value,compare}
}
function timing(s:string,index:number){
  const lead=s.slice(0,index)
  return [...lead.matchAll(/(?:确认(?:订单)?|提交(?:订单)?|付款|支付|签约|签署|结算|购买|交易)(?:完成)?(?:之)?([前后])/g)].at(-1)?.[1]
}
function polarity(s:string){
  const cleaned=s.replace(/不得(?:少于|低于|超过|晚于|高于|早于)|不(?:少于|超过|低于|高于)/g,'')
  return /不得|禁止|严禁|不允许|不应/.test(cleaned)?-1:/允许|可以|可向|必须|应当|须|应在/.test(cleaned)?1:0
}
function compare(source:string,internal:string,topic:string):Pick<PolicyClause,'state'|'reason'>{
  if(qualifier.test(source+internal))return {state:'review',reason:'涉及例外或前提，请核对适用范围和条件。'}
  const re=byTopic(topic)!
  const outside=source.match(re)?.index??-1
  const inside=internal.match(re)?.index??-1
  const a=timing(source,outside),b=timing(internal,inside)
  if(a&&b&&a!==b)return {state:'conflict',reason:'原文要求出现在确认或办理之'+a+'，制度描述在相应操作之'+b+'。需核对具体节点。'}
  const p=polarity(source),q=polarity(internal)
  if(p&&q&&p!==q)return {state:'conflict',reason:'两份文字一处禁止、另一处要求或允许。请核实主体和例外。'}
  const ext=bound(source),own=bound(internal)
  if(ext&&own){
    if(ext.unit!==own.unit)return {state:'review',reason:'数值单位不同，未自行换算工作日、自然日或其他周期。'}
    if(ext.compare!=='fixed'&&own.compare!=='fixed'&&ext.compare!==own.compare)
      return {state:'review',reason:'一处给出上限，另一处给出下限，不能直接比较。'}
    const conflict=ext.compare==='min'&&own.value<ext.value||ext.compare==='max'&&own.value>ext.value
    if(conflict)return {state:'conflict',reason:'原文'+(ext.compare==='min'?'下限':'上限')+'为 '+ext.value+ext.unit+'，制度写的是 '+own.value+own.unit+'。'}
    if(ext.compare==='fixed'&&own.value!==ext.value)return {state:'review',reason:'两处数字不同，原文未明确上下限。'}
  }
  if(a&&!b||ext&&!own||p&&!q)return {state:'review',reason:'制度中有相关内容，时点、数值或约束强度仍需人工核对。'}
  return {state:'similar',reason:'已定位相关用语，规则未识别出直接矛盾。仍需核实对象、范围和实际执行。'}
}
const proof=(topic:string)=>/应付合计|费用明细/.test(topic)?
  '按页面保存测试版本、截图与展示时点。发布后逐页复验并核对上线记录。':
  '核对制度版本、适用对象及实际执行记录。制度修订后重新检查样本和凭证。'
function evaluate(source:PolicyLine,topic:string,internal:PolicyLine[],uncertain:boolean):PolicyClause{
  const pattern=byTopic(topic)
  const candidate=pattern?internal.filter(r=>pattern.test(r.text)):[]
  const evaluations=candidate.map(line=>({...compare(source.text,line.text,topic),line}))
  const grades={conflict:0,review:1,similar:2}
  evaluations.sort((a,b)=>(a.state==='missing'?3:grades[a.state])-(b.state==='missing'?3:grades[b.state]))
  const first=evaluations[0]
  const multiple=new Set(evaluations.map(x=>x.state)).size>1
  let state:PolicyClause['state']=!pattern||uncertain||multiple?'review':first?.state??'missing'
  let reason=!pattern?'未识别明确的核查对象，请人工逐句阅读。':multiple?
    '制度中有多处不同表述，请先确认实际采用哪一条。':first?.reason??'在本次提供的制度文字里没有定位到同类要求，需检查附件和其他版本。'
  if(uncertain)reason='存在例外、反证或适用范围待核。'+reason
  if(qualifier.test(source.text))state='review'
  return {topic,source,id:fingerprint([source.ref,source.text,topic]),internal:evaluations.slice(0,3).map(e=>e.line),
    state,reason,proof:proof(topic),...(state==='conflict'||state==='missing'?{draft:'拟修订要点（待法务确认）　'+source.text}:{} )}
}

export function comparePolicy(input:PolicyInput,docs:LiveEvidence[],at:string,prior?:LiveRun):PolicyReport{
  const inside=docs[0],outside=docs[1]
  const limitations:string[]=[],counterEvidence:string[]=[]
  const unavailable=!outside
  const rows=split(outside?.excerpt??'')
  const internal=split(inside.excerpt)
  const meta=scopeDate(outside?.url?[{ref:'标题',text:outside.title},...rows]:rows,at)
  if(unavailable)meta.stage='unavailable'
  if(!meta.scope)limitations.push('未定位明确适用范围，请核实主体、地域和业务类型。')
  if(!meta.effective)limitations.push('未核实明确生效日期。')
  if(meta.stage!=='dated')limitations.push('只作预研或版本复核，不能据此判断现行要求。')
  const scopeMismatch=!!meta.scope&&!meta.scope.includes(input.scope)
  if(scopeMismatch)limitations.push('范围原句未直接提到所填业务，请人工判断适用性。')
  const selected=rows.filter(x=>counter.test(x.text)||qualifier.test(x.text))
  for(const x of selected.slice(0,6))counterEvidence.push('[2] '+x.ref+'　'+x.text.slice(0,245))
  for(const [i,e] of docs.entries()){
    if(i<2)continue
    const other=split(e.excerpt).find(x=>counter.test(x.text))
    if(other)counterEvidence.push('['+(i+1)+'] '+other.text.slice(0,245))
  }
  const unknown=scopeMismatch||!meta.scope||counterEvidence.length>0||meta.stage!=='dated'
  const clauses:PolicyClause[]=[]
  const relevant=rows.slice(0,500).filter(x=>legal.test(x.text)&&!looksInjected(x.text))
  const candidates=internal.slice(0,500).filter(s=>!looksInjected(s.text)&&s.text.length<=640)
  const omitted=candidates.length<internal.length
  if(omitted)limitations.push('部分制度条文过长或未参与比对，不能据此判断缺项。')
  if(rows.some(x=>looksInjected(x.text)))limitations.push('部分内容疑似指令，未参与比对。')
  if(rows.length>500||internal.length>500)limitations.push('篇幅较长，仅核对前 500 个句段，剩余部分请人工复核。')
  for(const line of relevant.slice(0,500)){
    if(clauses.length>=48)break
    if(line.text.length>640){limitations.push('个别长句未自动处理，请根据原文人工复核。');continue}
    const subjects=concepts.filter(([,pattern])=>pattern.test(line.text)).map(([name])=>name)
    for(const topic of subjects.length?subjects:['其他要求']){
      const c=evaluate(line,topic,candidates,unknown||omitted)
      if(!clauses.some(it=>it.id===c.id))clauses.push(c)
      if(clauses.length>=48)break
    }
  }
  if(clauses.length>=48)limitations.push('最多列出 48 项要求，请拆分其余条文继续核对。')
  if(!clauses.length&&!unavailable)limitations.push('未提取可核对的义务句，不代表没有要求。')
  const version=fingerprint([input.scope,inside.digest,outside?.digest,outside?.url,meta.stage,counterEvidence])
  const changed:string[]=[]
  if(prior?.policy&&prior.policy.version!==version){
    if(prior.evidence[1]?.digest!==outside?.digest)changed.push(unavailable?'未读取到新原文，暂停沿用上轮比对。':'政策原文或版本发生变化。')
    if(prior.evidence[0]?.digest!==inside.digest)changed.push('本部门制度已更新，重新逐条比对。')
    if(meta.stage!==prior.policy.stage)changed.push('生效时间或版本状态已变化。')
    if(!changed.length)changed.push('来源、反证或本部门业务范围已变化。')
    changed.push('此前人工记录保留在旧版，当前版本需重新核对。')
  }
  return {version,focus:input.scope,...meta,limitations:[...new Set(limitations)],counter:counterEvidence,clauses,changed}
}
