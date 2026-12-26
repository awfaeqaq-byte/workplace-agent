import {z} from 'zod'
import {decidePrice, priceModes, quoteScenes, registerQuote, replayQuote, samplePrice} from '../reference/pricing.mjs'

const samples = z.enum(['base','swap','neither','wait','late','delay','edit','revoked'])
const wakes = z.enum(['same','conflict','corrected','narrow','due','off','vendor','internal'])
const command = z.discriminatedUnion('op', [
  z.strictObject({op:z.literal('sample'), mode:samples}),
  z.strictObject({op:z.literal('estimate'), liters:z.number().int().min(100).max(5000), deltaFen:z.number().int().min(-200).max(300)}),
  z.strictObject({op:z.literal('grant'), draft:z.boolean()}),
  z.strictObject({op:z.literal('wake'), event:wakes}),
  z.strictObject({op:z.literal('refresh')}),
  z.strictObject({op:z.literal('review'), revision:z.number().int().positive()}),
])
type Mode = z.infer<typeof samples>
type Decision = {
  status:'verified'|'skip'|'wait'|'recheck'|'stop'|'ask'
  externalReads:number
  draft:boolean
  notify:'none'|'owner'|'digest'
  sendQuote:false
  delta?:number
  margin?:number
  lane?:string
  evidence?:string[]
  reviewAt?:number
}
type Queue = {
  caseId:string, revision:number, pending:string[], reviewAt:number|null, scope:string[],
  missing:string|null, status:'waiting'|'review'|'locked'|'stopped'|'manual', evidence:string[], runs:number, notice:string|null,
  conflict?:{vendorFen:number,internalFen:number}|null
}
type State = {
  mode:Mode, liters:number, deltaFen:number, permitDraft:boolean, revision:number, refreshed:boolean, reviewed:boolean,
  queue?:Queue, at:number, decision:Decision, history:{at:number,text:string}[]
}
const fail = (statusCode:number, message:string):never => { throw Object.assign(new Error(message), {statusCode}) }

function terms(s: Pick<State,'mode'|'liters'|'refreshed'>) {
  const options = {...samplePrice, ...priceModes[s.mode]}
  return options.quotes.map(q => ({ ...q, liters:s.liters, ...(s.refreshed && {revision:2, fuel:'locked'}) }))
}
function calculate(s: Pick<State,'mode'|'liters'|'deltaFen'|'permitDraft'|'at'|'refreshed'>, restored = false) {
  const options = {...samplePrice, ...priceModes[s.mode]}
  const notice = restored ? {...samplePrice.notice, rev:3} : options.notice
  const decision = decidePrice({
    ...options, quotes:terms(s), permitDraft:s.permitDraft, now:s.at,
    termsRevision:s.refreshed ? 2 : samplePrice.termsRevision,
    notice:notice && {...notice, priceDeltaFen:s.deltaFen},
  }) as Decision
  if (restored && decision.status === 'verified') decision.evidence?.push('K9')
  return decision
}
function start(mode: Mode) {
  const inputs = {mode, liters:samplePrice.quotes[1].liters, deltaFen:samplePrice.notice.priceDeltaFen, permitDraft:true, at:samplePrice.now, refreshed:false}
  const decision = calculate(inputs)
  const s:State = { ...inputs, revision:1, reviewed:false, decision, history:[] }
  if (decision.status === 'wait') {
    s.queue = registerQuote() as Queue
    s.history.push({at:s.at, text:'未取得适用的生效通知。订阅 S8 调价与 K9 核价，最迟 08:30 复查。'})
  } else if (decision.status !== 'stop') {
    s.history.push({at:s.at, text: decision.status === 'skip' ? '两条线均已锁价，跳过外查。'
      : decision.status === 'recheck' ? '计价条款已换版，旧试算失效。' : '已核对纪要、线路归属和生效日，仅读取一次供应商原文。'})
  }
  return s
}

