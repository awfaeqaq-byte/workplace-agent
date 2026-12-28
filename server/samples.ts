import { defaultSettings, T, type Evidence, type Scenario, type Settings, type SalesView } from '../shared/sales.ts'
import type { Task } from './sales.ts'
import {salesCatalog} from './sales-evidence.ts'

// These coordinates belong to the synthetic connector, not the decision rules.
export const salesAccount={
  customer:'远川设备',signer:'林岚',ownerId:'lin',
  noticeId:'N8',customerId:'C17',inquiryId:'Q17'
} as const
export const salesRefs=[salesAccount.noticeId,salesAccount.customerId,salesAccount.inquiryId] as const

export function configure(mode:Scenario,override?:Settings) {
  const cfg = {...defaultSettings}
  if(mode==='custom' && override) return {...override}
  if(mode==='namesake') cfg.subject='ORG-9'
  if(mode==='missing') cfg.subject=''
  if(mode==='wrong') cfg.product='订书机'
  if(mode==='noDraft') cfg.canDraft=false
  if(mode==='timer'||mode==='corrected') cfg.callback=false
  return cfg
}
export const notices=[
  {id:'N6',age:12,kind:'expansion',name:'远川设备',title:'一号线历史扩建项目'},
  {id:'N7',age:2,kind:'hiring',name:'远川设备',title:'远川设备招聘技术人员'},
  {id:'N8',age:1,kind:'expansion',name:'远川设备',title:'远川设备拟扩建二号线'},
  {id:'N9',age:0,kind:'expansion',name:'海星制造',title:'海星制造三号线扩建公告'},
]
// Watch and opportunity are intentionally separate. A missing roster leaves the
// notice pending even though the source revision is already known.
export function scanFeed(task:Task): SalesView['watch']{
  const roster=task.body.scenario!=='roster' || task.sim_min>=T.poll
  const candidates=roster?[{name:'远川设备',owner:'lin',id:'C17'}]:[]
  return notices.map(n=>{
    const matches=candidates.filter(c=>c.name===n.name && c.owner==='lin')
    const decision=n.age>7?'已过回看期': n.kind!=='expansion'?'无扩建依据': !roster?'等待名册':
      matches.length===1?'核对候选 C17':matches.length?'匹配不唯一':'不在本人范围'
    return {id:n.id,description:n.id==='N8' && task.body.noticeVersion>1?'远川设备调整为四号线扩建':n.title,decision}
  })
}

export function sourceData(task:Task,id:string):Evidence|undefined {
  const b=task.body, now=task.sim_min
  if(!b.access.canRead||!b.access.active) return
  const matched=b.watch.some(row=>row.id==='N8' && ['核对候选 C17','等待名册'].includes(row.decision))
  if(id==='N8' && matched){
    const next=b.noticeVersion>1
    const title=next?'远川设备调整为四号线扩建':'远川设备拟扩建二号线'
    return {id,source:'项目动态',version:b.noticeVersion,title,subject:'ORG-7',project:next?'L4':'L2',
      at:next?b.revisedAt!: -14*60,line:2,quote:`远川设备（ORG-7）拟扩建${next?'四':'二'}号线。项目进入规划阶段，暂未公布采购清单。`,confirmed:true}
  }
  if(b.scenario==='roster' && now<T.poll) return
  const subject=b.config.subject
  if(id==='C17') return {id,title:'远川设备 · 林岚负责',version:1,source:'客户档案',subject,line:1,
    at:b.scenario==='roster'?T.poll:8*60,quote:`远川设备（${subject||'主体编号待补'}），客户编号 C17，销售经办人林岚。`,confirmed:!!subject}
  if(id!=='Q17' || now<T.poll || !b.config.available || !subject || subject!=='ORG-7') return
  const {project,material}=b.config
  const product=b.scenario==='corrected' && now<T.due?'订书机':b.config.product
  const name=Object.hasOwn(salesCatalog,project)?salesCatalog[project].label:'其他项目'
  const title=product==='订书机'?'办公室订书机':name+product
  const fixed=b.scenario==='corrected' && now>=T.due
  return {id,title,version:fixed?2:1,source:'历史询价',subject,project,material,product,line:3,
    at:fixed?T.due:T.poll,quote:`客户 C17（${subject}）曾就${title}询价，项目 ${project}，物料编码 ${material}。`,confirmed:true}
}
