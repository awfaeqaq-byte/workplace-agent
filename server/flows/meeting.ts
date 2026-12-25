import { z } from 'zod'
import { approval, clause, extract, meetingDesk, meetingId, meetingScenario, meetingSnapshot, version } from '../reference/meeting.mjs'

// A local adapter for the Attendee transcript.update envelope. The trusted roster and
// meeting binding live here, never in fields supplied by a participant or the browser.
const people = {
  lin: { uuid: 'p-sales-17', account: 'staff-17', name: '林岚' },
  legal: { uuid: 'p-legal-03', account: 'staff-03', name: '许宁' },
}
const timestamp = (at: string) => Date.parse('2026-12-21T' + at + ':00+08:00')
const webhook = z.object({
  idempotency_key: z.string().uuid(),
  bot_id: z.literal('meeting-demo-17'),
  bot_metadata: z.object({ meetingId: z.literal(meetingId) }),
  trigger: z.literal('transcript.update'),
  data: z.object({
    speaker_name: z.string().max(80), speaker_uuid: z.string().max(100),
    speaker_user_uuid: z.string().max(100).nullable(), timestamp_ms: z.number().int().min(timestamp('10:00')).max(timestamp('10:15')),
    transcription: z.object({ transcript: z.string().trim().min(1).max(600) }),
  }),
})
type Line = { meetingId: string, id: string, at: string, speaker: string, text: string }
type Intake = { key: string, origin: string, line: Line }
const fail = (statusCode: number, message: string): never => { throw Object.assign(new Error(message), {statusCode}) }

export function decodeUtterance(envelope: unknown, allowed: boolean): Intake | null {
  if (!allowed) return null
  const parsed = webhook.safeParse(envelope)
  if (!parsed.success) return fail(400, '无效的转写事件')
  const { data, idempotency_key: key } = parsed.data
  const speaker = Object.values(people).find(p =>
    p.uuid === data.speaker_uuid && p.account === data.speaker_user_uuid && p.name === data.speaker_name)
  const at = new Date(data.timestamp_ms + 8 * 3600_000).toISOString().slice(11, 16)
  return {
    key, origin: [meetingId, data.speaker_uuid, data.timestamp_ms].join('/'),
    line: { meetingId, id: key, at, speaker: speaker?.name ?? '待核身份', text: data.transcription.transcript },
  }
}

export function ingestUtterance(events: Intake[], payload: unknown, allowed: boolean) {
  const event = decodeUtterance(payload, allowed)
  if (!event) return events
  const previous = events.find(e => e.key === event.key || e.origin === event.origin)
  if (!previous) return [...events, event]
  if (previous.origin !== event.origin || previous.line.text !== event.line.text || previous.line.speaker !== event.line.speaker)
    return fail(409, '同一发言出现不同内容，请核对最终转写')
  return events
}

const preset = z.enum(['standard', 'other', 'noCorrection', 'uncertain', 'unclear', 'unrelated'])
type Preset = z.infer<typeof preset>
const grantField = z.enum(['readContract', 'disclose', 'receive', 'draft', 'remind'])
const phase = z.enum(['13:30', '14:30', '14:35'])
const cmdSchema = z.discriminatedUnion('op', [
  z.strictObject({op: z.literal('start'), sample: preset, sales: z.boolean(), legal: z.boolean(), consent: z.boolean(), closed: z.boolean()}),
  z.strictObject({op: z.literal('advance')}),
  z.strictObject({op: z.literal('finish')}),
  z.strictObject({op: z.literal('redeliver')}),
  z.strictObject({op: z.literal('clock'), time: phase}),
  z.strictObject({op: z.literal('grant'), field: grantField, enabled: z.boolean()}),
  z.strictObject({op: z.literal('revoke')}),
  z.strictObject({op: z.literal('remove'), role: z.enum(['sales','legal'])}),
  z.strictObject({op: z.literal('amend'), stage: z.enum(['draft','effective'])}),
  z.strictObject({op: z.literal('approve'), document: z.string().max(60)}),
  z.strictObject({op: z.literal('acknowledge'), document: z.string().max(60)}),
])
type LegalTask = {id: string, evidence: string[], owner: string, due: string}
type Decision = {
  legal: { status: string, task?: LegalTask, internal?: string }
  sales: { status: string, waitingFor?: string, opinion?: string, draft?: string, sent: boolean }
  newReminders: {to: string, text: string}[]
}
type State = {
  sample: Preset
  invited: {sales: boolean, legal: boolean}
  consent: boolean
  revoked: boolean
  grants: Record<z.infer<typeof grantField>, boolean>
  at: string
  cursor: number
  closed: boolean
  accepted: Intake[]
  duplicates: number
  contract: 'original' | 'draft' | 'effective'
  approvalFor: string | null
  seen: boolean
  log: {at: string, text: string}[]
  snapshot?: ReturnType<typeof meetingSnapshot>
  decision?: Decision
  notifiedAt?: string
}