export const initial = () => start('base')
function queueNotice(s:State) {
  if (s.queue?.status !== 'review') return s.queue?.notice ?? null
  if (s.reviewed) return null
  return s.decision.draft ? '试算稿待核对' : '试算结果待核对'
}
export function apply(state:State, cmd:Record<string,unknown>, actor:string):State {
  if (!['director','lin'].includes(actor)) return fail(403,'无权查看该报价')
  const parsed = command.safeParse(cmd)
  if (!parsed.success) return fail(400, '请核对试算参数')
  const action = parsed.data
  if (actor !== 'director' && !['estimate','review'].includes(action.op)) return fail(403, '仅演示员可变更样本和事件')
  if (action.op === 'sample') return start(action.mode)
  const s = structuredClone(state)
  if (s.decision.status === 'stop') return fail(409, '委托已停止')
  const note = (text:string) => { s.history = [...s.history,{at:s.at, text}].slice(-24) }
  if (action.op === 'review') {
    if (s.decision.status !== 'verified' || s.revision !== action.revision) return fail(409,'试算已失效，请重读最新版本')
    if (!s.reviewed) note('林岚已核对试算。仍未对外报价。')
    s.reviewed = true
    if (s.queue) s.queue.notice = queueNotice(s)
    return s
  }
  if (action.op === 'refresh') {
    if (s.decision.status !== 'recheck') return fail(409, '没有待核对的新版条款')
    s.refreshed = true
    s.decision = calculate(s)
    note('已读取第 2 版条款。乙线改为锁价，无需再试算。')
  }
  if (action.op === 'estimate') {
    if (s.decision.status !== 'verified') return fail(409,'尚无已核实的调价依据')
    s.liters = action.liters
    s.deltaFen = action.deltaFen
    s.decision = calculate(s,s.queue?.status === 'review')
    note('用假设参数重新试算，原通知及正式报价未修改。')
  }
  if (action.op === 'grant') {
    if (!['verified','wait'].includes(s.decision.status)) return fail(409,'当前无拟稿任务')
    s.permitDraft = action.draft
    if (s.decision.status === 'verified') s.decision = calculate(s, s.queue?.status === 'review')
    note(action.draft ? '已允许私下备稿。' : '已关闭拟稿，旧稿不再展示。')
  }
  if (action.op === 'wake') {
    if (!s.queue) return fail(409,'当前没有已登记的复查')
    const ev = action.event
    const messages = ev === 'vendor' ? ['S8'] : ev === 'internal' ? ['K9'] : quoteScenes[ev]
    const at = ev === 'due' ? 510 : ev === 'corrected' ? 500 : 490
    const next:Queue = replayQuote(s.queue, messages, at)
    if (s.queue.status !== 'waiting' || JSON.stringify(next) === JSON.stringify(s.queue)) return s
    s.queue = next
    s.at = at
    if (next.status === 'review') {
      s.decision = calculate(s,true)
      note('S8 第 3 版与 K9 均已核实。合并为一次复查，取消 08:30 预约。')
    } else if (next.status === 'manual') {
      s.decision = {status:'ask', draft:false, notify:'owner', externalReads:0, sendQuote:false}
      note('距交付剩 30 分钟，缺少一致的两份依据。改由林岚核价。')
    } else if (next.status === 'stopped' || next.status === 'locked') {
      s.decision = {status:next.status === 'locked' ? 'skip':'stop', draft:false, notify:'none', externalReads:0, sendQuote:false}
      s.history = []
      note(next.status === 'locked' ? '范围已收窄为甲线，旧回调与复查点均已取消。' : '经办人叫停，取消全部订阅与待发通知。')
    } else if (next.conflict) {
      note('S8 为每升 0.40 元，K9 为 0.30 元。两份依据不一致，保留 08:30 复查。')
    } else {
      note('已记录 ' + next.evidence.join('、') + '。还需 ' + next.pending.join('、') + '，保留原预约。')
    }
  }
  s.reviewed = false
  if (s.queue) s.queue.notice = queueNotice(s)
  s.revision++
  return s
}

export function view(s:State, actor:string) {
  if (!['director','lin'].includes(actor)) return null
  if (s.decision.status === 'stop') return actor === 'director'
    ? {stopped:true as const, mode:s.mode, at:s.at, revision:s.revision, caseId:s.queue?.caseId ?? null,
      reason:s.mode === 'revoked' ? '投递前撤回权限，原结果不再投递。' : '经办人已叫停，订阅和复查均已取消。'}
    : null
  const changed = s.queue?.status === 'locked'
  const options = {...samplePrice, ...priceModes[s.mode]}
  const query = s.decision.externalReads ? 'S8 · 柴油 · 周二 09:00 前生效' : null
  const verified = s.decision.status === 'verified'
  return {
    stopped:false as const, mode:s.mode, at:s.at, decision:s.decision, reviewed:s.reviewed, revision:s.revision,
    history:s.history, queue:s.queue && {...s.queue,notice:queueNotice(s)}, deadline:options.deadline, rateAt:options.rateAt, permitDraft:s.permitDraft,
    terms:terms(s).filter(q => !changed || q.lane === '甲').map(q => ({lane:q.lane, fuel:q.fuel, revision:q.revision, contractId:q.lane==='甲'?'QA':'QB'})),
    query, notice: verified || (s.mode === 'late' && !changed) || s.queue?.evidence.includes('S8') ?
      {revision:s.queue?.evidence.includes('S8') ? 3 : 2, effective:s.mode==='late' && !s.queue?.evidence.includes('S8') ? 600 : 420,
      deltaFen:samplePrice.notice.priceDeltaFen} : null,
    ...(verified && {liters:s.liters, deltaFen:s.deltaFen, original:samplePrice.quotes[1].margin,
      hypothetical:s.liters !== samplePrice.quotes[1].liters || s.deltaFen !== samplePrice.notice.priceDeltaFen}),
  }
}
export type PricingView = NonNullable<ReturnType<typeof view>>
