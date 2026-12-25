/** OA-17 · R7 / R7a / R7b / J5a. All commands are pure transaction inputs.
 *  Work on a new snapshot. The caller must lock the row before this call and
 *  commit the snapshot and command log together. No simulated actor is accepted
 *  in an event or step body. */
import { z } from 'zod'

const token = z.string().min(1).max(120).regex(/^[A-Za-z0-9_.:/-]+$/)
const eventSpec = z.strictObject({
  eventId: token, caseId: token, revision: z.int().positive(),
  customerId: token, requestedDays: z.int().positive().max(365),
})
export const workflow = [
  ['consult', 'lin', '征询账期意见', 'consulting'],
  ['reply', 'finance', '回复征询', 'advised'],
  ['delegate', 'lin', '委托财务核查', 'delegated'],
  ['accept', 'finance', '受理并核对回款', 'checking'],
  ['review', 'finance', '核准并回传意见', 'checked'],
  ['approve', 'approver', '批准原申请', 'approved'],
  ['transfer', 'lin', '发起责任移交', 'moving'],
  ['confirm', 'zhou', '主管确认移交', 'confirmed'],
  ['receive', 'chen', '陈远接收客户', 'transferred'],
] as const
const alternatives = [
  ['requestInfo', 'finance', '退回补充材料', 'supplement'],
  ['resubmit', 'lin', '提交补充材料', 'delegated'],
  ['reject', 'finance', '拒绝本次核查', 'rejected'],
  ['escalate', 'finance', '转经办人处理', 'manual'],
] as const
type Entry = typeof workflow[number] | typeof alternatives[number]
type Phase = 'empty' | 'opened' | Entry[3]
type Op = Entry[0]
type Level = 'full' | 'status' | 'revoked'
type Actor = Entry[1]
type Role = Actor | 'director' | 'status'
type EventBody = z.infer<typeof eventSpec>
const timeline: Record<Phase, string> = {
  empty: '未接单', opened: '已接到申请', consulting: '待答复', advised: '已征询',
  delegated: '待受理', checking: '核查中', checked: '已核查', approved: '已审批',
  moving: '待主管确认', confirmed: '待接收', transferred: '已移交',
  supplement: '待补充合同版本', rejected: '已拒绝', manual: '转经办人处理',
}
const people = {
  lin: '林岚', finance: '财务经办人', approver: '审批员', zhou: '周昕', chen: '陈远',
} as const
const possible = [...workflow, ...alternatives] as const
const stepSpec = z.strictObject({
  key: token, op: z.enum(possible.map(e => e[0])),
  expectedRevision: z.int().positive(), artifactRevision: z.int().positive(),
})
type Step = z.infer<typeof stepSpec>
type StepReceipt = { caseId: string; caseRevision: number; artifactRevision: number; op: Op }
interface RecordedStep { request: Step; actor: Actor; result: StepReceipt }
export type State = {
  event: EventBody | null
  phase: Phase
  caseRevision: number
  disclosure: Level
  mode: 'human' | 'assisted'
  log: RecordedStep[]
  settings: { at: number; text: string }[]
}

export function initial(): State {
  return { event: null, phase: 'empty', caseRevision: 0, disclosure: 'full', mode: 'assisted', log: [], settings: [] }
}

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}
function parse<T>(spec: z.ZodType<T>, value: unknown): T {
  const result = spec.safeParse(value)
  if (!result.success) fail(400, '请核对工单字段与格式。')
  return result.data
}
const hidden = () => fail(404, '未找到记录。')
const denied = () => fail(403, '当前身份没有这项办理权限。')
const conflict = () => fail(409, '记录已变化。请重新读取工单，核对修订号和材料版本。')
function hasRun(s: State, op: Op) { return s.log.some(e => e.request.op === op) }

/** This fixture hosts one ticket. Another ID or a conflicting payload cannot
 *  replace the original request. Zod canonicalizes key order before comparing. */
export function ingest(state: State | null, body: unknown) {
  const event = parse(eventSpec, body)
  const prev = state ?? initial()
  if (prev.event) {
    if (JSON.stringify(event) !== JSON.stringify(parse(eventSpec, prev.event))) conflict()
    return { state: prev, result: { eventId: event.eventId } }
  }
  if (event.caseId !== 'OA-17' || event.customerId !== 'C-042' || event.revision !== 1) {
    fail(400, '本地演示仅受理 OA-17 的首版申请，客户编号为 C-042。')
  }
  const next: State = { ...prev, event, caseRevision: 1, phase: 'opened' }
  return { state: next, result: { eventId: event.eventId } }
}

