/** B17 · A10/A10a/A10b. Synthetic sources, simulated platform and clock.
 *  A state transition writes the decision, action and outbox together. A
 *  later transition can only dispatch a previously committed, eligible row.
 *  No command in this module opens a browser or sends a real submission. */
import { z } from 'zod'

const project = 'B17'
const lot = '02'
const company = '远帆科技有限公司'
const platform = '采购平台'
const deadline = '2026-12-23T17:00:00+08:00'
const actorFor = { lin: '林岚', approver: '审批员' }
const iso = (stamp: string) => new Date(stamp).toISOString()
const at = (day: number, time: string) => iso('2026-12-' + day + 'T' + time + ':00+08:00')
const minutesLater = (time: string, delta: number) => new Date(Date.parse(time) + 60_000 * delta).toISOString()

type Phase = 'lead' | 'watch' | 'candidate' | 'draft' | 'submitted' | 'approved' |
  'authorized' | 'queued' | 'unknown' | 'manual' | 'closed' | 'stopped'
type Control = 'bot' | 'user' | 'sleep' | 'check'
type OutboxStatus = 'queued' | 'unknown' | 'cancelled' | 'accepted' | 'manual'
type Material = { project: string; company: string; lot: string; version: number; platform: string }
type Authorization = Material & { actionId: string; by: string; until: string }
type Outbox = Authorization & { status: OutboxStatus; attempts: number; checks: number; createdAt: string }
export type Receipt = Material & { actionId: string; success: boolean; channel: string; kind: string; at: string }
type Source = { id: string; seq: number; version: number; lot: string; kind: 'candidate' | 'formal'
  project: string; winner: string; published: string; found: string }
type Log = { time: string; label: string; detail: string }
export interface State {
  revision: number
  phase: Phase
  now: string
  nextReviewAt: string | null
  holiday: boolean
  dismissed: boolean
  cursor: number
  sources: Source[]
  readCount: number
  errors: number
  version: number
  draftBody: string
  approval: Material | null
  permit: Authorization | null
  outbox: Outbox[]
  receipt: Receipt | null
  responseDueAt: string | null
  control: Control
  controlEpoch: number
  blocked: number
  accountVerified: boolean
  log: Log[]
}

const phases: Record<Phase, string> = {
  lead: '待核实投标', watch: '已预约回查', candidate: '等待正式结果',
  draft: '私有草稿', submitted: '待审批', approved: '待单次授权', authorized: '已获单次授权',
  queued: '已入发件箱', unknown: '回函待核实', manual: '转人工核实', closed: '平台已受理', stopped: '已停止',
}
export function initial(): State {
  const now = at(16, '16:40')
  return {
    revision: 1, phase: 'lead', now, nextReviewAt: null, holiday: false, dismissed: false,
    cursor: 0, sources: [], readCount: 0, errors: 0,
    version: 0, draftBody: '', approval: null, permit: null, outbox: [], receipt: null, responseDueAt: null,
    control: 'bot', controlEpoch: 1, blocked: 0, accountVerified: true,
    log: [{ time: now, label: '收到邮件线索', detail: '林岚预计周五出结果。先核对投标回执和 CRM 归属。' }],
  }
}

const operations = [
  'dismiss', 'verbal', 'other', 'register', 'calendar', 'friday', 'formal', 'error',
  'edit', 'submit', 'approve', 'authorize', 'queue', 'dispatch', 'reconcile',
  'takeover', 'return', 'differentAccount', 'verify', 'sleep', 'resume',
  'oldClick', 'selfSubmit', 'stop', 'expire',
] as const
const outcomes = [
  'match', 'wrongLot', 'wrongAction', 'wrongProject', 'wrongCompany', 'wrongVersion',
  'email', 'bidReceipt', 'unknown', 'absent', 'unsupported',
] as const
const spec = z.strictObject({
  type: z.enum(operations), expectedRevision: z.int().positive(),
  controlEpoch: z.int().positive().optional(), version: z.int().positive().optional(),
  outcome: z.enum(outcomes).optional(),
  draftBody: z.string().trim().min(1).max(1200).optional(),
})
type Op = typeof operations[number]
type Outcome = typeof outcomes[number]
const automatic: Op[] = ['register', 'friday', 'formal', 'error', 'dispatch', 'reconcile']
const materialOps: Op[] = ['edit', 'submit', 'approve', 'authorize', 'queue', 'dispatch', 'selfSubmit']
const directorOnly: Op[] = ['verbal', 'other', 'calendar', 'error', 'oldClick', 'expire']
function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}
function guard(ok: unknown, message = '进度已变化，请按最新状态办理。'): asserts ok {
  if (!ok) fail(409, message)
}
const deny = () => fail(403, '没有这项操作的授权。')
function expect(s: State, ...options: Phase[]) { guard(options.includes(s.phase)) }
function note(s: State, label: string, detail: string) {
  s.log = [...s.log, { time: s.now, label, detail }].slice(-50)
}
function material(s: State): Material {
  return { project, lot, company, platform, version: s.version }
}
function sameMaterial(a: Material | null, b: Material) {
  return !!a && a.project === b.project && a.lot === b.lot && a.company === b.company &&
    a.version === b.version && a.platform === b.platform
}
export function matchesReceipt(action: Material & { actionId: string }, receipt: Receipt): boolean {
  return receipt.kind === '确认函' && receipt.channel === platform && receipt.success === true &&
    matchesPlatformRecord(action, receipt, ['actionId', 'project', 'lot', 'company', 'version', 'platform'])
}

