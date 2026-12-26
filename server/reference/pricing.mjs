// Nexus-Implementation-v0.14.html · script L550–627 · extracted without DOM code
function registerQuote() {
  return {caseId:'Q8',revision:4,pending:['S8','K9'],reviewAt:510,scope:['甲','乙'],
    missing:'乙线生效油价',status:'waiting',evidence:[],runs:0,notice:null}
}
const quoteScenes={
  wait:[],same:['K9','S8'],conflict:['K9','S8','conflict'],corrected:['K9','S8','corrected'],narrow:['K9','S8','onlyA'],due:[],off:['K9','stop','S8']
}
function replayQuote(state,events,now=490){
  const r=structuredClone(state)
  if(r.status!=='waiting')return r
  const settle=status=>Object.assign(r,{status,reviewAt:null,pending:[]})
  if(events.includes('stop')||events.includes('onlyA')){
    r.revision++;r.evidence=[];r.missing=null;r.conflict=null
    r.scope=events.includes('stop')?[]:['甲']
    return settle(r.scope.length?'locked':'stopped')
  }
  for(const ev of events)if(r.pending.includes(ev)){
    r.evidence.push(ev);r.pending=r.pending.filter(k=>k!==ev)
  }
  if(events.includes('conflict')){
    if(!r.conflict)r.runs++
    r.conflict={vendorFen:40,internalFen:30}
    r.missing='一致的有效核价';r.notice='两份依据不一致'
    return r
  }
  if(events.includes('corrected')){
    if(!r.conflict)return r
    r.conflict=null;r.missing=null;r.notice='试算稿待核对'
    r.runs++
    return settle('review')
  }
  // 缺任意一条或两份内容不一致都不能完成交叉核验。
  const ready=!r.pending.length&&!r.conflict
  if(ready || now>=r.reviewAt){
    r.runs++
    r.notice=ready?'试算稿待核对':'人工核价'
    if(ready)r.missing=null
    return settle(ready?'review':'manual')
  }
  return r
}
// 本地规则回放。结构化会议记录、报价和供应商页均为合成数据。
const samplePrice = {
  owner:'林岚', promise:{id:'M-01', owner:'林岚', deadline:540, lanes:['甲','乙']},
  now:440, deadline:540, allowed:true, permitDraft:true, active:true, budget:1,
  news:'D7', quotes:[
    {lane:'甲', revision:1, owner:'林岚', fuel:'locked', liters:1000, margin:1200, vendor:'S8'},
    {lane:'乙', revision:1, owner:'林岚', fuel:'float', liters:1000, margin:1200, vendor:'S8'}
  ],
  notice:{source:'S8', product:'柴油', effective:420, priceDeltaFen:40, rev:2},
  termsRevision:1, currentRevision:1, allowedAtDelivery:true, rateAt:540
}
const priceModes={
  base:{}, swap:{quotes:samplePrice.quotes.map(q=>({...q,fuel:q.fuel==='float'?'locked':'float'}))},
  wait:{notice:null}, late:{notice:{...samplePrice.notice,effective:600}},
  delay:{deadline:1980}, revoked:{allowedAtDelivery:false}, edit:{currentRevision:2},
  neither:{quotes:samplePrice.quotes.map(q=>({...q,fuel:'locked'}))}
}
function decidePrice(change={}) {
  const s={...samplePrice,...change}
  const end=(status,fields={})=>({status,externalReads:0,sendQuote:false,draft:false,notify:'none',...fields})
  if(s.allowed!==true || !s.active) return end('stop')
  if(s.now>=s.deadline) return end('overdue',{notify:'owner'})
  const scope=s.quotes.filter(q=>q.owner===s.owner && q.owner===s.promise.owner &&
    s.promise.lanes.includes(q.lane) && q.revision===s.termsRevision)
  const exposed=scope.filter(q=>q.fuel==='float')
  // 三种候选中，只有缺少生效依据的待报线路能同时通过查证条件。
  const candidates=[
    {id:'repost',open:false,changesDecision:false,due:Infinity},
    ...exposed.map(q=>({id:q.lane,open:true,changesDecision:true,due:s.deadline})),
    {id:'confirmed',open:false,changesDecision:false,due:485}
  ]
  const next=candidates.filter(x=>x.open && x.changesDecision).sort((a,b)=>a.due-b.due)[0]
  if(!next) return end('skip')
  const q=exposed.find(x=>x.lane===next.id)
  if(!Number.isInteger(s.budget)||s.budget<1) return end('budget',{lane:q.lane})
  const fetch={externalReads:1,lane:q.lane}
  if(s.allowedAtDelivery!==true)return end('stop',{externalReads:1})
  if(s.currentRevision!==s.termsRevision) return end('recheck',{externalReads:1})
  const n=s.notice
  if(!n || n.source!==q.vendor || n.product!=='柴油' || !Number.isSafeInteger(n.priceDeltaFen) ||
     !Number.isFinite(n.effective) || n.effective>s.rateAt || n.rev<2 || !Number.isInteger(n.rev)){
    // 不过截止点；最后半小时内把缺口直接交给经办人。
    const when=Math.min(s.now+70,s.deadline-30)
    return when>s.now?end('wait',{...fetch,reviewAt:when,watch:q.vendor}):end('ask',{...fetch,notify:'owner'})
  }
  const delta=n.priceDeltaFen*q.liters/100
  const urgent=s.deadline-s.now<=120 && delta>0
  return end('verified',{...fetch,delta,margin:q.margin-delta,draft:s.permitDraft===true,
    notify:urgent?'owner':'digest',evidence:[s.promise.id,s.news,n.source+'-v'+n.rev,(q.lane==='甲'?'QA':'QB')+'-v'+q.revision]})
}

export { registerQuote,quoteScenes,replayQuote,samplePrice,priceModes,decidePrice }
