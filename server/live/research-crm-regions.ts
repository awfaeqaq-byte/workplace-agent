import type {CrmRegion, CrmRegional, CrmRegionPeriod} from '../../shared/research-crm.ts'
import {day, iso, key, type Enquiry} from './research-crm-table.ts'

// A sales territory is a label provided by the business. Do not infer it from
// a client's name, a country list, its language, or a substring in the goal.
const knownLabel=(text:string)=>!!key(text)&&!/^(?:未知|未填写|待定|不明|未标注|待核实?|空白|未分类|暂无|缺失|其他|其它|null|none|unknown|other|tbd|n\/?a|[-—/]+)$/.test(key(text))
export const knownRegion=(text:string)=>knownLabel(text)&&key(text)!=='地区待核'
export const knownTopic=(text:string)=>knownLabel(text)&&key(text)!=='主题待核'
export function channelKind(channel:string){
  const s=key(channel)
  if(!s||/不详|未知|缺失|不明|待核|待定|不确定|未标|未填|是否|可能|其他|其它|[?？]|^(?:none|null|n\/?a|unknown|other|tbd|[-—/]+)$/.test(s))return 'unknown'
  if(/^(?:非展会|非会展|无展会|non-?expo)$/.test(s))return 'other'
  if(/(?:非|无|未参加)(?:展会|会展)|non-?expo|[+、/,;|&]|或/.test(s))return 'unknown'
  if(/展会|会展|博览|展览|展销|展位|参展|广交会|进博会/.test(s)||
    /(?:^|[^a-z])(?:trade[ -]?show|expo|exhibition|trade[ -]?fair)(?![a-z])/i.test(channel.normalize('NFKC')))return 'expo'
  if(/^(?:(?:客户|老客|合作伙伴)?(?:转介绍|推荐|转介|回访|介绍)|直访|拜访|官网|网站|自然搜索|直销|经销商|分销|代理商|电话|线上|门店|邮件|来电|上门|来访|投放|广告|电商|自有渠道|direct|referral|organic|website|email|phone)$/.test(s))return 'other'
  return 'unknown'
}

type Pool={previous:Enquiry[];current:Enquiry[];today:number;requested?:string;hold?:{reason:string;next:string}}

// Removing one account from both windows subtracts its net change. Check
// the non-expo subset separately, since other clients may only add expo leads.
function largestGain(prev:Enquiry[],now:Enquiry[]){
  const gain=new Map<string,number>()
  for(const r of prev)gain.set(key(r.customer),(gain.get(key(r.customer))??0)-1)
  for(const r of now)gain.set(key(r.customer),(gain.get(key(r.customer))??0)+1)
  const amount=Math.max(0,...gain.values())
  const client=[...gain.keys()].filter(k=>gain.get(k)===amount).sort()[0]
  function references(rows:Enquiry[]){
    const items=rows.filter(r=>key(r.customer)===client)
    if(!items.length)return '无记录'
    return items.slice(0,3).map(r=>r.row).join('、')+(items.length>3?'等 '+items.length+' 项':'')
  }
  return {amount,rows:()=> '上期'+references(prev)+'，本期'+references(now)}
}
export function clientInfluence(prev:Enquiry[],now:Enquiry[]){
  const all=largestGain(prev,now)
  const other=(r:Enquiry)=>channelKind(r.channel)==='other'
  const a=prev.filter(other),b=now.filter(other)
  const nonExpo=largestGain(a,b)
  const driver=all.amount>=now.length-prev.length?all:nonExpo.amount>=b.length-a.length?nonExpo:undefined
  const reason=driver===all?'一名客户的净增量达 '+all.amount+' 项，扣除这名客户后总量未增长。':
    driver?'非展会项目中，一名客户净增 '+nonExpo.amount+' 项，扣除这名客户后非展会项目未增长。':''
  const next=driver?'请核对 [1] 中同一客户的记录（'+driver.rows()+'），确认是否拆单或重复询价。':''
  return {largestGain:all.amount,reason,next}
}

function period(rows:Enquiry[],total:number,through:number):CrmRegionPeriod{
  return {total,count:rows.length,clients:new Set(rows.map(r=>key(r.customer))).size,
    organic:rows.filter(r=>channelKind(r.channel)==='other').length,
    untagged:rows.filter(r=>channelKind(r.channel)==='unknown').length,
    from:iso(through-89*day),through:iso(through)}
}

