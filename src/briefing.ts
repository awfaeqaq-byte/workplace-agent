import type {BriefRound,BriefSubject,BriefTopic} from '../shared/today.ts'

export const roundNames:Record<BriefRound['decision'],string>={
  due:'到期复核',notice:'新提醒',quiet:'静默复查',initial:'首次核对',record:'已核对'
}
const hints:Record<BriefTopic,string>={
  due:'核查约定时间和办结凭证。',
  bidCandidate:'当时查到候选公示，还需核对正式公告。',
  bidResult:'查到结果公告，请复核主体、标段和最新更正。',
  bidHold:'先核对公告状态及更正记录，再使用原结论。',
  policyDraft:'核对原文的发布阶段和生效日期。',
  policyHold:'确认最新有效版本后，再比对内部条款。',
  policy:'查看原文与内部条款的逐条比对。',
  crm:'核对去重后的项目数、总量和渠道变化。',
  quoteConflict:'存在不同报价，请先确认适用版本。',
  equipment:'按产线查看每台设备的运行偏离和资料缺口。',
  estimate:'核对换新试算中的报价、残值和月度成本。',
  gap:'换新依据还不完整，请先核对缺项。',
  signal:'查看偏离基线的指标和对应记录。',
  recovered:'部分指标已恢复，待办仍需凭证核实。',
  recheck:'本轮重新评估了原判断，请核对变更依据。',
  web:'核对公开来源和原文中的适用范围。'
}
export function briefHint(row:BriefRow){
  if(row.state==='failed')return row.latest?'最近一次未完成。下方保留的是早前结果。':'请查看失败原因和下一次复查安排。'
  if(!row.latest)return row.state==='busy'?'等待本轮完成。':'请查看下次复查时间和资料状态。'
  if(row.latest.limited)return '先检查本轮的资料限制，确认缺失来源或字段。'
  const round=row.notice??row.latest
  const description=round.topic?hints[round.topic]:row.area==='studio'?(
    round.decision==='due'?'已到约定复核时间，请查看最新计算。':round.changed?'对照输入版本，核对计算变化。':''
  ):round.changed?'请对照这轮记录的来源变化。':''
  return description
}
export function briefRows(items:BriefSubject[]){
  const rows=items.map(item=>{
    const latest=item.rounds[0] as BriefRound|undefined
    const notice=item.rounds.find(r=>r.decision==='notice'||r.decision==='due')
    const limited=item.rounds.filter(r=>r.limited).length
    const changes=item.rounds.filter(r=>r.changed).length
    const quiet=item.rounds.filter(r=>r.decision==='quiet').length
    const issue=item.state==='failed'||!!latest?.limited
    // A later silent run neither clears a past notice nor proves an
    // outstanding issue has been resolved.
    const rank=item.state==='failed'?0:issue?1:notice?2:changes||limited?3:
      !latest?6:quiet===item.rounds.length?5:4
    return {...item,latest,notice,limited,changes,quiet,issue,rank}
  })
  const stamp=(row:typeof rows[number])=>(row.issue?row.latest:row.notice??row.latest)?.at??''
  return rows.sort((a,b)=>a.rank-b.rank||stamp(b).localeCompare(stamp(a))||a.id.localeCompare(b.id))
}
export type BriefRow=ReturnType<typeof briefRows>[number]
export function briefLabel(row:BriefRow){
  if(row.state==='failed')return '最近检查未完成'
  if(row.latest?.limited)return '最新资料需核实'
  if(row.notice?.decision==='due')return row.notice===row.latest?'到期复核':'曾到期复核'
  if(row.notice)return row.notice===row.latest?'最新一轮有提醒':'曾有提醒'
  if(row.changes)return '记录有变化'
  if(row.limited)return '此前有资料需核实'
  if(!row.latest)return row.state==='busy'?'正在处理中':'暂无本期记录'
  if(row.quiet===row.rounds.length)return '均为静默复查'
  if(row.rounds.length===1)return roundNames[row.latest.decision]
  return '已核对'
}
export function briefTotals(rows:BriefRow[]){
  const rounds=rows.reduce((n,r)=>n+r.rounds.length,0)
  const quiet=rows.reduce((n,r)=>n+r.quiet,0)
  const notified=rows.filter(r=>r.notice).length
  const issues=rows.filter(r=>r.issue).length
  const checked=rows.filter(r=>r.latest).length
  return {rounds,quiet,notified,issues,checked,empty:rows.length-checked}
}
