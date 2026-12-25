import { z } from 'zod'
import { permitted } from '../upstream/radar/review.ts'
import { fail } from '../store.ts'

// H8 uses the voting idea from nanoMuse, 85b5b789, public_sources.py _related.
// No Python code or external data is imported. The office scope is applied before counting.
const topics = {
  cold: {label:'冷链仓储', query:'冷链仓储 扩建 招标', product:'温控系统', notice:'CL-227'},
  solar:{label:'光伏制造', query:'光伏制造 扩建 招标', product:'输送机', notice:'PV-108'},
} as const
type Topic = keyof typeof topics
export type Opportunity = {
  id:string; confirmed:boolean; confirmedAt:number; region:'east'|'west'
  industry:Topic|'other'; confidence:number
}
export const snapshot = Date.parse('2026-12-22T09:00:00+08:00')
const day = 86_400_000
const sampleNames = z.enum(['base','extra','small','eleven','solar','uncertain'])
const sourceNames = z.enum(['valid','correction','budget','timeout','refused','tracked','unmatched','closed'])
const scopeNames = z.enum(['expand','internal','noLocal','create','expired','revoked'])
type Sample = z.infer<typeof sampleNames>
type Mode = z.infer<typeof sourceNames>
type Scope = z.infer<typeof scopeNames>

export function fixtures(sample: Sample): Opportunity[] {
  const groups:Record<Sample,string> = {
    base:'ccc--', extra:'ccc---', small:'ccc-', eleven:'ccccc-----c', solar:'sss--', uncertain:'cc?--',
  }
  const rows:Opportunity[]=Array.from(groups[sample],(letter,index)=>({
    id:'OP-'+(65-index), confirmed:true, region:'east', confirmedAt:snapshot-(index*4+1)*day,
    industry:letter==='s'?'solar':letter==='-'?'other':'cold', confidence:letter==='?'?0.35:0.96,
  }))
  return [
    {...rows[0],confirmedAt:snapshot-day*34},
    {...rows[0],id:'OP-01',confirmedAt:snapshot-day*94},
    {...rows[0],id:'OP-02',confirmed:false},
    {...rows[0],id:'OP-03',region:'west'},
    ...rows.reverse(),
  ]
}

export function inferTopic(rows:readonly Opportunity[],now:number) {
  const unique = new Map<string,Opportunity>()
  const candidates=rows.filter(row=>row.region==='east' && row.confirmed && row.id.trim() &&
    Number.isFinite(row.confirmedAt) && row.confirmedAt>=now-day*90 && row.confirmedAt<=now)
  candidates.sort((a,b)=>b.confirmedAt-a.confirmedAt || a.id.localeCompare(b.id))
  for (const r of candidates) if (!unique.has(r.id)) unique.set(r.id,r)
  const votes:Record<Topic,number>={cold:0,solar:0}
  const selected = [...unique.values()].slice(0,10).map(r=>{
    const tagged = r.industry!=='other' && Object.hasOwn(topics,r.industry) && r.confidence>=0.8 && r.confidence<=1
    const topic = tagged && r.industry!=='other' ? r.industry : null
    if (topic) votes[topic]++
    return {id:r.id,day:new Date(r.confirmedAt+8*3_600_000).toISOString().slice(0,10),topic,
      label:topic ? topics[topic].label : r.industry==='other'?'其他':'待核行业'}
  })
  const max = Math.max(votes.cold,votes.solar)
  const winner:Topic|null = votes.cold===votes.solar ? null : votes.cold>votes.solar?'cold':'solar'
  const n=selected.length
  const enough = n>=5 && winner!==null && max>=3 && max*100>=60*n
  const candidate=winner?topics[winner].label:'无唯一方向'
  const message = n<5 ? '样本不足五笔，继续积累。' : !winner ? '没有唯一领先行业。' :
    max<3 ? '同一行业少于三笔。' : !enough ? '行业占比不足 60%，暂缓拓展。' : `建议短期关注${candidate}。`
  return { selected, winner, candidate, votes:max, total:n, pct:n?+(100*max/n).toFixed(1):null,
    enough, message, duplicates:candidates.length-unique.size, omitted:Math.max(0,unique.size-n) }
}

