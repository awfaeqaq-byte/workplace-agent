type RecordCells=Record<string,string>
export const norm=(s:string)=>s.normalize('NFKC').replace(/\s+/g,'').toLowerCase()
export const quoted=/报价|购置价|采购价|新机价|设备价格|单价|售价|quotation|quoted price/i
export const withdrawn=/撤销|撤回|作废|更正|纠正|勘误|失效|无效|取消|已过期|不再有效|废止|withdrawn|cancelled|expired|retracted/i
const unconfirmed=/原报价|原价|上(?:一)?(?:次|期|月|轮|年|周|季度)|去年|过往|旧机|旧设备|旧报价|历史|曾用|此前|二手|翻新|租赁|租金|月租|年租|预付|首付|订金|定金|押金|月付|分期|合计|套装|捆绑|起售|预估|预测|预计|预算|参考|目标价|待定|意向|草稿|样机|未生效|已过期|已撤销|已撤回|已作废|[?？~～]/
export const nonCurrentPrice=(field:string)=>/报价|价格|购置价|采购价|新机价|新设备价|采购成本|购置费|单价/.test(field)&&unconfirmed.test(norm(field))
export const equipmentPrice=(field:string)=>{
  const key=norm(field)
  return /报价|价格|单价|售价|采购价|购置价|购置费|采购成本|新机价|新设备价/.test(key)&&
    /设备|机械臂|购置|新机|新购|换新后|更换后|替换后/.test(key)&&
    !/状态|标记|标识|是否|更正|撤销|作废|失效日|生效日|报价日|截止|到期|期限|有效|日期|时间|编号|单号|说明|备注|币种|货币|类型|变动|涨幅|降幅|波动|折扣|变化|维修报价|维护报价|维保报价|保养报价|配件报价|调试报价|安装报价|运费报价/.test(key)
}
export const observation=/^(?:(?:统计|记录|观测|采集|采样|监测|测量|运行)?日期|date)$/
const since=/^(?:报价|价格)?(?:生效日(?:期)?|生效时间|有效期自|开始日期|有效自|起始日(?:期)?|validfrom)$/
const until=/^(?:报价|价格)?(?:有效(?:期)?(?:至|截止|截止日|截止日期)?|截止(?:时间|日|日期)?|到期(?:日|日期|时间)|失效(?:日|日期|时间)|截至(?:日期)?|expires|validuntil|expiry)$/
const published=/^(?:报价(?:日(?:期)?|时间)|发布(?:于|日期|时间)|更新(?:于|日期|时间)|quotedate)$/
const status=/^(?:(?:新机|设备|新设备)?(?:报价|价格))?(?:状态|有效性|是否有效|status)$/
const currency=/^(?:(?:新机|设备|新设备)?(?:报价|计价|结算|价格))?(?:币种|货币|货币单位|currency)$/
const kind=/^(?:报价类型|报价性质|价格类型|交易方式|采购方式|新旧程度|设备成色|报价方式)$/
const flag=/^(?:报价|价格)?(?:是否)?(?:已)?(撤销|撤回|取消|更正|作废|过期|失效)(?:状态|标记|标识)?$/
const note=/^(?:报价)?(?:备注|说明|更正说明|更正|附注|note|notes)$/
// Applying a trade-in credit twice makes an exchange look cheaper than it is.
export function netTradeIn(text:string){
  const terms=norm(text).replace(/(?:尚未|没有|未|不)(?:抵扣|抵减|折抵|扣除|扣减|抵价|以旧换新)/g,'')
  return /以旧换新|(?:抵扣|折抵|抵减|扣除|扣减|抵价)了?(?:旧机|旧设备|回收价|残值)|(?:旧机|旧设备|回收价|残值)已?(?:抵扣|折抵|抵价|抵减|扣除|扣减)/.test(terms)
}
const basicField=(s:string)=>norm(s).replace(/^(?:新机|新设备|设备)(?=报价|价格)/,'')
export const mergedPrefix='本次合并·'
export const mergedSource=mergedPrefix+'依据'
export const quoteId=/^[A-Za-z0-9][A-Za-z0-9._-]{0,44}$/
// Render only the bounded ordinal. The reference may also carry a private
// quote identifier, which never belongs in a finding or cost summary.
export function mergedRecord(value?:string){
  const ref=value?.split(' · ')
  if(!ref||ref.length>2||ref.length===2&&!quoteId.test(ref[1]))return
  const n=Number(/^报价表第 ([1-9]\d{0,2}) 条$/.exec(ref[0])?.[1])
  return n<=120?n:undefined
}
export function quoteRole(name:string){
  const field=basicField(name)
  return until.test(field)?'end':since.test(field)?'start':published.test(field)?'date':
    status.test(field)?'status':currency.test(field)?'currency':kind.test(field)?'kind':
    flag.test(field)?'flag':note.test(field)?'note':undefined
}
export function currencyOf(value:string){
  const s=norm(value)
  return /^(?:人民币|人民币元|元|cny|rmb|¥)$/.test(s)?'元':/^(?:美元|美金|usd|\$)$/.test(s)?'美元':undefined
}
export const negated=(s:string)=>s.replace(/(?:尚未|没有|无需|未|不曾|不予|并非|不)(?:撤销|撤回|作废|更正|失效|取消|过期)/g,'')