/** Each connector chooses the dimensions that identify the submitted item. */
export function matchesPlatformRecord<K extends string>(
  action: Record<K, number | string>,
  receipt: Record<K, number | string> & { success: boolean; at: string },
  identity: readonly K[]
) {
  return receipt.success === true && Number.isFinite(Date.parse(receipt.at)) &&
    identity.length > 0 && identity.every(k => Object.hasOwn(action, k) && action[k] === receipt[k])
}

// Merge the initial history and the follow-up delta, giving authoritative
// updates precedence over older material even when delivery order is inverted.
export function mergeSources(existing: Source[], arriving: Source[]) {
  const latest = new Map<string, Source>()
  for (const item of [...existing, ...arriving]) {
    const key = [item.project, item.lot, item.id].join('/')
    const prev = latest.get(key)
    if (!prev || item.version > prev.version) latest.set(key, item)
  }
  return [...latest.values()].sort((a, b) => a.seq - b.seq)
}
function collect(s: State, rows: Source[]) {
  s.sources = mergeSources(s.sources, rows)
  s.cursor = Math.max(s.cursor, ...rows.map(item => item.seq))
  s.readCount++
  s.errors = 0
}
function register(s: State) {
  expect(s, 'lead')
  const notice: Source = {
    id: 'N-82', seq: 82, version: 1, lot: '01', kind: 'candidate', project,
    winner: '', published: at(16, '16:38'), found: at(16, '16:41'),
  }
  collect(s, [notice])
  s.now = at(16, '16:41')
  note(s, '核对投标回执与归属', '投标文件已收，CRM 经办人为林岚。回查至第 82 条，未见本标段正式结果。')
  const delta: Source = { ...notice, seq: 83, version: 2, kind: 'formal',
    published: at(16, '16:42'), found: at(16, '16:43') }
  collect(s, [delta, notice])
  s.now = delta.found
  s.phase = 'watch'
  s.nextReviewAt = at(18, '09:00')
  note(s, '补读第 83 条更正', '更正只涉及 01 标段。保留 02 标段的周五复查。')
}
function checkFriday(s: State) {
  expect(s, 'watch')
  s.now = s.nextReviewAt ?? at(18, '09:00')
  collect(s, [{ id: 'N-84', seq: 84, version: 1, lot, kind: 'candidate', project, winner: company,
    published: at(18, '08:45'), found: s.now }])
  note(s, '仅见候选公示', '记录候选状态，暂不通知中标。')
  s.now = at(18, '16:00')
  collect(s, [])
  s.phase = 'candidate'
  s.nextReviewAt = at(s.holiday ? 22 : 21, '09:00')
  note(s, '未见正式结果', s.holiday ? '周一假期顺延至周二 09:00。' : '周一 09:00 继续核对。')
}
function publish(s: State) {
  expect(s, 'candidate')
  s.now = s.nextReviewAt!
  collect(s, [{ id: 'N-85', seq: 85, version: 1, lot, kind: 'formal', project, winner: company,
    published: at(21, '08:30'), found: s.now }])
  const matched = s.sources.find(row => row.kind === 'formal' && row.lot === lot &&
    row.project === project && row.winner === company && row.published <= s.now)
  guard(matched, '尚未取得有效正式公告。')
  s.nextReviewAt = null
  note(s, '确认正式公告', '第 2 页中标单位、项目号和标段相符。查询仅使用 B17 和 02 标段。')
  s.phase = 'draft'
  s.version = 1
  s.draftBody = '我司已收到贵方发布的正式中标结果，谨此确认。后续手续将按采购文件及贵方通知办理。'
  s.now = minutesLater(s.now, 4)
  s.responseDueAt = iso(deadline)
  note(s, '私信林岚并存稿', '确认函 v1 已保存，周三 17:00 前需在采购平台回函。')
}

