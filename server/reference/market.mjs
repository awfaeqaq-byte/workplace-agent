// Nexus-Implementation-v0.14.html · script L344–483 · extracted without DOM code
const natural = n => Number.isSafeInteger(n) && n >= 0
const quarters = [0, 1, 2]
const validSeries = a => Array.isArray(a) && a.length === 3 && quarters.every(i => natural(a[i]))
const rising = a => a[0] < a[1] && a[1] < a[2]
const steady = a => a[0] === a[1] && a[1] === a[2]
const response = (decision, title, detail, extra = {}) => ({ decision, title, detail, notify: false, ...extra })
const closed = '2026-11-21T00:00:00+08:00'
const dateAtDay = day => new Date(Date.parse(closed) + day * 86400000).toISOString()

// 四个其他地区使同一条东南亚占比曲线对应三种业务原因。
function marketScenario(key) {
  const sample = (count, other, tagged = [0, 0, 0]) => [
    { region: '东南亚', count, tagged },
    ...['甲区', '乙区', '丙区', '丁区'].map(region => ({ region, count: [...other], tagged: [0, 0, 0] }))
  ]
  const rows = {
    organic: () => sample([28, 36, 63], [63, 63, 63]),
    base: () => sample([28, 28, 28], [63, 49, 28]),
    event: () => sample([28, 36, 63], [63, 63, 63], [0, 8, 35])
  }
  if (!rows[key]) throw new RangeError('未知经营样例')
  return {
    workspaceId: 'general-manager', scopeVersion: 1,
    authorized: true, summaryComplete: true, tagsComplete: true,
    batchVersion: 'quarter-v1', rows: rows[key](), day: 7
  }
}

// 第一步只在获准汇总里选题。渠道批次未齐时，不能把全零当成没有展会来源。
function inspectMarket(input) {
  if (input?.authorized !== true) return response('stop', '没有有效汇总授权', '停止读取经营汇总，旧委托不能继续调查。')
  if (input.summaryComplete !== true) return response('incomplete', '经营汇总还未齐', '请数据负责人确认批次完成后再选题，不用部分地区数据计算占比。')
  if (input.tagsComplete !== true) return response('incomplete', '渠道标记未齐', '先确认展会标签是否传齐，未同步不能按零计算。')
  const rows = input.rows
  const seen = new Set()
  if (!Array.isArray(rows) || rows.length < 2) throw new TypeError('需多个地区')
  for (const row of rows) {
    if (!row || typeof row.region !== 'string' || !row.region.trim() || seen.has(row.region)) throw new TypeError('地区缺失或重复')
    if (!validSeries(row.count) || !validSeries(row.tagged) || row.tagged.some((n, i) => n > row.count[i])) throw new TypeError('需三季有效询盘数与展会标记数')
    seen.add(row.region)
  }
  const totals = quarters.map(i => rows.reduce((n, row) => n + row.count[i], 0))
  if (!totals.every(n => natural(n) && n > 0)) return response('hold', '分母不足，暂不选题', '三季汇总都需有有效总数。')
  const ranked = rows.map(row => {
    const share = row.count.map((n, i) => n / totals[i])
    return { row, share, change: Math.abs(share[2] - share[0]) }
  }).filter(({ share: s }) => rising(s) || (s[0] > s[1] && s[1] > s[2])).sort((a, b) => b.change - a.change)
  if (!ranked.length || (ranked[1] && ranked[0].change - ranked[1].change < 1e-12)) return response('hold', '未能选出优先地区', '没有连续变化，或多个地区变化并列。本轮不按数组顺序猜测优先级。')
  const { row: { region, count, tagged }, share } = ranked[0]
  const result = { region, sharePct: share.map(n => +(100 * n).toFixed(2)), count: [...count], totals, tagged: [...tagged] }
  const other = totals.map((n, i) => n - count[i])
  const rest = count.map((n, i) => n - tagged[i])
  if (rising(share) && steady(count) && other[2] < other[0]) return response('check_other_regions', '转查其他地区的下降原因', '当地询盘数量没有增加。先核对其他地区的渠道变化、漏记和业务情况。', result)
  if (rising(count) && rising(share) && rest[2] <= rest[0]) return response('wait', '第 30 天回来核对展会转化', '扣除同一场展会标签后，尚无当地自然增长的证据。先保存观察窗口。', {
    ...result, caseId: 'SEA-EXPO-01', closedAt: closed, day: 7, nextDay: 30, nextReviewAt: dateAtDay(30), recheckInDays: 23
  })
  const verify = rising(share) && rising(rest) && rising(count) && steady(other)
  return verify
    ? response('verify', '抽查新增询盘的质量', '先核对客户类型、预算与采购阶段。数量增长不足以证明真实市场需求增长。', result)
    : response('hold', '证据还不足以确定调查方向', '保存这次汇总和未解决的问题，等待补充资料。', result)
}

// day 从同一闭展日开始计算。重新检查不会改变第 30 天的观察窗口。
function fairScenario(key) {
  const input = {
    workspaceId: 'general-manager', scopeVersion: 1,
    caseId: 'SEA-EXPO-01', closedAt: closed, day: 30, expectedTotal: 35,
    authorized: true, tagsComplete: true, conversionAuthorized: true, triggers: ['timer']
  }
  switch (key) {
    case 'd7': return { ...input, day: 7, triggers: ['survey'] }
    case 'd29': return { ...input, day: 29, triggers: ['resume'] }
    case 'denied': return { ...input, conversionAuthorized: false }
    case 'stop': return { ...input, authorized: false }
    case 'incomplete': return { ...input, day: 7, tagsComplete: false, triggers: ['survey'] }
    case 'delay': return { ...input, batch: { throughDay: 29 } }
    case 'both': input.triggers.push('callback'); break
    case 'high':
    case 'same': break
    default: throw new RangeError('未知展会样例')
  }
  input.batch = { version: 'v1', throughDay: 30, converted: key === 'same' ? 7 : 14, total: 35, baselineConverted: 28, baselineTotal: 140 }
  return input
}