function sampleLines(sample: Preset) {
  const lines = meetingScenario().lines
  if (sample === 'other') lines[2].speaker = '林岚'
  if (sample === 'noCorrection') lines.splice(2, 1)
  if (sample === 'uncertain') lines[1].speaker = '待核身份'
  if (sample === 'unclear') lines[1].text = '合同谁有空看一下？'
  if (sample === 'unrelated') lines.push({id: 'T5', meetingId, speaker: '许宁', at: '10:12', text: '另一份合同的开票日期单独再看。'})
  return lines
}

function transcript(line: Line) {
  const actor = line.speaker === '许宁' ? people.legal : people.lin
  return {
    trigger: 'transcript.update', bot_id: 'meeting-demo-17', bot_metadata: {meetingId},
    idempotency_key: 'd106419a-0d24-4066-9eca-3b41ae57160' + line.id.slice(1),
    data: { speaker_name: actor.name, speaker_uuid: actor.uuid,
      speaker_user_uuid: line.speaker === '待核身份' ? null : actor.account,
      timestamp_ms: timestamp(line.at), duration_ms: 3000, speaker_is_host: false, transcription: { transcript: line.text } },
  }
}
function record(s: State, text: string) {
  s.log = [...s.log, {at: s.at, text}].slice(-32)
}
function advance(s: State) {
  if (s.closed) return fail(409, '会议已结束')
  const lines = sampleLines(s.sample)
  if (s.cursor === lines.length) {
    s.at = '周一 10:15'
    s.closed = true
    record(s, '会议处理完成，待办按各自授权建立。')
    return
  }
  const line = lines[s.cursor++]
  s.at = '周一 ' + line.at
  const allowed = s.consent && (s.invited.sales || s.invited.legal)
  s.accepted = ingestUtterance(s.accepted, transcript(line), allowed)
}
function finish(s: State) {
  while (!s.closed) advance(s)
}

const documentId = (s: State) => s.contract === 'effective' ? '远川供货合同-v4' : version
const effectiveClause = '补充协议 v4 生效。第一批按原定日期交付，第二批改至下周一交付。'
const delivered = (d?: Decision) => ['draft', 'received', 'restricted'].includes(d?.sales.status ?? '')