function changeControl(s: State, control: Control, verified: boolean) {
  s.control = control
  s.controlEpoch++
  s.accountVerified = verified
}
function cancelPending(s: State) {
  const row = s.outbox.at(-1)
  if (row?.status === 'queued') row.status = 'cancelled'
  s.permit = null
}
function permitValid(s: State) {
  return sameMaterial(s.approval, material(s)) && sameMaterial(s.permit, material(s)) &&
    s.permit?.by === actorFor.lin && Date.parse(s.permit.until) > Date.parse(s.now)
}
function canInput(s: State, epoch: number | undefined) {
  return s.control === 'bot' && s.accountVerified && epoch === s.controlEpoch
}
function receiptFixture(original: Material & { actionId: string }, now: string, outcome: Outcome): Receipt {
  const receipt: Receipt = {
    project: original.project, lot: original.lot, company: original.company,
    version: original.version, platform: original.platform, actionId: original.actionId,
    kind: '确认函', channel: platform, success: true, at: now,
  }
  if (outcome === 'wrongLot') receipt.lot = '01'
  if (outcome === 'wrongVersion') receipt.version++
  if (outcome === 'wrongAction') receipt.actionId = 'R-19'
  if (outcome === 'wrongCompany') receipt.company = '其他单位'
  if (outcome === 'wrongProject') receipt.project = 'B18'
  if (outcome === 'email') receipt.channel = '邮件'
  if (outcome === 'bidReceipt') receipt.kind = '投标文件'
  return receipt
}
function finish(s: State, receipt: Receipt, row?: Outbox) {
  if (row) row.status = 'accepted'
  s.receipt = receipt
  s.phase = 'closed'
  s.permit = null
  s.responseDueAt = null
  note(s, '平台已受理', receipt.actionId + ' 与企业、项目、标段和文件版本一致。已停止回函提醒。')
}
function reconcile(s: State, outcome: Outcome) {
  expect(s, 'unknown', 'manual')
  const row = s.outbox.at(-1)
  guard(row && ['unknown', 'manual'].includes(row.status) && sameMaterial(row, material(s)))
  row.checks++
  if (outcome === 'absent' || outcome === 'unsupported') {
    if (outcome === 'absent' && s.phase === 'unknown' && row.attempts < 2 &&
        permitValid(s) && s.permit?.actionId === row.actionId) {
      row.status = s.phase = 'queued'
      note(s, '按原编号重新排队', '已确认未受理，平台支持防重，授权仍有效。仅可重试一次。')
    } else {
      s.phase = row.status = 'manual'
      note(s, '暂停自动办理', '原授权、防重能力或重试额度不满足要求，交人工核实。')
    }
    return
  }
  if (outcome !== 'unknown') {
    const receipt = receiptFixture(row, s.now, outcome)
    if (matchesReceipt(row, receipt)) {
      finish(s, receipt, row)
      return
    }
    note(s, '回执不匹配', [receipt.actionId, receipt.project, receipt.lot + ' 标段', receipt.company,
      receipt.kind + ' v' + receipt.version, receipt.channel].join(' · ') + '。继续核实，未重发。')
  } else {
    note(s, '未查到收件记录', '按 ' + row.actionId + ' 对账，未重发。')
  }
  if (row.checks >= 3 && s.phase !== 'manual') {
    row.status = s.phase = 'manual'
    note(s, '转人工核实', '连续三次未取得匹配回执，保留原请求和提醒。')
  }
}

/** The console can choose synthetic inputs. Account switching and approval
 *  roles come from the session, never from an action's client-supplied body. */
