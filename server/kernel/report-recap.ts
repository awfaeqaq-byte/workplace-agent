import type {Discovery} from '../../shared/discovery.ts'

// Same comparison the investigator already computed. Do not hand through the
// worksheet, supplier comments, alternative prices, quotes or unrelated assets.
export function equipmentRecap(data?:Discovery){
  const e=data?.economics,review=data?.equipmentReview
  if(!e||review?.costReview===false)return ''
  const item=review?.items.find(m=>m.id===review.focusId)
  if(review&&(!item||item.group!==e.group))return ''
  const lead=(e.group?e.group+' · ':'')+'本轮仅比较换新与维持现状，不含维修方案。'
  if(e.quoteIssue||item&&item.quoteState!=='dated'&&item.quoteState!=='conditional')
    return lead+'报价缺失、已失效或有分歧。先核对报价，不能据此确认回本期。'
  const {annualDifference:diff,netInvestment:net,monthlySavings:saved,paybackMonths:months,currency:unit}=e
  if(e.mode!=='estimate'||e.missing.length||diff==null||![net,saved,diff].every(Number.isFinite))
    return lead+'当前费用不完整或口径待核，不能确定实际回本期。'
  const yearly=diff===0?'支出持平':(diff>0?'少':'多')+'支出 '+Math.abs(diff)+' '+unit
  return [
    lead,item?.quoteState==='dated'?'按调查当时有效的报价试算，下单前需重新核价。':'报价有效期或适用条件仍待确认，仅作条件试算。',
    '净投入 '+net+' '+unit+'，月净节省 '+saved+' '+unit+'，换新相对维持现状在 12 个月内'+yearly+'。',
    months!=null&&Number.isFinite(months)&&months>0?'按月度节省不变，静态回本约 '+months+' 个月。':'',
    '假设业务量不变，旧机残值可兑现。只计列明的费用和停机损失，未折现，未计税费、融资及期末残值差异。'
  ].join('')
}