function settle(s: State) {
  if (!s.closed) return s
  const {readContract, disclose, remind, receive, draft} = s.grants
  // The reference desk uses T1 ... Tn evidence identifiers. Preserve the original
  // webhook identity in storage while only presenting short references to the desk.
  const lines = s.accepted.map(({line, key}) => ({...line, id: 'T' + key.slice(-1)}))
  const input = meetingScenario()
  input.lines = lines
  input.consent = s.consent
  const changed = s.contract === 'effective'
  const authorized = s.approvalFor === documentId(s) && readContract
  const { task, waiting } = extract(lines)
  const approvedV4 = changed && authorized && task && s.invited.legal && s.consent
  const shareV4 = approvedV4 && s.invited.sales && disclose && receive && waiting
  // A human acknowledgement belongs to the approved version. Later restrictions
  // can hide the text without making that person unread an acknowledged draft.
  const acknowledged = s.seen && authorized && s.invited.sales && s.consent && waiting
  Object.assign(input.sales, {invited: s.invited.sales, receive, draft})
  Object.assign(input.legal, {invited: s.invited.legal, readContract: readContract && !changed, disclose, remind: remind && !shareV4 && !acknowledged})
  if (!readContract || !s.invited.legal || !s.consent || changed) input.contract.article6 = ''
  if (authorized && !changed) Object.assign(input, { review: approval() })
  const day = s.at.startsWith('周一') ? '21' : '22'
  const now = '2026-12-' + day + 'T' + s.at.slice(-5) + ':00+08:00'
  const desk = meetingDesk(input, s.snapshot)
  const d: Decision = desk(now)
  // A3 extends the v3-only reference rule. Never use the v3 approval to deliver v4.
  if (changed && d.legal.task && readContract) {
    d.legal.status = approvedV4 ? 'approved' : 'review'
    d.legal.internal = '双方已确认补充协议生效。第一批照旧，只有第二批调整到下周一。'
    if (shareV4) {
      d.sales = {status: draft ? 'draft' : 'received', opinion: '第二批变更已生效', sent: false}
      if (draft) d.sales.draft = '您好，按双方已生效的补充协议，第二批改至下周一交付，第一批安排不变。'
    }
  }
  if (acknowledged && (!disclose || !receive)) d.sales = {status:'restricted', sent:false}
  if (d.newReminders.length) {
    s.notifiedAt = s.at
    record(s, '已私信许宁核对进度，本次期限不再重复提醒。')
  }
  if (!delivered(s.decision) && delivered(d)) record(s, '仅核准的结论已交给销售。')
  s.seen = acknowledged
  s.decision = d
  s.snapshot = meetingSnapshot(input)
  return s
}

function open(sample: Preset, sales: boolean, legal: boolean, consent: boolean, closed: boolean): State {
  const s: State = {
    sample, invited: {sales, legal}, consent, revoked: false, accepted: [], cursor: 0,
    at: '周一 10:00', closed: false, duplicates: 0, approvalFor: null, seen: false, contract: 'original', log: [],
    grants: {readContract: true, disclose: true, remind: true, receive: true, draft: true},
  }
  record(s, consent ? '已核对主持人许可与参会范围。' : '主持人未许可，跳过转写。')
  if (closed) finish(s)
  return settle(s)
}
export const initial = () => open('standard', true, true, true, true)

