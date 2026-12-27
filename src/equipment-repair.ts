import type {Economics} from '../shared/discovery.ts'
import {day} from '../shared/equipment-quote-terms.ts'
import {asEstimate,horizons,parseMoney,type Horizon} from './discovery-scenario.ts'

type Basis=NonNullable<Economics['costBasis']>&{currency:Economics['currency'];validTo?:string;reportedOn:string}
export const evidenceKinds={commitment:'厂商书面性能承诺',history:'同型号、同工况维修记录',assessment:'工程师检修评估'}
export type RepairDraft={
  fee:string;stop:string;loss:string;care:string;through:string;replacementThrough:string
  coverage:string;basis:keyof typeof evidenceKinds|'';confirmed:boolean
}
export const emptyRepair:RepairDraft={fee:'',stop:'',loss:'',care:'',through:'',replacementThrough:'',
  coverage:'',basis:'',confirmed:false}
export const choices={keep:'维持现状',repair:'维修',replace:'换新'}
export type Option=keyof typeof choices
type Ranked={months:Horizon;best:Option[]}
export type RepairResult=Record<Option,number>&Ranked&{
  upfront:number;running:number;margin:number;quoteCeiling?:number;monthlyCeiling?:number
  periods:Ranked[]
}
export const beijingDate=(instant=Date.now())=>new Date(instant+8*3600000).toISOString().slice(0,10)
const calendar=(date:string)=>typeof date==='string'&&!!date&&day(date)===date
const bound=Math.floor(Number.MAX_SAFE_INTEGER/256)/100
// Preserve unrounded annual / 12 readings. Round once per option at the
// comparison horizon, then use integer cents for all differences and ceilings.
const cents=(v:number)=>Math.round(Number(v.toFixed(2))*100)
const same=(reported:number|undefined,raw:number)=>reported!=null&&Number.isFinite(reported)&&
  reported===Number(raw.toFixed(2))
const inputs=(value:string)=>{
  const n=parseMoney(value)
  return n!==undefined&&n>=0&&n<=bound&&!value.trim().endsWith('.')?cents(n):undefined
}

export function repairBasis(e:Economics,today:string):{issue?:string;value?:Basis}{
  if(!asEstimate(e))return {issue:'原报告有费用缺项或核价问题。先补齐本机资料并重新核算。'}
  const data=e.costBasis
  if(!data)return {issue:'这份旧报告未记录逐月费用基数。请重新试查或复查这台设备。'}
  const {at,keepMonthly:keep,replacementMonthly:replacement,replacementNet:net}=data
  if(![keep,replacement,net].every(v=>Number.isFinite(v)&&Math.abs(v)<=bound)||keep<0||replacement<0||
    !same(e.netInvestment,net)||!same(e.monthlySavings,keep-replacement)||!same(e.annualDifference,12*(keep-replacement)-net))
    return {issue:'逐月费用与原报告无法核对。请重新核算。'}
  const instant=typeof at==='string'?Date.parse(at):NaN
  if(!Number.isFinite(instant)||!calendar(today)||!calendar(beijingDate(instant))||beijingDate(instant)>today)
    return {issue:'请先核对报告日期和本机时间。'}
  const quotes=e.quoteChecks?.filter(q=>q.state==='used')??[]
  const price=quotes[0]
  if(quotes.length!==1||e.quoteChecks?.some(q=>q.state==='unresolved')||
    !price.value||!Number.isFinite(price.value)||price.value<0||price.currency!==e.currency)
    return {issue:'没有唯一可用、币种一致的新机报价，请先核价。'}
  const reportedOn=beijingDate(instant)
  const validTo=price.validTo
  if(validTo!==undefined&&(!calendar(validTo)||validTo<today||validTo===today&&reportedOn<today))
    return {issue:'原报告报价期限已到或无法核实，请按最新有效报价重新复查。'}
  return {value:{...data,reportedOn,validTo,currency:e.currency}}
}

export function compareRepair(source:Basis,draft:RepairDraft,months:Horizon,today:string):{issue?:string;result?:RepairResult}{
  if(!horizons.includes(months)||!calendar(today)||source.reportedOn>today)return {issue:'请核对比较周期和本机时间。'}
  const fee=inputs(draft.fee),stop=inputs(draft.stop),loss=inputs(draft.loss),care=inputs(draft.care)
  if(fee==null||stop==null||loss==null||care==null)
    return {issue:'请填齐四项非负金额，最多两位小数。只有确认无此费用时才填 0。'}
  const validTo=source.validTo??draft.replacementThrough
  if(!calendar(draft.through)||draft.through<today)return {issue:'请填写仍有效的维修报价截止日。'}
  if(!calendar(validTo)||validTo<today||source.validTo===today&&source.reportedOn<today)
    return {issue:'请先核实新机报价期限。'}
  if(!Object.hasOwn(evidenceKinds,draft.basis)||!(/^[1-9]\d{0,2}$/.test(draft.coverage)))
    return {issue:'需要修后效果的依据和能够维持的完整月数，不能只凭预期推算。'}
  const coverage=Number(draft.coverage)
  if(coverage<months)return {issue:'依据只覆盖 '+coverage+' 个月，不能推算 '+months+' 个月。请缩短比较期或补充依据。'}
  if(draft.confirmed!==true)return {issue:'请先核对两份报价、币种、业务量和停机费用的计算范围。'}

  const upfront=fee+stop,running=loss+care
  const at=(period:Horizon)=>{
    const totals={
      keep:cents(source.keepMonthly*period),
      repair:upfront+running*period,
      replace:cents(source.replacementNet+source.replacementMonthly*period)
    }
    const min=Math.min(totals.keep,totals.repair,totals.replace)
    const best=(Object.keys(choices) as Option[]).filter(name=>totals[name]===min)
    return {...totals,best}
  }
  const {keep,repair,replace,best}=at(months)
  const alternative=Math.min(keep,replace)
  const quoteLimit=alternative-stop-running*months
  const monthlyLimit=Math.floor((alternative-upfront)/months)
  return {result:{
    months,best,keep:keep/100,repair:repair/100,replace:replace/100,margin:(alternative-repair)/100,
    upfront:upfront/100,running:running/100,
    quoteCeiling:quoteLimit>=0?quoteLimit/100:undefined,
    monthlyCeiling:monthlyLimit>=0?monthlyLimit/100:undefined,
    periods:horizons.filter(n=>n<=coverage).map(n=>({months:n,best:at(n).best}))
  }}
}
