// Nexus-Implementation-v0.14.html · script L105–236 · extracted without DOM code
const meetingId = '远川交付评审会-20261221'
const version = '远川供货合同-v3'
const shareable = '合同约定本周五前交齐，第二批改至下周一还需双方确认变更。'
const clause = '可分两批交付。全部货物须在本周五 17:00 前交付。'
const closedAt = '2026-12-21T10:15:00+08:00'
const checkAt = '2026-12-22T13:30:00+08:00'

function meetingScenario() {
  return {
    id: meetingId, consent: true,
    sales: { owner: '林岚', invited: true, tasks: true, receive: true, draft: true },
    legal: { owner: '许宁', invited: true, tasks: true, readContract: true, disclose: true, remind: true },
    contract: { version, article6: clause },
    review: null,
    lines: [
      ['10:03', '林岚', '客户想把第二批挪到下周一，能行吗？'],
      ['10:06', '许宁', '我来核对合同，明天下午三点前给林岚意见。'],
      ['10:09', '许宁', '更正一下，明天下午两点前给。'],
      ['10:10', '林岚', '收到意见后我来回客户，先别往外发。']
    ].map(([at, speaker, text], n) => ({ meetingId, id: 'T' + (n + 1), at, speaker, text }))
  }
}

// 模拟由审核系统签发的核准结果。聊天和转写均不能产生这条记录。
function approval() {
  return { meetingId, version, by: '许宁', to: '林岚', signed: true, result: '需确认变更', summary: shareable }
}

// Harness 只识别本案例的固定句式。按原发言顺序处理同一场会议的最终转写。
function extract(lines) {
  const relevant = lines.filter(line => line.meetingId === meetingId)
  const unique = new Map(relevant.map(line => [line.id, line]))
  let task, waiting = false, unclear = false
  const seenHours = { 三: '15', 两: '14' }
  for (const line of [...unique.values()].sort((a, b) => a.at.localeCompare(b.at))) {
    const { speaker, text, id } = line
    const promise = /^我来核对合同，明天下午([三两])点前给林岚意见。$/u.exec(text)
    const change = /^更正一下，明天下午([三两])点前给。$/u.exec(text)
    if (promise && speaker === '许宁') {
      task = { id: meetingId + '/合同核查', owner: speaker, evidence: [id] }
    } else if (change && task?.owner === speaker) {
      task.evidence.push(id)
    } else {
      if (speaker === '林岚' && text === '收到意见后我来回客户，先别往外发。') waiting = true
      else if (/合同.*(?:谁有空|谁来|帮忙|看一下)/u.test(text) || (change && !task)) unclear = true
      continue
    }
    task.due = '2026-12-22T' + seenHours[(promise ?? change)[1]] + ':00:00+08:00'
  }
  return { task, waiting, unclear: unclear && !task }
}

// 同一输入对象复用本次会议状态。文件适配器另外保存快照以跨进程恢复。
const meetingStates = new WeakMap()
function identity(input) {
  return { meetingId: input.id, salesOwner: input.sales?.owner, legalOwner: input.legal?.owner }
}
function sameIdentity(a, b) {
  return a?.meetingId === b.meetingId && a?.salesOwner === b.salesOwner && a?.legalOwner === b.legalOwner
}
function stateFor(input, restored) {
  const scope = identity(input)
  if (restored !== undefined && (restored?.format !== 1 || !sameIdentity(restored.scope, scope) ||
      !Array.isArray(restored.stopped) || !restored.stopped.every(x => ['sales','legal'].includes(x)) ||
      !Array.isArray(restored.reminders) || !restored.reminders.every(x => typeof x === 'string'))) {
    throw new Error('会议存档与当前参与者不一致')
  }
  let state = meetingStates.get(input)
  if (!state) {
    state = restored ? structuredClone(restored) : { format: 1, scope, stopped: [], reminders: [] }
    meetingStates.set(input, state)
  }
  return state
}
function meetingSnapshot(input) {
  return structuredClone(stateFor(input))
}

// 每次唤醒重验权限。角色停止状态与提醒编号留到下一次唤醒。
function meetingDesk(input, restored) {
  const state = stateFor(input, restored)
  function active(role) {
    if (!sameIdentity(state.scope, identity(input)) || input.id !== meetingId || input.consent !== true ||
        input[role]?.owner !== (role === 'sales' ? '林岚' : '许宁') || input[role]?.invited !== true ||
        input[role]?.tasks !== true) {
      if (!state.stopped.includes(role)) state.stopped.push(role)
    }
    return !state.stopped.includes(role)
  }
  return function tick(now) {
    const time = Date.parse(now)
    if (!Number.isFinite(time) || time < Date.parse(closedAt)) throw new Error('请提供散会后的有效时刻')
    const legalOn = active('legal')
    const salesOn = active('sales')
    const result = {
      legal: { status: legalOn ? 'idle' : 'blocked' },
      sales: { status: salesOn ? 'idle' : 'blocked', sent: false },
      newReminders: []
    }
    if (!legalOn && !salesOn) return result
    const { task, waiting, unclear } = extract(input.lines)
    if (salesOn && waiting) result.sales = { status: 'waiting', waitingFor: '法务核准的交期意见', sent: false }
    if (legalOn && unclear) result.legal.status = 'clarify'
    if (!legalOn || !task) return result

    result.legal.task = structuredClone(task)
    const ok = input.legal.readContract === true && input.contract?.version === version &&
      input.contract.article6 === clause
    result.legal.status = ok ? 'review' : 'needsContract'
    if (ok) result.legal.internal = '第六条允许分批交付，仍须周五前交齐。改到下周一须双方另行确认。'

    const review = input.review
    const approved = ok && review?.signed === true && review.by === task.owner &&
      review.meetingId === meetingId && review.version === version &&
      review.to === '林岚' && review.result === '需确认变更' && review.summary === shareable
    if (approved) result.legal.status = 'approved'
    const delivered = approved && input.legal.disclose === true && salesOn &&
      waiting && input.sales.receive === true
    if (delivered) {
      result.sales = { status: 'received', opinion: review.result, sent: false }
      if (input.sales.draft === true) {
        result.sales.status = 'draft'
        result.sales.draft = review.summary
      }
    } else if (time >= Date.parse(task.due) - 30 * 60_000 &&
               input.legal.remind === true && !state.reminders.includes(task.id + '/' + task.due)) {
      state.reminders.push(task.id + '/' + task.due)
      result.newReminders.push({ to: task.owner, text: '请核对合同意见的交付进度。' })
    }
    return result
  }
}

export { meetingId,version,shareable,clause,closedAt,checkAt,meetingScenario,approval,extract,meetingSnapshot,meetingDesk }