export function apply(state: State, command: Record<string, unknown>, actor: string): State {
  const parsed = cmdSchema.safeParse(command)
  if (!parsed.success) return fail(400, '会议操作参数无效')
  const cmd = parsed.data
  const s = structuredClone(state)
  if (actor !== 'director') {
    if (actor !== 'legal' && actor !== 'lin') return fail(403,'无权操作该会议')
    if (!s.consent || !s.invited[actor === 'legal' ? 'legal':'sales']) return fail(403, '会议未授权')
    if (!(actor === 'legal' && cmd.op === 'approve' || actor === 'lin' && cmd.op === 'acknowledge')) return fail(403, '只能办理本岗位事项')
  }
  if (cmd.op === 'start') return open(cmd.sample, cmd.sales, cmd.legal, cmd.consent, cmd.closed)
  if (s.revoked) return fail(409, '该会议已停用，请另开演练')
  if (cmd.op === 'revoke') {
    s.consent = false
    s.revoked = true
    s.accepted = []
    s.approvalFor = null
    s.seen = false
    s.log = []
    delete s.notifiedAt
    record(s, '已停止依赖本场转写的工作，相关内容不再展示。')
    return settle(s)
  }
  if (cmd.op === 'advance') advance(s)
  else if (cmd.op === 'finish') finish(s)
  else if (cmd.op === 'remove') {
    if (s.closed) return fail(409, '会议已结束')
    s.invited[cmd.role] = false
    if (!s.invited.sales && !s.invited.legal) s.accepted = []
    record(s, (cmd.role === 'sales' ? '销售' : '法务') + '管家已离会。')
  } else if (cmd.op === 'redeliver') {
    if (!s.accepted.length) return fail(409,'没有允许重放的事件')
    const previous = s.accepted.at(-1)!
    const original = sampleLines(s.sample).find(x => x.id === 'T' + previous.key.slice(-1))!
    s.accepted = ingestUtterance(s.accepted, transcript(original), s.consent)
    s.duplicates++
    record(s, '转写重复送达，按场次与发言标识去重。')
  } else {
    if (!s.closed || !s.consent || !(s.invited.sales || s.invited.legal)) return fail(409,'暂无可办理事项')
    switch (cmd.op) {
      case 'clock':
        if (s.at.startsWith('周二') && s.at.slice(-5) > cmd.time) return fail(409, '时钟不能倒退')
        s.at = '周二 ' + cmd.time
        record(s, '复查本次交付及提醒条件。')
        break
      case 'grant':
        s.grants[cmd.field] = cmd.enabled
        if (cmd.field === 'readContract' && !cmd.enabled) s.approvalFor = null
        record(s, ({readContract:'合同读取', disclose:'法务分享', remind:'进度提醒', receive:'销售接收', draft:'私人拟稿'})[cmd.field] + (cmd.enabled ? '已开启。' : '已关闭。'))
        break
      case 'amend':
        if (!s.grants.readContract || !s.decision?.legal.task) return fail(403, '需先取得有效核查任务和合同查阅权')
        if (cmd.stage !== (s.contract === 'original' ? 'draft' : s.contract === 'draft' ? 'effective' : null))
          return fail(409, '请重新核对合同版本')
        s.contract = cmd.stage
        if (cmd.stage === 'effective') s.approvalFor = null
        record(s, cmd.stage === 'draft' ? '收到补充协议草稿，原交期仍有效。' : '双方确认新版生效，旧意见停止使用。')
        break
      case 'approve':
        if (cmd.document !== documentId(s) || s.decision?.legal.status !== 'review' || !s.grants.readContract)
          return fail(409, '合同依据不完整、已核准或版本已变更')
        s.approvalFor = cmd.document
        record(s, '许宁已核准 ' + cmd.document + ' 的意见。')
        break
      case 'acknowledge':
        if (cmd.document !== documentId(s) || !s.decision?.sales.draft) return fail(409, '草稿不存在或已变更')
        if (s.seen) return s
        s.seen = true
        record(s, '林岚已查看私有草稿，未发送。')
    }
  }
  return settle(s)
}

export function view(s: State, actor: string) {
  const director = actor === 'director'
  const sales = director || (actor === 'lin' && s.consent && s.invited.sales)
  const legal = director || (actor === 'legal' && s.consent && s.invited.legal)
  if (!sales && !legal) return null
  if (s.revoked) return {at: s.at, revoked: true as const}
  const d = s.decision
  const canRead = s.consent && legal && s.grants.readContract && !!d?.legal.task
  return {
    at: s.at, closed: s.closed, consent: s.consent, revoked: false as const,
    lines: s.consent ? s.accepted.map(({line, key}) => ({...line, id:'T'+key.slice(-1)})) : [],
    ...(director && {
      sample:s.sample, invited:s.invited, grants:s.grants, duplicates:s.duplicates,
      log:s.log, count: sampleLines(s.sample).length, cursor:s.cursor,
    }),
    ...(legal && {legal: d?.legal, notifiedAt: s.notifiedAt, delivered: delivered(d)}),
    ...(canRead && {
      contract: s.contract, clause:s.contract === 'effective' ? effectiveClause : clause,
      document: documentId(s), deadline: s.contract === 'effective' ? '下周一' : '本周五 17:00',
    }),
    ...(sales && {sales: d?.sales, seen:s.seen, ...(d?.sales.draft && {draftFor:documentId(s)})}),
  }
}
export type MeetingView = NonNullable<ReturnType<typeof view>>