function reviewFair(input) {
  if (input?.authorized !== true) return response('stop', '委托无效，停止复查', '冻结本事项与待发消息，旧定时器不能恢复取数。')
  if (input.tagsComplete !== true) return response('incomplete', '展会标签尚未同步', '先核对渠道批次，标记缺失不能按零计。')
  const day = input.day
  if (!natural(day) || typeof input.caseId !== 'string' || !input.caseId.trim() || input.closedAt !== closed) return response('incomplete', '缺少有效事项或观察日期', '本例只处理已登记的闭展日，日期和事项必须先核实。')
  if (day < 30) return response('wait', '距复查还有 ' + (30 - day) + ' 天', '保留闭展后第 30 天的复查日。提前收到回调也不延长观察期。', { nextDay: 30, nextReviewAt: dateAtDay(30), recheckInDays: 30 - day })
  if (input.conversionAuthorized !== true) return response('request', '申请转化汇总查阅权', '授权前不读取转化数据、客户名单或部门底稿。')
  const batch = input.batch
  if (batch == null || (natural(batch.throughDay) && batch.throughDay < 30)) {
    if (day === 30) return response('retry', '第 30 天的汇总尚未齐备', '订阅本批次完成通知，最迟第 31 天补查。只补原观察窗口。', { nextDay: 31, nextReviewAt: dateAtDay(31) })
    return response('incomplete', '补查仍缺数据，转人工', '请数据负责人核对原批次，停止自动补查，不重新起算观察期。')
  }
  const valid = (part, total) => natural(part) && natural(total) && total > 0 && part <= total
  const { converted, total, baselineConverted, baselineTotal, version } = batch
  if (batch.throughDay !== 30 || typeof version !== 'string' || !version.trim() || !valid(converted, total) || !valid(baselineConverted, baselineTotal)) return response('incomplete', '核对汇总口径', '需要相同观察时长、批次版本以及有效的分子分母。')
  // 观察窗口与汇总覆盖量是两个独立条件。不得以部分到齐的数量偷换已登记的分母。
  const expected = input.expectedTotal
  if (!natural(expected) || !expected || total > expected) return response('incomplete', '核对登记的询盘批次', '缺少预期总数或实际记录超出登记范围，先由数据负责人核验。')
  if (total < expected) {
    if (day === 30) return response('retry', '登记的询盘仍有缺项', '等批次完成后补查原窗口，不能用已同步条数代替登记总数。', { nextDay: 31, nextReviewAt: dateAtDay(31) })
    return response('incomplete', '原批次仍有缺项，转人工', '不计算部分记录的转化率，交数据负责人核对。')
  }
  const resultKey = JSON.stringify([input.workspaceId, input.caseId, input.closedAt, 30, version])
  if (input.processedKey === resultKey) return response('close', '已登记本批次结论', '沿用原结果，重复触发不再生成提醒。', { resultKey })
  const sources = new Set(input.triggers)
  const coalesced = sources.has('callback') && sources.has('timer')
  const rate = (n, d) => n + '/' + d + '（' + +(100 * n / d).toFixed(2) + '%）'
  const summary = (coalesced ? '回调与定时同到，合并为一次复查。' : '') + '本期 ' + rate(converted, total) + '，历史同口径 ' + rate(baselineConverted, baselineTotal) + '。'
  if (converted / total > baselineConverted / baselineTotal) return response('verify', '建议抽查商机质量与履约成本', summary + '仅提示一次，样本差异不足以证明地区需求增长。', { resultKey, notify: true, coalesced })
  return response('close', '转化未高于基线，静默结束本轮', summary + '保留日常经营巡检，停止本次复查。', { resultKey, coalesced })
}

// 调用方可持久保存 snapshot。收到撤权后，同一事项的旧状态不能因重新授权而自行恢复。
function marketDesk(input, saved) {
  const identity = () => JSON.stringify([input.workspaceId, input.caseId, input.closedAt, input.scopeVersion])
  const scope = identity()
  if (saved && saved.scope !== scope) throw new Error('展会存档与当前工作区或事项不一致')
  const state = saved ? structuredClone(saved) : { scope, stopped: false, processedKey: null, processedKeys: [] }
  return {
    tick(day = input.day) {
      if (identity() !== scope) throw new Error('不能在运行中更换工作区或事项')
      if (input.authorized !== true) state.stopped = true
      if (state.stopped) return response('stop', '委托已停止', '原事项保持停止，需要以新的有效委托重新建立事项。')
      const turn = Object.create(input, { day: { value: day }, processedKey: { value: state.processedKey } })
      const result = reviewFair(turn)
      if (result.resultKey) {
        if (state.processedKeys.includes(result.resultKey)) return response('close', '已登记本批次结论', '沿用原结果，重复或晚到的已处理批次不再提醒。', { resultKey: result.resultKey })
        state.processedKeys.push(result.resultKey)
        state.processedKey = result.resultKey
      }
      return result
    },
    snapshot() { return structuredClone(state) }
  }
}

export { marketScenario,inspectMarket,fairScenario,reviewFair,marketDesk,dateAtDay,closed }
