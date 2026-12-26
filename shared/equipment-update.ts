import type {EquipmentReview,EquipmentReviewItem as Item} from './discovery.ts'

const usable=(x:Item)=>(x.quoteState==='dated'||x.quoteState==='conditional')&&x.economics.mode==='estimate'&&
  Number.isFinite(x.economics.annualDifference)
const label=(n:number)=>n===0?'持平':n>0?'少支出':'多支出'
const conditional='只能按未注明期限的报价做条件试算。'

// A compact reminder may leave the detail view. Keep machine names, source
// keys, amounts and quotations in the owner's report, never in this string.
// Only annotate this round, without mutating any historical object.
export function equipmentChange(before?:EquipmentReview,current?:EquipmentReview){
  if(!before?.items.length||before.costReview===false||current?.costReview===false)return
  const changes=new Map<string,number>()
  const count=(reason:string)=>changes.set(reason,(changes.get(reason)??0)+1)
  const unique=(items:Item[])=>{
    const map=new Map<string,Item|undefined>()
    for(const row of items)if(row.id)map.set(row.id,map.has(row.id)?undefined:row)
    return map
  }
  const last=unique(before.items),now=unique(current?.items??[])
  for(const [id,old] of last){
    if(!old||!usable(old)&&!now.has(id))continue
    const item=now.get(id)
    if(!item){
      if(usable(old))count('未能逐台核对')
      continue
    }
    if(!usable(old)){
      if(usable(item)){
        item.revisionNote='已能重新试算。'+(item.quoteState==='conditional'?conditional:'请核对补充的报价和费用。')
        count('重新具备试算条件')
      }
      continue
    }
    if(!usable(item)){
      const reason=item.quoteState==='conflict'?'新报价存在冲突':item.quoteState==='blocked'?'报价未通过核对':
        item.quoteState==='missing'?'缺少可用报价':'成本依据不全'
      item.revisionNote=reason+'，请暂停使用上轮试算。'
      count('暂时缺少试算依据')
    }else if(old.economics.currency!==item.economics.currency){
      item.revisionNote='币种变化，不能直接对比两轮金额。'
      count('需核对币种')
    }else{
      const from=Math.sign(old.economics.annualDifference!),to=Math.sign(item.economics.annualDifference!)
      if(from!==to){
        item.revisionNote='换新与维持现状相比，12 个月试算由'+label(from)+'转为'+label(to)+'。'+
          (item.quoteState==='conditional'?conditional:'请复核报价、残值与切换成本。')
        count(from*to<0?'换新试算方向反转':'持平关系变化')
      }else if(item.quoteState!==old.quoteState){
        item.revisionNote=item.quoteState==='conditional'?conditional:'本轮已核对报价期限，建议重新核对成本。'
        count('报价期限依据变化')
      }
    }
  }
  if(!changes.size)return
  return [...changes].map(([reason,n])=>n+' 台'+reason).join('，')+'。请逐台核对，暂勿沿用旧结论。'
}

// The existing investigation export is a private, explicit download. Do not
// omit the non-focus rows or let an incomplete sample look like a full census.
export function equipmentLines(review:EquipmentReview){
  const out=['','设备逐台核查',review.items.length+' / '+review.total+' 台 · 分组依据 '+review.groupBy,review.reason]
  if(review.omitted)out.push(review.omitted+' 台未列入本次明细。')
  if(review.invalidRows)out.push(review.invalidRows+' 条记录未能分组。')
  for(const item of review.items){
    const e=item.economics
    out.push('',item.group+' · '+item.rows+' 条记录'+(item.observedOn?' · '+item.observedOn:''))
    if(item.revisionNote)out.push('与上次相比 · '+item.revisionNote)
    out.push(...item.evidence,...item.gaps.map(g=>'待核 · '+g))
    if(review.costReview===false){
      out.push(item.action)
      continue
    }
    if(item.quoteState==='conditional')out.push(conditional)
    for(const q of e.quoteChecks??[]){
      const state={used:'采用',alternative:'备选',excluded:'排除',unresolved:'待核对'}[q.state]
      out.push([state,'资料 ['+q.source+']',q.record?'第 '+q.record+' 条':'',q.value!=null?String(q.value)+(q.currency??''):'',
        q.validTo?'有效至 '+q.validTo:'',q.detail].filter(Boolean).join(' · '))
    }
    out.push(...e.workings,e.conclusion,item.action)
  }
  return out
}