export function apply(state: State, input: Record<string, unknown>, actor: string): State {
  const parsed = spec.safeParse(input)
  if (!parsed.success) fail(400, '请核对操作类型、修订号和文件版本。')
  const c = parsed.data
  if (actor !== 'director' &&
      (directorOnly.includes(c.type) || actor !== (c.type === 'approve' ? 'approver' : 'lin'))) return deny()
  const s = structuredClone(state)
  guard(s.phase !== 'stopped' && s.phase !== 'closed', '本事项已经停止。')
  guard(c.expectedRevision === s.revision)
  if (automatic.includes(c.type)) {
    guard(canInput(s, c.controlEpoch),
      '控制权或账号已变化，拒绝旧点击。')
  }
  if (materialOps.includes(c.type)) {
    guard(s.version > 0 && c.version === s.version, '请重新核对文件版本。')
    guard(s.now < iso(deadline), '回函期限已过，请交经办人核实。')
  }
  if (c.type !== 'reconcile' && c.outcome !== undefined) fail(400, '回执只用于对账。')
  if (c.type !== 'edit' && c.draftBody !== undefined) fail(400, '正文只用于修订材料。')
  s.revision++
  if (s.phase !== 'lead' && s.phase !== 'watch' && s.phase !== 'candidate' && s.now < iso(deadline)) {
    s.now = minutesLater(s.now, 1)
  }
  switch (c.type) {
    case 'dismiss':
      expect(s, 'lead')
      s.dismissed = true
      note(s, '忽略本次推断', '“只是参考”已记下，原有投标委托保留。')
      break
    case 'verbal':
    case 'other':
      expect(s, 'lead')
      note(s, '未发起外查', c.type === 'verbal' ? '仅有口述，缺少投标回执。' : '林岚仅收抄送，项目归其他经办人。')
      break
    case 'calendar':
      expect(s, 'lead', 'watch')
      s.holiday = !s.holiday
      note(s, '切换企业日历', s.holiday ? '下周一放假。' : '下周一正常办公。')
      break
    case 'register': register(s); break
    case 'friday': checkFriday(s); break
    case 'formal': publish(s); break
    case 'error':
      expect(s, 'watch', 'candidate')
      s.errors++
      s.readCount++
      s.now = s.nextReviewAt!
      if (s.errors >= 3) {
        s.phase = 'manual'
        s.nextReviewAt = null
        note(s, '转人工核实', '连续三次查询失败，暂停自动复查。')
      } else {
        s.nextReviewAt = minutesLater(s.now, 10)
        note(s, '页面查询失败', '技术错误不代表未中标，十分钟后重试。')
      }
      break
    case 'edit':
      expect(s, 'draft', 'submitted', 'approved', 'authorized', 'queued')
      guard(!s.outbox.some(row => row.status === 'queued' && row.attempts > 0))
      if (c.draftBody === s.draftBody) return state
      cancelPending(s)
      if (c.draftBody) s.draftBody = c.draftBody
      s.version++
      s.approval = null
      s.phase = 'draft'
      note(s, '材料已更新', '确认函 v' + s.version + ' 需重新送审并授权，旧版本停止排队。')
      break
    case 'submit':
      expect(s, 'draft')
      s.phase = 'submitted'
      note(s, '林岚送审', '只提交当前确认函供审批员核对。')
      break
    case 'approve':
      expect(s, 'submitted')
      s.phase = 'approved'
      s.approval = material(s)
      note(s, '审批员确认内容', '核准 v' + s.version + '，尚未开放代交。')
      break
    case 'authorize':
      expect(s, 'approved')
      guard(sameMaterial(s.approval, material(s)))
      s.phase = 'authorized'
      s.permit = { ...material(s), actionId: 'R-' + (21 + s.outbox.length), by: actorFor.lin, until: iso(deadline) }
      note(s, '林岚授权一次代交', '绑定采购平台、企业、标段及文件版本，至回函截止失效。')
      break
    case 'queue':
      expect(s, 'authorized')
      guard(permitValid(s) && s.permit && !s.outbox.some(r => r.actionId === s.permit!.actionId))
      s.phase = 'queued'
      s.outbox.push({ ...s.permit, createdAt: s.now, status: 'queued', attempts: 0, checks: 0 })
      note(s, '动作与待发记录已保存', '请求 ' + s.permit.actionId + ' 等待投递，尚未取得平台受理凭证。')
      break
    case 'dispatch': {
      expect(s, 'queued')
      const row = s.outbox.at(-1)
      guard(permitValid(s) && row?.status === 'queued' && row.actionId === s.permit?.actionId &&
        sameMaterial(row, material(s)) && row.attempts < 2)
      row.attempts++
      s.phase = row.status = 'unknown'
      note(s, '模拟请求超时', row.actionId + ' 已发起。请查收件记录，结果未明前暂停重发。')
      break
    }
    case 'reconcile':
      if (!c.outcome) fail(400, '请选择要核对的模拟回执。')
      if (actor !== 'director' && c.outcome !== 'match') return deny()
      reconcile(s, c.outcome)
      break
    case 'takeover':
      guard(s.control === 'bot')
      changeControl(s, 'user', false)
      note(s, '林岚接管', '自动输入暂停，旧控制编号已失效。')
      break
    case 'oldClick':
      guard(c.controlEpoch !== undefined && c.controlEpoch > 0 && c.controlEpoch < s.controlEpoch && !canInput(s, c.controlEpoch))
      s.blocked++
      note(s, '拦截迟到点击', '上次控制编号 ' + c.controlEpoch + ' 已被 ' + s.controlEpoch + ' 替换，未触发操作。')
      break
    case 'return':
    case 'differentAccount':
      guard(s.control === 'user')
      changeControl(s, 'check', false)
      note(s, '交还工作台', c.type === 'differentAccount' ? '账号已更换，等待重新登录并核验。' : '确认当前账号、页面与办理记录后继续。')
      break
    case 'sleep':
      guard(s.control === 'bot')
      changeControl(s, 'sleep', false)
      note(s, '回收会话', '材料和进度已保留，旧登录资格已失效。')
      break
    case 'resume':
      guard(s.control === 'sleep')
      changeControl(s, 'check', false)
      note(s, '恢复工作台', '新会话需重新核验账号与待办。')
      break
    case 'verify':
      guard(s.control === 'check')
      changeControl(s, 'bot', true)
      note(s, '核对账号与现场', '已重取林岚的会话，核对平台和办理记录。' + (s.phase === 'unknown' ? '只允许查原请求。' : '原有业务许可保持不变。'))
      break
    case 'selfSubmit': {
      expect(s, 'approved', 'authorized', 'queued')
      guard(s.control === 'user' && sameMaterial(s.approval, material(s)))
      guard(!s.outbox.some(row => row.status === 'queued' && row.attempts > 0))
      cancelPending(s)
      const own = { ...material(s), actionId: 'MANUAL-' + s.revision }
      const receipt = receiptFixture(own, s.now, 'match')
      guard(matchesReceipt(own, receipt))
      note(s, '林岚本人已办理', '本人在模拟平台提交确认函，取消自动投递。')
      finish(s, receipt)
      changeControl(s, 'sleep', false)
      break
    }
    case 'expire':
      expect(s, 'draft', 'submitted', 'approved', 'authorized', 'queued', 'unknown')
      s.now = iso(deadline)
      cancelPending(s)
      if (s.phase === 'unknown') s.outbox.at(-1)!.status = 'manual'
      s.phase = 'manual'
      note(s, '回函已到期', '停止自动提交，交本人核实原平台记录。')
      break
    case 'stop':
      cancelPending(s)
      if (s.phase === 'unknown') s.outbox.at(-1)!.status = 'manual'
      s.phase = 'stopped'
      s.nextReviewAt = s.responseDueAt = null
      changeControl(s, 'sleep', false)
      note(s, '委托已撤销', '停止读取、自动办理和提醒，历史记录受限保留。')
      break
  }
  return s
}

