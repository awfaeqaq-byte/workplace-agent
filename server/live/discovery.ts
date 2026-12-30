import {createHash} from 'node:crypto'
import {measure} from '../../shared/monitor.mjs'
import {charge,amount,fmt,hourly,included,costLabels,projected,replacement,type Amount,type Charge} from '../../shared/equipment-cost.ts'
import {deviceIdentity,equipmentPrice,nonCurrentPrice,reviewPrices,type QuoteContext} from './discovery-quotes.ts'
import {prepareEquipment,equipmentHistory,evaluateEquipment,operating} from './discovery-equipment.ts'
import type {LiveJob,LiveRun,LiveEvidence} from '../../shared/live.ts'
import type {Discovery,DiscoverySignal as Signal,Economics} from '../../shared/discovery.ts'

// Pure review, no model, search, or action capabilities. nanoMuse separates
// expansion candidates from approved queries. Orca keeps a stable suggestion
// identity. Here both are tied to a single local responsibility and source.
type Reading={group:string;groupBy:string;field:string;value:number;unit:string}
const identity=(r:Reading)=>JSON.stringify([r.groupBy,r.group,r.field,r.unit])
const round=(n:number)=>Number(n.toFixed(2))
const money=(n:number,currency:string)=>fmt(round(n))+currency
const hash=(s:unknown)=>createHash('sha256').update(JSON.stringify(s)).digest('hex').slice(0,24)
const median=(values:number[])=>{
  const v=values.slice().sort((a,b)=>a-b)
  return (v[Math.floor(v.length/2)]+v[Math.floor((v.length-1)/2)])/2
}
function reading(m:{label:string;groupBy?:string;field:string;value:number;unit:string}):Reading{
  const {label,field,value,unit,groupBy=''}=m
  return {group:label===field?'':label.slice(0,-field.length-3),groupBy,field,value,unit}
}
function read(text:string):Reading[]{
  if(text.length>30000||text.includes('…\n'))return []
  return measure(text).metrics.map(reading)
}
const scope=(doc:LiveEvidence)=>doc.url||doc.title
// Reuse the same field, grouping, unit and null handling as the saved tool.
// Never reconstruct a truncated web table or guess the boundaries of a quoted
// multiline record. The most recent 120 rows suffice for 12 groups x 10 samples.
function records(raw:string){
  const {rows}=measure(raw)
  if(rows<2)return []
  if(/^\s*[[{]/.test(raw)){
    try{
      const data=JSON.parse(raw)
      const list=Array.isArray(data)?data:Object.values(data).find(Array.isArray)
      if(Array.isArray(list)&&list.length===rows)return list.slice(-120).map(row=>JSON.stringify([row]))
    }catch{/* Unsupported text stays unscored. */}
    return []
  }
  const [header,...lines]=raw.trim().split(/\r?\n/).filter(s=>s.trim())
  return rows===lines.length?lines.slice(-120).map(line=>header+'\n'+line):[]
}

function history(doc:LiveEvidence,previous:LiveRun[],polling:boolean){
  const rows=records(doc.excerpt)
  const series=new Map<string,number[]>()
  const snapshots=new Set<string>()
  const append=(m:Reading)=>{
    const id=identity(m)
    const data=series.get(id)??[]
    data.push(m.value)
    series.set(id,data.slice(-10))
  }
  if(rows.length){
    for(const row of rows)for(const m of read(row))append(m)
    // The current reading is tested against earlier observations only.
    for(const data of series.values())data.pop()
  }
  // Multiple machines can each contribute one reading in a snapshot. Only
  // those groups may borrow earlier snapshots, never repeat a rolling table.
  if(rows.length||measure(doc.excerpt).rows===1){
    for(const m of read(doc.excerpt))if(!series.get(identity(m))?.length)snapshots.add(identity(m))
    // Repeated polling of one snapshot is not a larger sample.
    const seen=new Set([doc.digest]),pending=new Set(snapshots)
    // Walk source polls newest first. A missing group breaks only its own
    // sequence. A repeated snapshot supplies no extra observation.
    const ordered=polling?previous:previous.slice().reverse()
    for(const r of ordered){
      if(!pending.size)break
      const d=r.evidence[0]
      if(!d||scope(d)!==scope(doc)||d.excerpt.length>30000||d.excerpt.includes('…\n')){
        if(polling)break
        continue
      }
      const repeated=seen.has(d.digest)
      if(!polling&&repeated)continue
      seen.add(d.digest)
      const present=new Set<string>()
      for(const metric of measure(d.excerpt).metrics){
        const m=reading(metric),id=identity(m)
        if(metric.n||!pending.has(id))continue
        present.add(id)
        if(!repeated)append(m)
      }
      if(polling)for(const id of pending)if(!present.has(id))pending.delete(id)
    }
    if(polling)for(const id of snapshots)series.get(id)?.reverse()
  }
  return {snapshots,series}
}

type Meaning=[dimension:string, adverseDirection:1|-1|0]
function meaning(field:string,goal:string):Meaning{
  if(/停机|停工|宕机|故障|中断|downtime|outage/i.test(field))return ['可用性',1]
  if(/不良|次品|废品|报废|返工|缺陷|不合格|损耗|defect|scrap/i.test(field))return ['质量',1]
  if(/良品率|合格率|直通率|通过率|yield/i.test(field))return ['质量',-1]
  if(/节拍|耗时|周期|时延|等待|latency/i.test(field))return ['效率',1]
  if(/效率|产量|产出|产能|稼动率|利用率|开动率|吞吐|OEE|output|throughput/i.test(field))return ['效率',-1]
  if(/退货|流失|投诉|退款|逾期|违约|延误|churn/i.test(field))return ['履约',1]
  if(/准时|履约率|交付率|留存率/.test(field))return ['履约',-1]
  if(/收入|利润|毛利|回款|营收|revenue|profit/i.test(field))return ['收益',-1]
  if(/转化率|成交|订单量|询盘|销量|conversion|sales/i.test(field))return ['成交',-1]
  if(/维修|维护|成本|费用|支出|损失|能耗|cost|expense/i.test(field))return ['成本',1]
  if(/报价|采购价|新机价格|单价|价格|price/i.test(field)&&/采购|产线|设备|机械|降本|成本|更换|换新/.test(goal+field))return ['采购价',1]
  return ['数值',0]
}
function assess(m:Reading,prior:number[],basis:Signal['basis'],goal:string,old?:Signal):Signal|undefined{
  // Freeze the original band until a fresh, comparable value returns to it.
  if(old&&old.state!=='recovered'){
    const residual=(m.value-old.baseline)*old.direction
    if(residual>=old.spread)return {...old,value:m.value,state:old.original,trend:false}
    if(Math.abs(residual)<old.spread||old.original==='adverse')return {...old,value:m.value,state:'recovered',trend:false}
  }
  if(prior.length<3)return
  const [dimension,bad]=meaning(m.field,goal)
  const baseline=median(prior)
  const mad=median(prior.map(x=>Math.abs(x-baseline)))
  // A screening heuristic, not a calibrated risk probability or a policy limit.
  const floor=m.unit==='%'?Math.max(0.5,Math.abs(baseline)*0.015):Math.max(1e-8,Math.abs(baseline)*0.08)
  let spread=Math.max(floor,3*1.4826*mad)
  const delta=m.value-baseline
  const direction=delta>0?1:-1
  const tail=[...prior.slice(-3),m.value]
  const trend=tail.slice(1).every((v,i)=>(v-tail[i])*direction>0)&&Math.abs(delta)>=floor
  if(trend)spread=floor
  if(Math.abs(delta)<spread)return
  const original=!bad?'unusual':direction===bad?'adverse':'opportunity'
  return {...m,state:original,original,baseline,spread,count:prior.length,direction,dimension,basis,trend}
}
function explain(s:Signal){
  const label=(s.group?s.group+' · ':'')+s.field
  if(s.state==='missing')return '[1] '+label+' 缺少同单位的新读数，保留上次判断。'
  const from=fmt(s.baseline)+s.unit
  const to=fmt(s.value)+s.unit
  const base='前 '+s.count+(s.basis==='rows'?' 条记录':' 份不同快照')+'的中位数'
  const unit=s.unit==='%'?' 个百分点':s.unit
  if(s.state==='recovered')return '[1] '+label+' 最新 '+to+'，上轮参照为 '+from+'，先前的偏离已缓解。'
  return '[1] '+label+'，'+base+' '+from+'，本次 '+to+'，'+
    (s.direction>0?'增加 ':'减少 ')+fmt(Math.abs(s.value-s.baseline))+unit+(s.trend?'，连续三次同向变化。':'。')
}

// Only zero the additional charge when the heading explicitly covers it
// and the same-period subtotal can fit inside the total.
function includedCosts(costs:Map<Charge,Amount>,warnings:string[]){
  const covered=new Map<Charge,Charge>()
  for(const [role,item] of costs){
    const match=item.field.match(included)
    if(!match||/^(不|未)/.test(match[0]))continue
    const part=item.field.slice((match.index??0)+match[0].length)
    if(role==='price'&&/安装|调试|实施/.test(part))covered.set('setup',role)
    if((role==='price'||role==='setup')&&/停工损失|停机损失|切换损失/.test(part))covered.set('switch',role)
    if((role==='loss'||role==='newLoss')&&/维修|维护|保养|维保/.test(part))covered.set(role==='loss'?'care':'newCare',role)
    if((role==='care'||role==='newCare')&&/停机损失|停产损失/.test(part))covered.set(role==='care'?'loss':'newLoss',role)
    if(/部分|折扣|抵扣/.test(part)||role==='price'&&/维护|维修|保养|维保/.test(part))
      return '总价包含部分费用或跨期项目，请拆分后再试算。'
  }
  const subtotals=new Map<Charge,number>()
  for(const [role,parent] of covered){
    const sum=(subtotals.get(parent)??0)+(costs.get(role)?.value??0)
    if(covered.has(parent)||sum>costs.get(parent)!.value)
      return '费用明细与合计金额无法核对，请先拆分口径。'
    subtotals.set(parent,sum)
  }
  for(const [role,parent] of covered){
    const total=costs.get(parent)!
    warnings.push(costLabels[role]+'已含在'+costLabels[parent]+'中，不重复计入。')
    costs.set(role,{...total,field:'',value:0,label:costLabels[role]+'追加额为零'})
  }
}

function economics(group:string,rows:Reading[],report:LiveRun,equipment:boolean,prior?:Economics,context?:QuoteContext):Economics|undefined{
  const costs=new Map<Charge,Amount>()
  const warnings:string[]=[]
  if(context?.resaleIssue)warnings.push(context.resaleIssue)
  const duplicate=new Set<Charge>()
  let costConflict=false
  for(const m of rows){
    const role=charge(m.field)
    if(!role||role==='price'||role==='resale'&&context?.resaleIssue)continue
    const v=amount(m,1)
    if(!v){costConflict=true;warnings.push(m.field+' 的币种、周期或金额待确认。');continue}
    if(costs.has(role))duplicate.add(role)
    costs.set(role,v)
  }
  for(const role of duplicate){
    costs.delete(role)
    warnings.push(costLabels[role]+'有多个候选字段，请先统一口径。')
  }
  // Never extrapolate a single shift to a month. Both the monthly duration
  // and the cost per hour must be stated, and belong to the same equipment.
  for(const role of ['loss','newLoss'] as const){
    if(costs.has(role)||duplicate.has(role))continue
    const sameMachine=rows.filter(m=>replacement.test(m.field)===(role==='newLoss')&&
      (role==='newLoss'||!projected(m.field))&&!/每班|单班|每次|每台次/.test(m.field))
    const rates=sameMachine.filter(m=>/停机|停产|停工/.test(m.field)&&/损失/.test(m.field)&&hourly.test(m.field))
    const durations=sameMachine.filter(m=>/月.*停机|停机.*\/月/.test(m.field)&&['分钟','小时'].includes(m.unit)&&m.value>=0)
    if(rates.length!==1||durations.length!==1)continue
    const rate=amount(rates[0],1,true),duration=durations[0]
    if(!rate)continue
    const hours=duration.value/(duration.unit==='分钟'?60:1)
    if(hours*rate.value>Number.MAX_SAFE_INTEGER)continue
    costs.set(role,{...rate,value:hours*rate.value,label:rate.label+' × [1] '+duration.field+'折合 '+fmt(hours)+' 小时'})
  }
  const currencies=new Set([...costs.values()].map(v=>v.currency))
  const withExternal=equipment||costs.has('resale')||rows.some(m=>charge(m.field)==='price')
  const prices=reviewPrices(group,rows,report,prior,withExternal,amount,currencies.size===1?[...currencies][0]:undefined,context)
  let {alternative}=prices
  const {price:chosen,quoteIssue,rejected,quoteChecks}=prices
  if(chosen)costs.set('price',chosen)
  warnings.push(...prices.warnings)
  if(!equipment&&!costs.has('price')&&!costs.has('resale')&&!quoteIssue)return
  const currency=costs.get('price')?.currency??costs.values().next().value?.currency??'元'
  for(const [k,v] of costs)if(v.currency!==currency){
    costConflict=true
    warnings.push(v.label+' 使用不同币种，未推算汇率。')
    costs.delete(k)
  }
  const overlap=includedCosts(costs,warnings)
  const missing=(Object.keys(costLabels) as Charge[]).filter(k=>!costs.has(k)).map(k=>costLabels[k])
  const workings=[...costs.values()].map(v=>v.label)
  const result:Economics={group,currency,mode:'partial',missing,workings:[...workings,...warnings],
    conclusion:'要比较维持现状和换新，还需补齐同一设备、同一业务量下的费用。'}
  if(quoteChecks.length)result.quoteChecks=quoteChecks
  if(rejected.size)result.rejectedQuotes=[...rejected].slice(-12)
  if(quoteIssue){
    result.workings.unshift(quoteIssue)
    if(!costs.has('price'))return {...result,quoteIssue,conclusion:quoteIssue}
  }
  if(context?.costIssue)return {...result,conclusion:context.costIssue}
  if(alternative&&(included.test(alternative.field)||included.test(costs.get('price')?.field??''))){
    result.workings.push('报价包含额外费用，需核对安装与切换范围，未将外部价格直接代入。')
    alternative=undefined
  }
  if(overlap)return {...result,conclusion:overlap}
  if(costConflict||duplicate.size)return {...result,conclusion:'费用单位、金额或计费周期有冲突，请先按同一口径核对。'}
  const val=(key:Charge)=>costs.get(key)?.value
  const price=val('price'),resale=val('resale'),setup=val('setup'),switchLoss=val('switch')
  const loss=val('loss'),care=val('care'),newLoss=val('newLoss'),newCare=val('newCare')
  const display=(n:number)=>money(n,currency)
  if(price==null)return result
  if(price<=0){result.conclusion='新机价格为零，请先确认报价是否有效。';return result}
  // Solving for a missing resale value gives procurement a question to
  // verify, not an appraisal. Never populate the investment or repair basis.
  if(resale==null){
    if(context?.resaleIssue)result.conclusion=context.resaleIssue
    if(setup!=null&&switchLoss!=null&&loss!=null&&care!=null&&newLoss!=null&&newCare!=null){
      const monthly=loss+care-newLoss-newCare
      const required=round(price+setup+switchLoss-12*monthly)
      result.workings.push('12 个月持平所需净回收额 = '+display(price)+' + '+display(setup)+' + '+display(switchLoss)+
        ' − 12 × ('+display(monthly)+') = '+display(required)+'。')
      result.conclusion=(context?.resaleIssue||'旧机可变现残值待核实。')+(required>0?
        '若月度成本不变，12 个月内持平至少需净回收 '+display(required)+'。这是核价门槛，不代表旧机估值。':
        '若月度成本不变，12 个月内持平无需依赖回收收入。请核实实际处置费用。')
    }
    return result
  }
  const net=price-resale+(setup??0)+(switchLoss??0)
  const completeEntry=setup!=null&&switchLoss!=null
  if(completeEntry)result.netInvestment=round(net)
  result.workings.push((completeEntry?'净投入':'已知投入下限')+' = '+display(price)+' − '+display(resale)+
    (setup!=null?' + '+display(setup):'')+(switchLoss!=null?' + '+display(switchLoss):'')+' = '+display(net))
  if(loss==null||care==null)return result
  const savings=loss+care-(newLoss??0)-(newCare??0)
  const completeMonthly=newLoss!=null&&newCare!=null
  result.workings.push((completeMonthly?'月净节省':'月节省上限')+' = '+display(loss)+' + '+display(care)+
    (newLoss!=null?' − '+display(newLoss):'')+(newCare!=null?' − '+display(newCare):'')+' = '+display(savings))
  if(completeMonthly)result.monthlySavings=round(savings)
  if(!completeEntry||!completeMonthly){
    result.mode='optimistic'
    result.conclusion='若缺失的一次性费用和新机月支出都为零，'+
      (net>0&&savings>0?'最快约 '+fmt(round(net/savings))+' 个月回本。':'仍无法确定实际回本期。')+'仅作乐观边界。'
    return result
  }
  result.mode='estimate'
  result.costBasis={at:report.at,keepMonthly:loss+care,replacementMonthly:newLoss+newCare,replacementNet:net}
  if(net>0&&savings>0)result.paybackMonths=round(net/savings)
  result.annualDifference=round(12*savings-net)
  result.breakEvenPrice=round(12*savings+resale-setup-switchLoss)
  const immediate=net+12*(newLoss+newCare)
  result.workings.push('维持现状 12 个月支出 '+display(12*(loss+care))+'，换新合计 '+display(immediate)+'。')
  result.workings.push('若延后 1 个月，报价、残值与切换费不变，同一 12 个月内支出 '+display(immediate+savings)+'。'+
    (savings>0?'下月净投入至少要下降 '+display(savings)+'，才能抵消少省的 1 个月费用。':
      savings===0?'两种时点支出相同。':'延后比立即换新少支出 '+display(-savings)+'。'))
  if(alternative&&alternative.currency===currency){
    const difference=result.annualDifference+price-alternative.value
    result.workings.push('若 '+alternative.label+' 的规格与税费核对一致，采用该报价时，12 个月较维持现状'+
      (difference>=0?'少':'多')+'支出 '+display(Math.abs(difference))+'。本次仍按内部报价试算。')
  }
  if(result.paybackMonths!=null)result.workings.push('静态回本月数 = '+display(net)+' ÷ '+display(savings)+' ≈ '+fmt(result.paybackMonths))
  result.workings.push('假设产量和月度损失不变，残值能够兑现。仅比较列入的现金支出与停机损失，未折现，未计期末残值差异、税费及融资。')
  const difference=result.annualDifference
  result.conclusion='按 12 个月试算，换新'+(difference===0?'与维持现状持平':(difference>0?'少支出 ':'多支出 ')+display(Math.abs(difference)))+'。'+
    (savings<=0&&net>0?'月度支出没有下降，无法靠节省回本。':result.breakEvenPrice>=0?'其他条件不变时，持平报价为 '+display(result.breakEvenPrice)+'。':'即使设备免费，也不能在 12 个月内抵消切换成本。')
  return result
}

// No token from a goal, row, subject, URL or model response may enter search.
function publicTopic(signals:Signal[],equipment:boolean){
  const has=(name:string)=>signals.some(s=>s.dimension===name)
  if(equipment&&has('采购价'))return '工业设备 市场报价 维保成本'
  if(equipment&&has('可用性'))return '工业设备 停机原因 预防性维护'
  if(has('质量'))return '制造业 良品率 质量控制'
  if(has('效率'))return '生产效率 产能瓶颈 排查'
  if(has('成交')||has('收益'))return '行业需求 景气指数'
  if(has('履约'))return '供应链 交付周期 行业动态'
  if(has('成本')||has('采购价'))return '原材料价格 采购成本指数'
}

export function discover(job:LiveJob,report:LiveRun):Discovery|undefined{
  const doc=report.evidence[0]
  if(!doc||doc.title.includes('必应检索摘要')||doc.excerpt.length>30000)return
  const prior:LiveRun[]=[]
  for(const r of job.runs){
    if(r.goal!=null&&r.goal!==job.goal||!r.evidence[0]||scope(r.evidence[0])!==scope(doc))break
    prior.push(r)
  }
  const previous=prior[0]
  const last=previous?.discovery
  const old=last?.signals??[]
  const prepared=prepareEquipment(doc,job.goal,report.at)
  const current=prepared?prepared.devices.flatMap(d=>d.metrics.map(reading)):read(doc.excerpt)
  if(!current.length&&!old.length&&!prepared)return
  const identify=(m:Parameters<typeof reading>[0])=>identity(reading(m))
  const {snapshots,series}=prepared?equipmentHistory(prepared,prior,identify):history(doc,prior,!!(doc.url||report.feedVersion))
  const byGroup=new Map(prepared?.devices.map(d=>[d.group,d]))
  const usable=(m:Reading)=>{
    const d=byGroup.get(m.group)
    return !d?.timingIssue&&!d?.invalid.has(m.field)&&!(d&&projected(m.field))&&!(d?.unconfirmedHistory&&equipmentPrice(m.field))
  }
  const signals:Signal[]=[]
  const readings=new Set(current.filter(usable).map(identity))
  for(const m of current){
    if(!usable(m))continue
    if(nonCurrentPrice(m.field)||/日期|序号|编号|流水号|时间戳|批号|批次|序列号|^index$|^year$/i.test(m.field))continue
    const previousSignal=old.find(s=>identity(s)===identity(m))
    if(previousSignal&&previous?.evidence[0]?.digest===doc.digest){
      signals.push(previousSignal)
      continue
    }
    const signal=assess(m,series.get(identity(m))??[],snapshots.has(identity(m))?'runs':'rows',job.goal,previousSignal)
    if(signal)signals.push(signal)
  }
  const present=new Set(prepared?.devices.map(d=>d.group)??current.map(m=>m.group))
  for(const s of old){
    // A departed device is recorded separately by the fleet reassessment.
    // Never promote it into today's focus or attach its signal to another row.
    if(last?.equipmentReview&&present.size&&!present.has(s.group))continue
    if(!nonCurrentPrice(s.field)&&!readings.has(identity(s))&&s.state!=='recovered')signals.push({...s,state:'missing'})
  }
  const severity={adverse:5,missing:4,unusual:3,recovered:2,opportunity:1}
  // Equal-priority signals must give the same report on every worker, even
  // when the host's default collation differs (for example zh-CN vs en-US).
  signals.sort((a,b)=>severity[b.state]-severity[a.state]||(a.field<b.field?-1:a.field>b.field?1:0))
  const groups=prepared?prepared.devices.map(d=>d.group):[...new Set([...signals.map(s=>s.group),...current.map(m=>m.group)])]
  const formulas=new Map<string,string>()
  for(const f of measure(doc.excerpt).fields)if(f.formula)formulas.set(f.name,f.formula)
  const dependent=(s:Signal,peers:Signal[])=>{
    const formula=formulas.get(s.field)
    return !!formula&&peers.some(p=>p!==s&&formula.includes(p.field))
  }
  const risks=(g:string)=>{
    const adverse=signals.filter(s=>s.group===g&&s.state==='adverse'&&(!prepared||operating(s)))
    return new Set(adverse.filter(s=>!dependent(s,adverse)).map(s=>s.dimension))
  }
  // A rejected offer must not corroborate an operational anomaly.
  const removeDiscarded=(group:string,e:Economics|undefined)=>{
    if(!e?.quoteChecks?.length||e.quoteChecks.some(c=>c.source===1&&c.state==='used'))return
    for(let i=signals.length-1;i>=0;i--)if(signals[i].group===group&&equipmentPrice(signals[i].field))signals.splice(i,1)
  }
  const previousPrice=(name:string,id?:string)=>prior.map(r=>{
      const data=r.discovery
      return data?.equipmentReview?.items.find(item=>item.id===id)?.economics??
        (data?.economics?.group===name?data.economics:undefined)
    }).find(e=>e?.rejectedQuotes?.length)
  // The same measurement and cost checks apply when a feed narrows to one
  // device. Only the comparison view requires more than one device.
  const equipmentReview=prepared&&prepared.total>1?evaluateEquipment(prepared,signals,series,identify,d=>{
    const e=economics(d.group,d.metrics.map(reading),report,true,previousPrice(d.group,d.id),d.context)!
    removeDiscarded(d.group,e)
    return e
  }):undefined
  const flagged=new Set(signals.map(s=>s.group))
  const reviewByGroup=new Map(equipmentReview?.items.map(i=>[i.group,i]))
  const rank=(group:string)=>{
    const item=reviewByGroup.get(group)
    if(!item)return 0
    if(equipmentReview?.firstIds.includes(item.id))return 3
    if(item.economics.quoteIssue)return 2
    return item.economics.mode==='estimate'?1:0
  }
  groups.sort((a,b)=>Number(rank(b)===3)-Number(rank(a)===3)||risks(b).size-risks(a).size||
    Number(flagged.has(b))-Number(flagged.has(a))||rank(b)-rank(a)||a.localeCompare(b,'zh-CN'))
  const group=groups[0]??''
  const rows=current.filter(m=>m.group===group)
  const equipment=!!prepared||/设备|机械臂|产线|生产线|换新|停机|维保/.test(job.goal+' '+rows.map(m=>m.field).join(' '))
  const priceDrop=(s:Signal)=>s.dimension==='采购价'&&s.state==='opportunity'
  const selected=reviewByGroup.get(group)
  if(equipmentReview&&selected)equipmentReview.focusId=selected.id
  const economy=equipmentReview?.costReview===false?undefined:selected?.economics??economics(group,rows,report,equipment&&(
    signals.some(s=>s.group===group&&(s.state==='adverse'||priceDrop(s)))||/换新|设备购置|设备更新/.test(job.goal)),
    previousPrice(group,rows[0]?.groupBy?deviceIdentity(rows[0].groupBy,group):undefined),byGroup.get(group)?.context)
  if(!selected)removeDiscarded(group,economy)
  const focus=signals.filter(s=>s.group===group)
  const rest=equipmentReview?[]:signals.filter(s=>s.group!==group)
  const adverse=focus.filter(s=>s.state==='adverse')
  const opportunities=focus.filter(s=>s.state==='opportunity')
  const missing=focus.filter(s=>s.state==='missing')
  const recovered=focus.filter(s=>s.state==='recovered')
  const offer=economy?.quoteChecks?.find(c=>c.source===1&&c.state==='used')
  const hasPrice=opportunities.some(s=>priceDrop(s)&&(!equipment||equipmentPrice(s.field)&&
    offer?.currency===(s.unit==='美元'?'美元':'元')&&offer.value===s.value*(s.unit==='万元'?10000:1)))
  const dimensions=selected?new Set(selected.dimensions):risks(group)
  const urgent=dimensions.size>=2
  const requested=!!economy&&/换新|设备购置|设备更新|设备替换/.test(job.goal)&&!!economy.quoteChecks?.length
  const affected=adverse.filter(s=>!prepared||!urgent||dimensions.has(s.dimension)&&operating(s))
    .map(s=>s.field).slice(0,3).join('、')
  const subject=group?group+' · ':''
  const device=byGroup.get(group)
  const costCheck=device?.costIssue
  const invalid=device?.invalid.size?'部分工况读数的单位或数值范围异常，已排除这些读数。':''
  const needsResale=economy?.missing.length===1&&economy.missing[0]===costLabels.resale
  const priceNote=hasPrice&&equipment&&economy?
    (urgent?'新机报价也在下降。':'新机报价低于近期水平。')+
    (costCheck??(economy.mode==='estimate'||needsResale?
      economy.conclusion:'换新成本尚未核全，请先核对报价和费用。')):''
  const summary=subject+(
    urgent?affected+' 同时向不利方向变化，优先核查。'+(economy?.quoteIssue||priceNote):
    economy?.quoteIssue?economy.quoteIssue:
    adverse.length?affected+' 偏离历史水平，建议核实。'+priceNote:
    missing.length?'上次关注的指标缺少可比读数，暂不能确认恢复。':
    recovered.length?recovered.map(s=>s.field).slice(0,3).join('、')+' 回到先前参考范围或更好水平，建议复测。':
    hasPrice?priceNote||'采购报价低于近期水平，可核实替换条件。':
    focus.some(s=>s.state==='unusual')?'有数据偏离历史水平，尚不能判断业务影响。':
    economy?.mode==='estimate'?economy.conclusion:
    costCheck?costCheck:
    needsResale?economy.conclusion:
    invalid?invalid:
    requested?'换新成本尚未核全，暂无法判断是否值得换新。':
    opportunities.length?'有指标向有利方向变化，继续观察。':
    [...series.values()].some(v=>v.length>=3)?'暂未发现明显偏离，继续观察。':'可比较的历史记录不足，先积累样本。'
  )
  const priority=urgent?'urgent':adverse.length||missing.length||recovered.length||hasPrice||focus.some(s=>s.state==='unusual')||economy?.quoteIssue||economy?.mode==='estimate'||requested?'review':'quiet'
  const evidence=[...focus,...rest].slice(0,8).map(explain)
  if(selected&&!focus.length)evidence.push(...selected.evidence.map(text=>'[1] '+selected.group+' · '+text))
  if(!evidence.length)evidence.push('[1] 本轮读取 '+rows.length+' 项数值。同一对象、同一单位至少要有 3 条先前读数，才判断偏离。')
  const counter:string[]=[],next:string[]=[]
  if(invalid)counter.push(invalid)
  if(costCheck)next.push(costCheck)
  if(adverse.length){
    if(adverse.some(s=>dependent(s,adverse)))counter.push('部分变化由同一批数值推导，不能当作独立证据重复计数。')
    const favorable=opportunities.filter(s=>s.dimension!=='采购价')
    if(favorable.length)counter.push(favorable.map(s=>s.field).join('、')+' 同期改善，不能据局部变化断定整体表现变差。')
    if(equipment){
      counter.push('计划检修、换线或原料批次变化也会影响结果。若交付和单位成本没有恶化，优先复核排产。')
      next.push('对照同班次的检修记录、订单和物料批次，先分清计划停机与故障。')
    }else{
      counter.push('样本量、客群或统计周期改变都可能造成偏差，单项变化不足以说明原因。')
      next.push('按相同业务量和周期重算，核对原始记录与统计口径。')
    }
  }
  if(missing.length)next.push('补齐缺失字段并核对单位，再决定是否结束跟踪。')
  if(recovered.length)next.push('用下一批同口径数据确认改善能否持续。')
  if(economy){
    if(economy.quoteIssue)evidence.unshift(economy.quoteIssue)
    counter.push('请核实报价有效期、同规格交付范围和旧机可兑现残值。若瓶颈在其他工序，换机未必降低损失。')
    if(economy.quoteIssue)next.push(economy.quoteChecks?.some(c=>c.state==='unresolved')?
      '对照原始报价单，确认供应商、配置和税费。保留一份适用报价后重新调查。':
      '请采购确认新机单价、币种与有效期，更新原表后重新调查。')
    else next.push(economy.missing.length?'先补充'+economy.missing.slice(0,3).join('、')+'。':'向采购核价，并比较维修与延后更换的成本，交负责人决定。')
  }
  if(!next.length)next.push('按时间顺序追加同口径读数，下一次检查再比较。')
  if(!counter.length)counter.push('先核实采集顺序、样本量与统计周期。历史偏离只能提示复查。')
  const search=priority!=='quiet'&&(adverse.length||hasPrice)?publicTopic(focus,equipment):undefined
  // Keys ignore collection time, row order across groups and minor drift.
  const key=hash([scope(doc),job.goal,priority,signals.map(s=>identity(s)+'|'+s.state+'|'+s.direction).sort(),
    economy?.mode,Math.sign(economy?.annualDifference??0),economy?.quoteIssue?[economy.quoteIssue,economy.rejectedQuotes]:null])
  return {summary,key,priority,search,evidence,counter,next,signals,economics:economy,...equipmentReview&&{equipmentReview}}
}