export function publicQuery(topic: Topic) {
  if (!Object.hasOwn(topics,topic)) fail(400,'未批准的行业')
  return {words:topics[topic].query}
}
type AuditLine = {scope:'公开'|'内网';verb:'find'|'read'|'check';title:string;detail:string;locator:string;seconds:number}
type Outcome = 'ready'|'hold'|'waiting'|'excluded'|'revoked'|'review'|'task'|'withdrawn'
type Notice = {id:string;version:number;excerpt:string;deadline:string}
export type Round = {
  mode:Mode; outcome:Outcome; title:string; detail:string; seconds:number; reads:AuditLine[]
  query:{words:string}|null; publications:Notice[]; focus:Topic|null; reposts:number; originals:number
  missing:string|null; taskId:string|null
}
export type State = {
  sample:Sample; scope:Scope; rows:Opportunity[]; source:Mode; rounds:Round[]
  expiresAt:number; now:number; stopped:boolean
}

export function initial():State {
  return {sample:'base',scope:'expand',rows:fixtures('base'),source:'valid',rounds:[],
    expiresAt:snapshot+30*day,now:snapshot,stopped:false}
}
const allowed = (actor:string)=>actor==='director' || actor==='zhou'
const active = (s:State)=> !s.stopped && s.scope!=='expired' && s.scope!=='revoked' && s.now<s.expiresAt
const canQuery = (s:State)=>active(s) && s.scope!=='internal'
const canReadLocal = (s:State)=>canQuery(s) && s.scope!=='noLocal'
const canWrite = (s:State)=>active(s) && s.scope==='create'
const fresh = (mode:Mode):Round=>({
  mode, outcome:'ready',title:'等待核查',detail:'',seconds:0,reads:[],query:null,focus:null,
  publications:[],reposts:0,originals:0,missing:null,taskId:null,
})
const finish = (r:Round,outcome:Outcome,title:string,detail:string):Round=>({...r,outcome,title,detail})
const stop = (s:State):Round=>finish(fresh('valid'),'revoked',s.scope==='expired'?'委托已到期':'已撤销委托','已停止外查和投递。重新开展需要一份新的委托。')