function scope(s: State, actor: string): Role | null {
  if (!s.event) return null
  if (actor === 'director' || actor === 'status') return actor
  if (actor === 'lin') {
    if (s.phase === 'transferred' || s.disclosure === 'revoked') return null
    return s.disclosure === 'status' ? 'status' : 'lin'
  }
  if (actor === 'finance' && hasRun(s, 'consult')) return actor
  if (actor === 'approver' && hasRun(s, 'review')) return actor
  if (actor === 'zhou' && hasRun(s, 'transfer')) return actor
  if (actor === 'chen' && hasRun(s, 'confirm')) return actor
  return null
}
function nextEntry(s: State): Entry | undefined {
  if (s.phase === 'supplement') return alternatives[1]
  if (s.phase === 'opened') return workflow[0]
  const i = workflow.findIndex(row => row[3] === s.phase)
  return i < 0 ? undefined : workflow[i + 1]
}
function options(s: State): Entry[] {
  const next = nextEntry(s)
  if (!next) return []
  if (s.phase === 'delegated' || s.phase === 'checking') {
    return [next, alternatives[0], alternatives[2]]
  }
  return [next]
}

export function step(state: State, body: unknown, actor: string) {
  // Check the *current* reader before returning even an idempotent old answer.
  const role = scope(state, actor)
  if (!role || !state.event) return hidden()
  if (role === 'status' || role === 'director') return denied()
  const req = parse(stepSpec, body)
  const former = state.log.find(e => e.request.key === req.key)
  if (former) {
    if (former.actor !== role) return denied()
    if (JSON.stringify(parse(stepSpec, former.request)) !== JSON.stringify(req)) return conflict()
    return { state, result: former.result }
  }
  const entry = possible.find(row => row[0] === req.op)!
  if (role !== entry[1]) return denied()
  if (state.caseRevision !== req.expectedRevision || state.event.revision !== req.artifactRevision ||
      !options(state).some(row => row[0] === req.op)) return conflict()
  // A second return for the same missing contract version is a human exception.
  const phase = req.op === 'requestInfo' && hasRun(state, 'requestInfo') ? 'manual' : entry[3]
  const result: StepReceipt = {
    caseId: state.event.caseId, caseRevision: state.caseRevision + 1,
    artifactRevision: state.event.revision, op: req.op,
  }
  const updated: State = { ...state, phase, caseRevision: result.caseRevision,
    log: [...state.log, { request: req, actor: role, result }] }
  return { state: updated, result }
}

const cmdSpec = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('create') }),
  z.strictObject({ type: z.literal('toCheck'), expectedRevision: z.int().nonnegative() }),
  z.strictObject({ type: z.literal('step'), ...stepSpec.shape }),
  z.strictObject({ type: z.literal('disclosure'), level: z.enum(['full', 'status', 'revoked']) }),
  z.strictObject({ type: z.literal('mode'), mode: z.enum(['human', 'assisted']) }),
])
const fixture = { eventId: 'EV-17', caseId: 'OA-17', revision: 1, customerId: 'C-042', requestedDays: 90 }
export function apply(s: State, cmd: Record<string, unknown>, actor: string): State {
  const c = parse(cmdSpec, cmd)
  if (c.type === 'create') {
    if (actor !== 'director' && actor !== 'lin') return denied()
    if (s.event) return conflict()
    return ingest(s, fixture).state
  }
  if (c.type === 'step') {
    const { type: _, ...req } = c
    // Director is a demo-only replay console. An ordinary step request cannot
    // impersonate the owner of a different operation.
    const performer = actor === 'director' ? possible.find(e => e[0] === req.op)![1] : actor
    return step(s, req, performer).state
  }
  if (actor !== 'director') return denied()
  if (c.type === 'toCheck') {
    if (c.expectedRevision !== s.caseRevision || hasRun(s, 'review') ||
        ['manual', 'rejected', 'supplement'].includes(s.phase)) return conflict()
    let current = s.event ? s : ingest(s, fixture).state
    for (let i = 0; i < workflow.length && current.phase !== 'checked'; i++) {
      const next = nextEntry(current)
      if (!next) return conflict()
      current = step(current, { op: next[0], key: 'replay-' + current.caseRevision,
        expectedRevision: current.caseRevision, artifactRevision: current.event!.revision }, next[1]).state
    }
    return current
  }
  if (c.type === 'disclosure') {
    if (!s.event || s.phase === 'transferred') return conflict()
    const title = { full: '允许查阅核准意见', status: '仅允许查阅状态', revoked: '撤回林岚的查看权限' }[c.level]
    if (s.disclosure === c.level) return s
    return { ...s, disclosure: c.level, settings: [...s.settings, { at: s.caseRevision, text: title }].slice(-12) }
  }
  if (hasRun(s, 'review')) return conflict()
  if (s.mode === c.mode) return s
  return { ...s, mode: c.mode, settings: [...s.settings, { at: s.caseRevision,
    text: c.mode === 'human' ? '财务改为员工办理' : '财务启用管家协助' }].slice(-12) }
}

