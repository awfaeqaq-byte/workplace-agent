import {people,type Actor} from './flows.ts'

// These two identities have no grant for business text in the local workbench.
export const correspondents=(Object.keys(people) as Actor[]).filter(a=>a!=='guest'&&a!=='status')
export const handoffLabels={
  preview:'待确认',pending:'待受理',accepted:'核查中',answered:'已答复',
  declined:'已拒绝',withdrawn:'已撤回',sealed:'已收回答复'
} as const
export type HandoffStatus=keyof typeof handoffLabels

// A check is advice for the originating role only. The appointment, ticket
// and response have independent lifetimes. Never embed raw notes in a check.
export const replyChecks={
  delivery:'分批交付与变更交期需要分开核实。请对照原合同截止日和双方书面变更。',
  credit:'原材料与答复提到的天数不同。请核对客户、起算日和正式账期审批。',
  authorization:'请核对适用的书面确认、签署记录和审批凭证，不能仅凭这份意见认定已获批准。',
  quote:'请核对同型号报价、有效期、安装和维保费用，再确认换新试算。',
  missing:'答复仍有待确认的条件。请补齐原始凭证，再判断能否继续办理。',
  verify:'请对照原问题和当前依据核实答复，保留办结凭证。'
} as const
export type ReplyReview=
  | {state:'pending'|'checking'|'paused'|'stale'|'blocked'|'mismatch'}
  | {state:'failed';at:string}
  // 'at' records the completed check. 'runAt' points to the exact owner's
  // investigation it used, which may be much older. Legacy checks lack it.
  | {state:'done';mode:'local'|'snapshot'|'merged';at:string;check:keyof typeof replyChecks;
      runAt?:string;basisUnavailable?:'paused'|'missing'}
export type Ticket={
  automatic?:true
  job?:string // Sent items only. Never reveal a source identifier to a recipient.
  review?:ReplyReview
  id:string;rev:number;sender:Actor;recipient:Actor;status:HandoffStatus
  question:string;excerpt:string;reply:string;expires:string;updated:string
}
export type HandoffOffer={id:string;owner:Actor;asker:Actor;question:string;expires:string;reply?:string;progressJob?:string}
export type HandoffState={
  offers?:HandoffOffer[]
  progressJobs?:string[]
  recipients:Actor[]
  team:boolean
  tickets:Ticket[]
  jobs:{id:string;rev:number;goal:string;hasNotes:boolean;topics:HandoffTopic[]}[]
  preview?:Ticket
  draft?:{goal:string;notes:string}
}
type Stamp={id:string;rev:number}
export type QuestionSelection=HandoffState&{
  links:Pick<Ticket,'id'|'recipient'|'status'|'expires'>[]
}
export type HandoffCommand=
  | {op:'offer';asker:Actor;question:string;reply?:string;progress?:Stamp;confirmed:true}
  | {op:'unlist';id:string}
  | {op:'preview';job:string;revision:number;recipient:Actor;question:string;excerpt:string;hours:number;offer?:string}
  | Stamp & {op:'send';confirmed:true}
  | Stamp & {op:'reply';confirmed:true;reply:string}
  | Stamp & {op:'accept'|'release'|'decline'|'withdraw'|'retract'}
  | Stamp & {op:'draft';personalJob?:string}