function investigate(s:State, resume=false):Round {
  if(!active(s)) return stop(s)
  const r=fresh(s.source)
  const summary=inferTopic(s.rows,s.now)
  if(!summary.enough || !summary.winner) return finish(r,'hold','暂缓扩大搜索',summary.message)
  if(!canQuery(s)) return finish(r,'hold','仅保留内部建议','可以做内部归类，未获行业拓展权限。未向外部检索服务发出请求。')
  r.focus=summary.winner
  const topic=topics[r.focus]
  const prior=s.rounds.at(-1)
  const path='https://tenders.example.invalid/'+topic.notice
  const pending=()=>{
    r.missing=path
    return finish(r,'waiting','暂停本轮，等待发布方原文','转载不能证明采购需求。已保存查过的地址，下轮从发布方原文继续。')
  }
  // Queries below operate on fixtures only. No network or CRM client is instantiated.
  function read(scope:AuditLine['scope'],verb:AuditLine['verb'],title:string,detail:string,locator:string,seconds:number) {
    if(!permitted(verb,'read') || !(scope==='公开'?canQuery(s):canReadLocal(s))) fail(403,'当前委托不能执行此项查询')
    if(r.reads.length>=4 || r.seconds>=60) return false
    const cost = Math.min(seconds,60-r.seconds)
    r.reads.push({scope,verb,title,detail,locator,seconds:cost})
    r.seconds+=cost
    return r.seconds<60
  }
  if(resume) {
    if(!prior || prior.outcome!=='waiting' || prior.missing!==path || prior.focus!==r.focus) fail(409,'没有可继续的调查')
    r.reposts=prior.reposts
    r.originals=prior.originals
  } else {
    const mentions=[1,2,3].map(id=>({site:'M'+id,sourceId:topic.notice}))
    r.query=publicQuery(r.focus)
    r.reposts=mentions.length
    r.originals=new Set(mentions.map(m=>m.sourceId)).size
    read('公开','find','合并重复报道',`${r.reposts} 份转载指向 ${r.originals} 个公告编号，尚未确认需求。`,r.query.words,8)
    if(s.source==='budget' || s.source==='timeout') {
      if(!read('公开','read','核对发布方','未读到公告正文。',path,s.source==='timeout'?55:13)) return pending()
      read('公开','check','查询公告索引','索引仅列标题和编号。',path+'/index',8)
      read('公开','read','核对原始附件','附件尚未发布。',path+'/attachment',12)
      return pending()
    }
  }
  const original:Notice={id:topic.notice,version:1,excerpt:`扩建项目采购${topic.product}，以正式公告及更正为准。`,
    deadline:s.source==='closed'?'2026-12-21T17:00:00+08:00':'2026-12-29T17:00:00+08:00'}
  if(!read('公开','read','查验原文',original.excerpt,path,11)) return pending()
  r.publications.push(original)
  const corrected=s.source==='correction'
  const updated={...original,version:2,excerpt:`删除${topic.product}标段，其余内容不变。`}
  if(!read('公开','check','核对更正与期限',corrected ? updated.excerpt : `暂无更正，截止 ${original.deadline.slice(0,10)}。`,path+'/changes',9)) return pending()
  if(corrected) {
    r.publications.push(updated)
    return finish(r,'withdrawn','更正已删除相关标段','保留两个公告版本，停止跟进。转载中仍保留的旧品目不能作为依据。')
  }
  if(Date.parse(original.deadline)<=s.now) return finish(r,'excluded','招标已经截止','本次不再检索内网客户信息。')
  if(!canReadLocal(s)) return finish(r,'hold','缺少内网核验权限','公开原文已核实，产品与客户状态仍待有权人员核验。')
  const matched=s.source!=='unmatched'
  const crm={refused:s.source==='refused',tracked:s.source==='tracked'}
  const detail=!matched?'产品不在目录范围。':crm.refused?'存在拒联标记。':crm.tracked?'销售已在跟进。':`${topic.product}匹配，未跟进，无拒联标记。`
  if(!read('内网','check','核对产品和跟进状态',detail,'目录与 CRM 联合只读接口',7)) return pending()
  if(!matched || crm.refused || crm.tracked) return finish(r,'excluded','排除这条线索',detail+'不新增跟进任务，不联系客户。')
  return finish(r,'review','发现一条待核线索',`${topic.notice} 第 1 版含${topic.product}，在产品范围内。交给销售判断是否值得跟进。`)
}