function compare(region:string,prev:Enquiry[],now:Enquiry[],pool:Pool):CrmRegion{
  const a=period(prev,pool.previous.length,pool.today-90*day)
  const b=period(now,pool.current.length,pool.today)
  const base={region,previous:a,current:b}
  const answer=(state:CrmRegion['state'],reason:string,next:string):CrmRegion=>({...base,state,reason,next})
  if(pool.hold)return answer('hold',pool.hold.reason,pool.hold.next)
  if(!a.count||!b.count)return answer('missing',!a.count&&!b.count?'没有找到同名地区。':
    (a.count?'本期':'上期')+'未找到同名记录，不能把缺项视为零需求。','核实地区标签是否变更。若明细只有城市或国家，请先按内部口径补齐地区列。')
  if(a.total<5||b.total<5||Math.min(a.count,b.count)<3)return answer('hold',
    '样本不足，暂只展示已确认的项目。','两期各需至少 5 个有效项目，且该地区每期至少 3 个。先确认是否漏批。')
  // Never decide on rounded display percentages. The two totals are all
  // eligible projects in the same windows, including the other regions.
  const largerShare=b.count*a.total>a.count*b.total
  if(largerShare&&b.count<=a.count)return answer('denominator',
    '其他地区从 '+(a.total-a.count)+' 项减至 '+(b.total-b.count)+' 项。本地项目'+(b.count===a.count?'持平':'减少')+'，不能据占比推断需求增长。',
    '逐项核对其他地区是否漏批、改名或撤单，并检查该地区的预算与成交进度。')
  if(!largerShare&&b.count>a.count)return answer('volume',
    '项目数增加，地区占比没有提高。','核对全盘是否新增渠道或扩大统计范围，再抽查该地区的成交进度。')
  if(!largerShare)return answer('other',
    '项目数和占比没有同时上升。','核对流失与转化记录，暂不据此调整投入。')
  if(a.untagged||b.untagged)return answer('channelUnknown',
    '两项均上升，但部分渠道无法核实。','先补齐该地区的渠道标签，查清哪些项目来自展会。')
  if(b.organic<=a.organic)return answer('channel',
    '扣除标明来自展会的项目后没有增加。','核对展会批次、重复报名与后续成交，先判断活动效果。')
  const {largestGain,reason,next}=clientInfluence(prev,now)
  if(reason)return {...answer('concentrated',reason,next),largestGain}
  return {...answer('increase',
    '明确非展会项目也增加，剔除任何一家客户后仍有增量。仅代表本批询盘变化。',
    '抽查不同客户的采购预算、阶段和成交记录，核实是否真有新增需求。'),largestGain}
}

const order:CrmRegion['state'][]=['denominator','channel','concentrated','channelUnknown','increase','volume','hold','missing','other']
export const notable=(item:CrmRegion)=>!['hold','missing','other'].includes(item.state)

export function compareRegions(pool:Pool):CrmRegional|undefined{
  const groups=new Map<string,{label:string;prev:Enquiry[];now:Enquiry[]}>()
  for(const which of ['previous','current'] as const){
    for(const r of pool[which]){
      if(!knownRegion(r.region))continue
      const label=key(r.region)
      const group=groups.get(label)??{label:r.region,prev:[],now:[]}
      if(which==='previous')group.prev.push(r)
      else group.now.push(r)
      groups.set(label,group)
    }
  }
  const requested=pool.requested?.trim()
  if(requested){
    const g=groups.get(key(requested))
    const item=compare(requested,g?.prev??[],g?.now??[],pool)
    return {requested,items:[item],total:1,notable:Number(notable(item))}
  }
  if(groups.size<2)return
  const items=[...groups.values()].map(g=>compare(g.label,g.prev,g.now,pool))
  items.sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state)||key(a.region).localeCompare(key(b.region),'zh-CN'))
  return {items:items.slice(0,12),total:items.length,notable:items.filter(notable).length}
}

// A reassessment must survive reordering the export, but not a changed
// territory, completeness claim, diagnosis or count. Never hash row numbers.
export function regionKey(regional?:CrmRegional){
  const numbers=(p:CrmRegionPeriod)=>[p.count,p.total,p.clients,p.organic,p.untagged]
  return regional&&[regional.total,regional.notable,regional.items.filter(i=>regional.requested||notable(i)).map(i=>
    [key(i.region),i.state,numbers(i.previous),numbers(i.current),i.largestGain,i.state==='hold'||i.state==='concentrated'?i.reason:undefined])]
}