// Static copy only. Never interpolate titles, figures, identifiers or quoted
// phrases from a private investigation into a cross-role question.
const templates={
  crm:{
    buyer:'请核对公开招标的有效版本、交付条件和所需资质，是否已有更正？',
    finance:'请核实历史询盘与本期订单的统计口径，扣除活动引流后转化情况如何？',
    legal:'请核对公告主体、项目编号、截止日期及更正依据，能否按现有授权跟进？',
    business:'请核对客户主档、询盘来源和项目范围，是否需要先确认规格与交期？',
    lead:'请确认两期询盘的覆盖范围及来源，按客户去重后是否值得抽查？'
  },
  policy:{
    buyer:'请核对采购流程和供应商资料是否受新要求影响，需要哪些执行凭证？',
    finance:'请核查费用明细、合计金额和告知时点，保留版本及测试记录。',
    legal:'请核实政策正式版本、适用范围、生效日期和例外，核对内部制度是否需要修订。',
    business:'请按业务环节核实当前页面或流程，分别保留测试记录、上线版本和复验结果。',
    lead:'请确认哪些制度和产品受影响、由谁核查，以及修订和上线分别需要哪些凭证。'
  },
  replacement:{
    buyer:'能否核实同规格新机的报价有效期，以及是否包含安装、调试和维保？',
    finance:'旧机可变现残值和切换成本是否已核实，能否据此比较换新与继续使用的净支出？',
    legal:'请核对设备换新时的验收标准、质保责任和旧机处置限制。',
    business:'更换设备需要多长的交付缓冲，哪些客户承诺需要重新确认？',
    lead:'换新和继续使用的比较还缺哪些依据，是否需要先做小范围试用？'
  },
  downtime:{
    buyer:'停机是否涉及备件缺货或维修延迟，能否核实备件到货时间和替代方案？',
    finance:'请核实非计划停机损失的计算口径，是否扣除了可补产的部分？',
    legal:'故障停机是否在维保责任范围内，主张赔付需要保留哪些凭证？',
    business:'请区分计划检修和故障停机，核实补产后能否按期交付。',
    lead:'能否按检修工单核实停机原因，并明确恢复生产的责任人和验收条件？'
  },
  margin:{
    buyer:'请核查同规格采购报价是否包含税费和运费，是否存在可替代供应渠道？',
    finance:'请核对毛利测算中的收入与成本是否属于同一期间，折让和退货是否已计入？',
    legal:'价格调整、返点或退货条款是否改变实际结算金额？',
    business:'请核实成交折扣、退货和产品组合变化对毛利的影响。',
    lead:'毛利变化主要来自售价、成本还是产品组合，需要优先复核哪一项？'
  },
  inventory:{
    buyer:'请核查可用库存是否扣除预留和冻结数量，并确认下一批补货何时可用。',
    finance:'请核对账面库存与盘点记录，是否有尚未入账的收发或报损？',
    legal:'库存不足时能否分批交付，调整交期是否需要客户书面同意？',
    business:'扣除已承诺订单后，现有库存能否满足交期，是否需要与客户确认分批交付？',
    lead:'请核实库存缺口与补货时间，哪些订单需要优先保障？'
  },
  meeting:{
    buyer:'会上涉及的采购安排是否得到供应方确认，交期和验收条件还有哪些缺口？',
    finance:'会议提出的支出是否有已批准的预算，付款前还需哪些凭证？',
    legal:'请区分会议讨论意见和已生效承诺，哪些事项仍需书面确认？',
    business:'请确认会议待办的责任人、约定期限和可用于结案的凭证。',
    lead:'会议待办的责任归属和完成标准是否明确，哪些事项还需要协调？'
  },
  credit:{
    buyer:'上下游账期是否匹配，供应商付款安排有无可协商空间？',
    finance:'结合近期回款与现行授信规则，可建议的账期范围是什么，是否需要额外审批？',
    legal:'调整账期是否需要签署补充协议，逾期责任和付款起算条件是否明确？',
    business:'请核实客户希望调整账期的原因和可以接受的付款节点。',
    lead:'账期调整是否超出当前授权范围，需要由哪个岗位审批？'
  },
  quality:{
    buyer:'请核查来料批次或供应渠道是否变化，能否取得对应的检验记录？',
    finance:'请核实报废和返工成本是否分别记录，有无重复计入？',
    legal:'请核对质量验收条款和异议期限，哪些检验凭证需要留存？',
    business:'请核对抽检批次、样本量和合格标准是否一致，交付前是否需要复检？',
    lead:'请确认异常批次的复检安排、处置责任人和放行标准。'
  },
  general:{
    buyer:'请核对供应方的交期、报价条件和仍需确认的交付风险。',
    finance:'请核对相关收支的计算口径和审批状态，还缺哪些核查凭证？',
    legal:'请核对适用条款与现行义务，哪些事项仍需取得书面授权？',
    business:'请核查客户已确认的需求与尚未兑现的承诺，下一步需要谁确认？',
    lead:'请核实当前责任人、处理期限和完成标准，指出仍缺少的依据。'
  }
}
export type HandoffTopic=keyof typeof templates
export function handoffQuestions(topics:HandoffTopic[],recipient:Actor){
  if(!correspondents.some(a=>a===recipient))return []
  const role=['lin','chen','zhou','head'].includes(recipient)?'business':
    recipient==='buyer'||recipient==='finance'||recipient==='legal'?recipient:'lead'
  // Do not discard a purchase signal behind two production anomalies.
  // Role-specific ordering happens on the sender's side, before preview.
  const first:HandoffTopic[]=role==='buyer'?['replacement','inventory']:
    role==='finance'?['replacement','margin','credit']:role==='legal'?['policy','credit','meeting','quality']:[]
  const order=(t:HandoffTopic)=>first.includes(t)?first.indexOf(t):first.length
  const choices=[...new Set(topics.length?topics:['general' as const])]
  return choices.sort((a,b)=>order(a)-order(b)).slice(0,2).map(topic=>templates[topic][role])
}
export function appendQuestion(current:string,suggestion:string){
  const combined=current+(current&&!current.endsWith('\n')?'\n':'')+suggestion
  return current.includes(suggestion)||combined.length>260?current:combined
}