export function day(value:string){
  const m=norm(value).match(/^(20\d\d)[.\-/年](\d\d?)[.\-/月](\d\d?)日?$/)
  if(!m)return
  const date=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0')
  const t=Date.parse(date)
  if(Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===date)return date
}
type Verdict={detail:string;reject?:boolean;revoked?:boolean;validTo?:string}
const invalid=(detail:string):Verdict=>({detail,reject:true})
// Domestic price sheets are dated in Beijing time, inclusive of the last
// valid day. An observation date describes the machine, not the quote.
export function verify(cells:RecordCells,today:string,v:{currency:'元'|'美元'}):Verdict{
  const dates=new Map<string,string>()
  // Only the target row carries an imported quote. Empty namespaced fields
  // must never turn another device's original quote into an undated rejection.
  const all=Object.entries(cells)
  const extra=all.filter(([f,x])=>f.startsWith(mergedPrefix)&&x.trim())
  const entries=all.filter(([f])=>!f.startsWith(mergedPrefix)).map(([field,value])=>[basicField(field),norm(value)] as const)
  if(extra.length){
    const fields=extra.filter(([f])=>f!==mergedSource).map(([f,x])=>[basicField(f.slice(mergedPrefix.length)),norm(x)] as const)
    if(!mergedRecord(cells[mergedSource])||fields.some(([f])=>!quoteRole(f))||!fields.some(([f])=>currency.test(f))||
       !fields.some(([f])=>until.test(f)||published.test(f)))
      return invalid('合并报价缺少来源、币种或有效日期，请重新核对报价表。')
    entries.push(...fields)
  }
  for(const [field,value] of entries){
    const action=flag.exec(field)?.[1]
    if(action){
      if(/^(?:否|无|0|false|no|n)$/.test(value)||value==='未'+action)continue
      if(/^(?:是|有|1|true|yes|y)$/.test(value)||value===action||value==='已'+action)
        return {detail:'报价已'+action+'，请先核对最新报价单。',reject:true,revoked:action!=='过期'}
      return invalid('报价的'+action+'标记不明确，请先核实状态。')
    }
    if(nonCurrentPrice(field))continue
    if(status.test(field)||kind.test(field)||note.test(field)){
      if(withdrawn.test(negated(value))||/^(过期|已到期)$/.test(value)){
        if(/过期|到期/.test(value))return invalid('报价已过期。')
        const reason=/更正|纠正|勘误/.test(value)?'更正':/撤销|撤回|withdrawn|retracted/.test(value)?'撤销':/作废/.test(value)?'作废':'失效'
        return {detail:'报价已'+reason+'，请核实新的正式报价。',reject:true,revoked:true}
      }
      if(note.test(field)){
        if(/待确认|待核|仅供参考|未生效|草稿|二手|翻新|租赁|按月|月租/.test(value))
          return invalid('备注显示报价条件不明确，请核实新机成交价。')
        continue
      }
      if(kind.test(field)&&!/^(?:全新|新机|新设备|正式|新购|采购|购买|买断|全款|现款|一次性|单台|单价|正式报价|新机报价|含税|不含税)$/.test(value))
        return invalid('报价类型无法确认为采购新机，请确认是否为二手、租赁或预估金额。')
      if(status.test(field)&&!/^(?:是|有效|有效报价|生效|已生效|已确认|正式|正常|启用|未过期|未撤销|未失效|未作废|active|valid|confirmed)$/.test(value))
        return invalid('报价状态待确认，请提供正式有效的报价。')
    }
  }
  for(const [field,value] of entries){
    if(nonCurrentPrice(field))continue
    if(quoted.test(field)&&netTradeIn(field)||(note.test(field)||kind.test(field))&&netTradeIn(value))
      return invalid('报价涉及以旧换新或残值抵扣，请分列抵扣前的新机价与旧机可兑现残值。')
    if(currency.test(field)){
      const declared=currencyOf(value)
      if(declared!==v.currency)return invalid('币种声明与报价单位不符或不明确，请核对币种。')
    }
    const role=until.test(field)?'end':since.test(field)?'start':published.test(field)?'date':''
    if(!role){
      if(/^(?:报价|价格)?(?:有效期|生效日|到期日|截止日|失效日|报价日期)/.test(field))
        return invalid('报价日期或有效期格式不明确，请填写具体的年月日。')
      continue
    }
    const parsed=day(value)
    if(!parsed||dates.has(role)&&dates.get(role)!==parsed)return invalid('报价日期或有效期不明确，请填写唯一的年月日。')
    if(field.includes('失效')&&parsed<=today)return invalid('报价已于 '+parsed+' 失效。')
    dates.set(role,parsed)
  }
  const end=dates.get('end'),start=dates.get('start'),date=dates.get('date')
  if(dates.size&&!today)return invalid('无法核实本次复查日期。')
  if(end&&(start&&start>end||date&&date>end))return invalid('报价起止日期矛盾，请核对原件。')
  if(start&&start>today||date&&date>today)return invalid('报价日期晚于复查日或尚未生效。')
  if(end&&end<today)return invalid('报价已于 '+end+' 到期。')
  if(!end&&date&&(Date.parse(today)-Date.parse(date))/86400000>30)
    return invalid('报价已超过 30 天且未注明有效期，请重新询价。')
  if(end)return {validTo:end,detail:(start?'自 '+start+' 起，':'')+'有效至 '+end+'（北京时间）。'}
  return {detail:(date?'报价日 '+date+'。':'')+'未标明有效期，采购前请核价。'}
}

// A newer quote cannot be selected by the cheapest price or a last-row
// shortcut. A dated internal operating history explicitly orders observations.
export function ordered(records:{cells:RecordCells}[],fields:string[]){
  if(records.length<2)return true
  const dates=Object.keys(records[0].cells).filter(f=>observation.test(norm(f)))
  if(dates.length===1){
    const values=records.map(r=>day(r.cells[dates[0]]))
    return values.every((d,i)=>!!d&&(!i||d>values[i-1]!))
  }
  const identity=(cells:RecordCells)=>JSON.stringify(Object.entries(cells).filter(([f])=>
    fields.includes(f)||f.startsWith(mergedPrefix)||quoteRole(f)))
  return new Set(records.map(r=>identity(r.cells))).size===1
}