type Card = {
  status: string; caseId?: string; caseRevision?: number; artifactRevision?: number
  customerId?: string; requestedDays?: number; owner?: string; ownerId?: 'lin' | 'chen'
  purpose?: string; adviceDays?: number; approvedDays?: number; approvedRevision?: number
  ledger?: number[]; mode?: State['mode']; transferred?: boolean; notifiedCustomer?: boolean
}
/** Project by allow-list. Never send commands, receipt keys, private sales
 *  notes or a finance ledger to a different department. */
export function view(s: State, actor: string): Card | null {
  const role = scope(s, actor)
  if (!role || !s.event) return null
  const { caseId, customerId, revision: artifactRevision, requestedDays } = s.event
  const status = timeline[s.phase]
  if (role === 'status') return { status: hasRun(s, 'review') ? '已核查' : status }
  const card: Card = { status, caseId, caseRevision: s.caseRevision, artifactRevision, customerId, requestedDays }
  if (role === 'finance') {
    card.mode = s.mode
    card.purpose = '核查账期可行性'
    if (hasRun(s, 'accept')) card.ledger = [45, 52, 56]
    if (hasRun(s, 'review')) card.status = '已核查'
  } else {
    card.ownerId = s.phase === 'transferred' ? 'chen' : 'lin'
    card.owner = people[card.ownerId]
    card.transferred = s.phase === 'transferred'
    card.notifiedCustomer = false
    if (hasRun(s, 'approve')) {
      card.approvedDays = requestedDays
      card.approvedRevision = artifactRevision
    }
  }
  if (hasRun(s, 'reply') && (role === 'finance' || role === 'director' || hasRun(s, 'review'))) card.adviceDays = 60
  return card
}

function controls(s: State, actor: string) {
  return options(s).filter(e => actor === 'director' || actor === e[1]).map(entry => ({
    op: entry[0], label: entry[0] === 'requestInfo' && hasRun(s, 'requestInfo') ? '再次退回，转人工' : entry[2],
    actor: entry[1], by: people[entry[1]], enabled: scope(s, entry[1]) === entry[1],
  }))
}
export function desk(s: State, actor: string) {
  if (!s.event && !['director', 'lin'].includes(actor)) return null
  const card = view(s, actor)
  if (s.event && !card) return null
  if (scope(s, actor) === 'status') return { surface: 'status' as const, card }
  const next = nextEntry(s)
  const shared = {
    card, phase: s.phase, actions: controls(s, actor),
    nextBy: next ? people[next[1]] : null,
  }
  if (actor !== 'director') return { ...shared, surface: 'single' as const }
  return { ...shared, surface: 'director' as const, mode: s.mode, disclosure: s.disclosure,
    canCheck: !hasRun(s, 'review') && !['manual', 'rejected', 'supplement'].includes(s.phase)
      && s.disclosure === 'full',
    sales: view(s, s.phase === 'transferred' ? 'chen' : 'lin'), finance: view(s, 'finance'),
    history: s.event ? [
      { rev: 1, title: '接收客户申请', by: '销售系统' },
      ...s.log.map(e => ({ rev: e.result.caseRevision, title: e.request.op === 'requestInfo' &&
        e.result.caseRevision === s.caseRevision && s.phase === 'manual'
          ? '相同缺口再次退回，转人工' : possible.find(p => p[0] === e.request.op)![2], by: people[e.actor] })),
    ] : [],
    settings: s.settings,
  }
}
export type OaDesk = NonNullable<ReturnType<typeof desk>>