const command=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('sample'),sample:sampleNames}),
  z.strictObject({op:z.literal('source'),source:sourceNames}),
  z.strictObject({op:z.literal('scope'),scope:scopeNames}),
  z.strictObject({op:z.literal('edit'),id:z.string().regex(/^OP-\d+$/),industry:z.enum(['cold','solar','other'])}),
  z.strictObject({op:z.literal('run')}),
  z.strictObject({op:z.literal('resume')}),
  z.strictObject({op:z.literal('correct')}),
  z.strictObject({op:z.literal('create')}),
  z.strictObject({op:z.literal('stop')}),
])
export function apply(s:State,cmd:Record<string,unknown>,actor:string):State {
  if(!allowed(actor)) fail(403)
  const request=command.safeParse(cmd)
  if(!request.success) fail(400,'请检查场景和操作')
  const c=request.data
  if(c.op==='stop') return {...s,stopped:true,scope:'revoked'}
  if(!active(s)) fail(409,'旧委托已停止，请由演示员重置后重新演练')
  if(actor!=='director' && !['run','resume','create'].includes(c.op)) fail(403,'只有演示员可变更模拟材料或权限')
  const last=s.rounds.at(-1)
  switch(c.op) {
    case 'sample':return {...s,sample:c.sample,rows:fixtures(c.sample),rounds:[]}
    case 'source':return s.source===c.source?s:{...s,source:c.source,rounds:[]}
    case 'scope':return s.scope===c.scope?s:{
      ...s,scope:c.scope,now:c.scope==='expired'?s.expiresAt:s.now,stopped:['expired','revoked'].includes(c.scope),
      rounds:canReadLocal(s) && ['expand','create'].includes(c.scope) ? s.rounds : [],
    }
    case 'edit': {
      if(!inferTopic(s.rows,s.now).selected.some(r=>r.id===c.id)) fail(403,'只能调整已入选的样本')
      return {...s,rounds:[],rows:s.rows.map(row=>row.id===c.id?{...row,industry:c.industry,confidence:1}:row)}
    }
    case 'run':
      // Polling the same unchanged source cannot create another lead.
      if(last) return s
      return {...s,rounds:[investigate(s)]}
    case 'resume':
      if(last?.outcome!=='waiting') fail(409,'当前没有待补的原文')
      return {...s,rounds:[...s.rounds,investigate(s,true)]}
    case 'correct': {
      if(last?.outcome==='withdrawn') return s
      if(!last || !last.focus || !['review','task'].includes(last.outcome) || !canQuery(s)) fail(409,'暂无可更正的有效线索')
      const base=last.publications[0]
      const r=fresh('correction')
      const note=`删除${topics[last.focus].product}标段，其余内容不变。`
      if(!permitted('check','read')) fail(403)
      r.reads.push({scope:'公开',verb:'check',title:'收到发布方更正',detail:note,locator:`https://tenders.example.invalid/${base.id}/changes`,seconds:5})
      r.seconds=5
      r.focus=last.focus
      r.publications=[base,{...base,version:2,excerpt:note}]
      return {...s,source:'correction',rounds:[...s.rounds,finish(r,'withdrawn','已撤回待核线索',note+(last.taskId?'原任务已失效。':'旧建议已失效。'))]}
    }
    case 'create':
      if(!canWrite(s)) fail(403,'没有模拟 CRM 写入许可')
      if(last?.outcome==='task') return s
      if(!last || last.outcome!=='review' || last.publications.length!==1 || Date.parse(last.publications[0].deadline)<=s.now)
        fail(409,'没有可写入的有效线索')
      return {...s,rounds:[...s.rounds.slice(0,-1),{
        ...last,taskId:'FOLLOW-'+last.publications[0].id+'-1',outcome:'task',title:'已登记模拟跟进任务',detail:'销售负责后续核实。未联系客户。',
      }]}
  }
}
export function view(s:State,actor:string) {
  if(!allowed(actor)) return null
  const live=active(s)
  const summary=live?inferTopic(s.rows,s.now):null
  const baseline=live?inferTopic(fixtures(s.sample),s.now).selected:[]
  const adjusted=Boolean(summary?.selected.some((r,i)=>r.id!==baseline[i]?.id || r.label!==baseline[i]?.label))
  const result=live?s.rounds.at(-1)??null:stop(s)
  const current=result?{
    outcome:result.outcome,title:result.title,detail:result.detail,reads:result.reads,seconds:result.seconds,
    missing:result.missing,publications:result.publications,taskId:result.taskId,
  }:null
  const rounds=live?s.rounds:[]
  return {
    live, summary, current, adjusted, sample:live?s.sample:null, source:live && actor==='director'?s.source:null, scope:s.scope, director:actor==='director',
    canCreate:canWrite(s) && current?.outcome==='review',
    words:live && canQuery(s) && summary?.enough && summary.winner ? publicQuery(summary.winner).words:null,
    rounds:rounds.map((r,i)=>({number:i+1,seconds:r.seconds,reads:r.reads,query:r.query,archived:i<rounds.length-1})),
    expires:new Date(s.expiresAt+8*3_600_000).toISOString().slice(0,10),
  }
}
export type DiscoveryView = NonNullable<ReturnType<typeof view>>