function projectView(s: State, actor: 'director' | 'lin') {
  const current = s.outbox.at(-1)
  return {
    surface: 'desk' as const, demo: actor === 'director', project, company, lot, platform,
    phase: s.phase, status: phases[s.phase], now: s.now, revision: s.revision,
    nextReviewAt: s.nextReviewAt, responseDueAt: s.responseDueAt,
    holiday: s.holiday, dismissed: s.dismissed, cursor: s.cursor, readCount: s.readCount,
    sources: s.sources, errors: s.errors, version: s.version, draftBody: s.draftBody,
    approved: sameMaterial(s.approval, material(s)), authorized: !!permitValid(s),
    outbox: s.outbox, action: current, receipt: s.receipt,
    control: s.control, controlEpoch: s.controlEpoch, blocked: s.blocked, log: s.log,
  }
}
export function view(s: State, actor: string) {
  if (actor === 'approver' && (s.phase === 'submitted' || (s.approval && s.phase !== 'stopped'))) {
    return { surface: 'approval' as const, revision: s.revision, approved: !!s.approval, draftBody: s.draftBody, ...material(s) }
  }
  if (actor !== 'lin' && actor !== 'director') return null
  if (s.phase === 'stopped') return { surface: 'stopped' as const, status: phases.stopped }
  return projectView(s, actor)
}
export type BidDesk = NonNullable<ReturnType<typeof view>>
