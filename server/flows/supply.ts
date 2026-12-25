/** A2 / A2a / A8. The two stock questions use different units and mandates.
 *  Only the current item's approved quantities and unit are included in each decision. */
import { z } from 'zod'
import { matchesPlatformRecord } from './bid.ts'

// Reference clock, labels, OA replies and notes extracted from the provided
// v0.14 HTML (A2a, common + frames.before/after/limited). No DOM replay.
const frames = [
  ["08:30","算缺口","尚未发单","两位管家独立为各自部门工作。乙仓库存足够，继续跟踪船期。"],
  ["08:34","发工单","申请核查","沿用企业工单。由财务接下核查，采购仍负责询价。"],
  ["08:41","看答复","可申请","“可申请”还要走预算审批。财务没有批准发信或下采购单。"],
  ["08:47","审文稿","核查完成","此时如果管家尝试发送，后台应拦截。周恺只批准了文稿。"],
  ["08:50","待发","原单留档","现在已经有代发权。若库存此时改变，原版本的审批还能覆盖新数量吗？"],
  ["08:51","重审","重核费用","原稿没有发出。v1 的批准和代发许可都不能沿用到 v2，乙仓仍按原计划跟进。"],
  ["08:50","已受理","原单留档","保存原动作编号与回执。平台受理不能证明供应商已阅读，也没有形成采购订单。"],
  ["08:51","拟更正","重核费用","原动作已经发生。更正函要重审并单独获准代发，不能删除原回执再发一遍。"],
  ["08:41","仅状态","已核查","如果采购只能读状态，流程就停在这里。没有预算结论、询价批准或代发动作。"]
] as const
const rate = 2 // illustrative CNY per expedited unit, displayed explicitly
const purpose = '加急预算核查'
const recipient = '指定供应商 S-42'
const signs = ['actionId','ticket','stockRevision','version','quantity','recipient','kind'] as const

type Phase = 'risk' | 'waiting' | 'status' | 'review' | 'approved' | 'queued' |
  'uncertain' | 'accepted' | 'sufficient' | 'manual' | 'stopped'
type Material = {
  ticket: string; stockRevision: number; quantity: number; recipient: string
  version: number; kind: '询价单' | '更正函'
}
type Row = Material & {
  actionId: string; status: 'queued' | 'cancelled' | 'uncertain' | 'accepted'
  checks: number; receipt?: { id: string; at: string }
}
type ClockLog = { clock: string; title: string; detail: string }
type Share = 'confirmed' | 'inquiry' | 'partial'
export interface State {
  revision: number
  phase: Phase
  supply: number
  stockRevision: number
  arrival: number
  share: Share
  // Disclosure belongs to the PO-42 mandate, independent of stock recalculation.
  financeDisclosure: 'status' | 'advice'
  draft: Material | null
  approval: Material | null
  grant: Material | null
  lastVersion: number
  outbox: Row[]
  trail: ClockLog[]
  elapsed: number
}
const initialMinute = 8*60 + 30
const hhmm = (minutes: number) => String(Math.floor(minutes / 60) % 24).padStart(2,'0') + ':' +
  String(minutes % 60).padStart(2,'0')
const toMinute = (time: string) => Number(time.slice(0,2)) * 60 + Number(time.slice(3))
function record(s: State, slot: number, detail?: string, title?: string) {
  const frame = frames[slot]
  s.elapsed = Math.max(toMinute(frame[0]),s.elapsed + (slot === 6 && s.elapsed===530 ? 0 : 1))
  s.trail = [...s.trail, {clock:hhmm(s.elapsed),title:title ?? frame[1],detail:detail ?? frame[3]}].slice(-30)
}
export function initial(): State {
  const s: State = {
    revision:1, phase:'risk', supply:0, stockRevision:1, arrival:930, share:'confirmed', financeDisclosure:'advice',
    draft:null, approval:null, grant:null, lastVersion:0, outbox:[], trail:[], elapsed:initialMinute-1,
  }
  record(s,0)
  return s
}
export function balance(stock: number, committed: number, inbound: number, days=7, daily=100) {
  const available = stock - committed + inbound
  const need = days * daily
  return {available, need, missing:Math.max(0,need - available), excess:Math.max(0,available - need)}
}
const warehouseA = (s: State) => balance(400,0,s.supply)
const warehouseB = () => balance(1200,0,0)

type Commitment = {
  id:string; quantity:number; confirmed:boolean; model:string; warehouse:string
}
const first: Commitment = {id:'a',quantity:80,confirmed:true,model:'T',warehouse:'X'}
const second: Commitment = {id:'b',quantity:60,confirmed:true,model:'T',warehouse:'X'}

/** Unauthorized rows never reach the sum. An incomplete projection must not
 *  be reported as a complete answer with zero for the hidden quantities. */
export function conflict(rows: Commitment[], complete: boolean, arrival: number) {
  const confirmed = rows.filter(r => r.confirmed && r.model === 'T' && r.warehouse === 'X')
  const unique = new Map(confirmed.map(r=>[r.id,r]))
  const visible = [...unique.values()].reduce((n,r)=>n+r.quantity,0)
  const inspectionMinutes = 45
  const due = 16*60
  const ready = arrival + inspectionMinutes
  const onTime = ready <= due
  const available = 100 + (onTime ? 50 : 0)
  const gap = complete ? Math.max(0,visible - available) : null
  return {
    visible, total:complete ? visible : null, gap, onTime, available, arrival,
    arrivalLabel:hhmm(arrival), ready:hhmm(ready), inspectionMinutes, due:hhmm(due),
    latestArrival:hhmm(due-inspectionMinutes), transferBy:gap ? hhmm(due-15-90) : null,
  }
}
function projectedConflict(s: State) {
  const partial = s.share === 'partial'
  const rows = partial ? [first] : [first, {...second,confirmed:s.share === 'confirmed'}]
  return conflict(rows,!partial,s.arrival)
}
const sameDocument = (a: Material | null, b: Material | null) =>
  !!a && !!b && signs.every(k=>k === 'actionId' || a[k] === b[k])

function statusOnly(s:State) {
  // Older snapshots did not store this flag. Do not infer permission from
  // a change to the purchase phase, or from the absence of visible history.
  return s.phase==='status' || s.financeDisclosure!=='advice'
}
const canExample = (s:State) => !statusOnly(s) && s.phase==='risk' &&
  s.supply===0 && !s.outbox.length && !s.lastVersion

const spec = z.strictObject({
  type:z.enum(['restock','arrival','share','ask','answer','status','disclose','approve','grant','dispatch',
    'timeout','match','mismatch','stopA','example']),
  expectedRevision:z.int().positive(),
  count:z.int().min(0).max(600).optional(), minute:z.int().min(13*60).max(17*60).optional(),
  mode:z.enum(['confirmed','inquiry','partial']).optional(),
  version:z.int().positive().optional(), stockRevision:z.int().positive().optional(),
  scenario:z.enum(['before','after','limited']).optional(),
})
function fail(statusCode: number, message: string): never {throw Object.assign(new Error(message),{statusCode})}
function requireState(ok: unknown): asserts ok {
  if (!ok) fail(409,'库存、审批或办理状态已经变化。请读取最新记录。')
}
function material(s: State): Material {
  return {
    ticket:'PO-42', version:s.lastVersion, stockRevision:s.stockRevision, recipient,
    quantity:warehouseA(s).missing,
    kind:s.outbox.some(row=>row.status==='accepted') ? '更正函' : '询价单',
  }
}
function isCurrent(s: State, doc: Material | null) {
  return sameDocument(doc, material(s))
}
function invalidate(s: State) {
  s.approval = s.grant = s.draft = null
  const row = s.outbox.at(-1)
  if (row?.status === 'queued') row.status = 'cancelled'
}
function recalculate(s: State) {
  const submitted = s.outbox.findLast(row=>row.status === 'accepted')
  const missing = warehouseA(s).missing
  const old = s.draft
  invalidate(s)
  if (!missing && !submitted) {
    s.phase = 'sufficient'
    record(s,5,'甲仓已覆盖七天用量，撤回待审询价。乙仓继续跟踪船期。','撤回询价')
    return
  }
  if (submitted && submitted.quantity === missing) {
    s.phase = 'accepted'
    record(s,6,'当前缺口与原平台受理数量一致，沿用原回执。','沿用回执')
    return
  }
  if (submitted) {
    s.phase='waiting'
    record(s,7, '保留 ' + submitted.receipt?.id + '。' + (missing ?
      '按 ' + missing + ' 件重核费用，更正函需单独审批和授权。' : '缺口已补齐，另行申请撤销原询价。'))
  } else if (old) {
    s.phase='waiting'
    record(s,5,'拦截 v' + old.version + '，按 ' + missing + ' 件重核加急预算。旧批准与代发许可均已失效。')
  } else {
    s.phase='risk'
    record(s,0,'甲仓仍缺 ' + missing + ' 件。按当前库存核对预算。','重算缺口')
  }
}
function acceptReceipt(s: State, row: Row, wrong = false) {
  const at = new Date(Date.parse('2026-12-22T00:00:00+08:00')+(s.elapsed===530 ? 530 : s.elapsed+1)*60_000).toISOString()
  const receipt = { ...row, at, success:true, version:wrong ? row.version + 1 : row.version }
  if (!matchesPlatformRecord(row, receipt, signs)) {
    row.checks++
    record(s,6,'回执材料版本不符，保留原动作，未重复提交。','等待核实')
    if (row.checks >= 3) s.phase='manual'
    return
  }
  row.status = 'accepted'
  row.receipt = {id:row.actionId,at}
  s.phase='accepted'
  s.grant=null
  record(s,6)
  if (row.stockRevision !== s.stockRevision) recalculate(s)
}

export function apply(state: State, cmd: Record<string, unknown>, actor: string): State {
  if (actor !== 'director' && actor !== 'buyer') fail(404,'未找到记录。')
  const parsed = spec.safeParse(cmd)
  if (!parsed.success) fail(400,'请核对到仓时刻、补货量和版本。')
  const c = parsed.data
  const s = structuredClone(state)
  if (actor !== 'director' && ['status','disclose','share','timeout','mismatch','example'].includes(c.type)) {
    fail(403,'此条件仅供演示员切换。')
  }
  if (c.type==='answer' && statusOnly(s)) fail(403,'当前只允许查阅核查状态，请等待财务补充披露。')
  requireState(s.revision === c.expectedRevision)
  if (c.type === 'example') {
    requireState(canExample(s) && c.scenario)
    const sequence = c.scenario==='limited' ? ['ask','status'] : ['ask','answer','approve','grant']
    if (c.scenario==='after') sequence.push('dispatch')
    let next = s
    for(const type of sequence) next=apply(next,{type,expectedRevision:next.revision,
      stockRevision:next.stockRevision, ...(next.draft?{version:next.draft.version}:{})},actor)
    return next
  }
  if (c.type === 'arrival' || c.type === 'share') {
    if (c.type==='arrival') {
      if(c.minute===undefined) fail(400,'缺少到仓时刻。')
      s.arrival=c.minute
    } else {
      if(!c.mode) fail(400,'缺少订单条件。')
      s.share=c.mode
    }
    s.revision++
    return s
  }
  requireState(s.phase !== 'stopped')
  s.revision++
  if (['approve','grant','dispatch','timeout'].includes(c.type)) {
    requireState(c.version === s.draft?.version && c.stockRevision === s.stockRevision && isCurrent(s,s.draft))
  }
  switch(c.type) {
    case 'stopA':
      invalidate(s)
      s.phase='stopped'
      break
    case 'restock':
      if(c.count===undefined) fail(400,'缺少按时入库件数。')
      if (c.count===s.supply) return state
      s.supply=c.count
      s.stockRevision++
      if (s.phase==='uncertain' || s.phase==='manual') {
        record(s,5,'库存已变化，先核实原编号的受理状态。','暂停更正')
      } else recalculate(s)
      break
    case 'ask':
      requireState(s.phase==='risk' && warehouseA(s).missing>0)
      s.phase='waiting'
      record(s,1)
      break
    case 'status':
      requireState(s.phase==='waiting')
      s.financeDisclosure='status'
      s.phase='status'
      record(s,8)
      break
    case 'disclose':
    case 'answer':
      requireState(s.phase==='waiting' || s.phase==='status')
      if (c.type==='disclose') {
        requireState(statusOnly(s))
        s.financeDisclosure='advice'
        record(s,2,'财务允许采购查阅本工单的核查意见。','补充披露')
      }
      s.phase='review'
      s.lastVersion++
      s.draft=material(s)
      record(s,2,frames[2][3],'取得预算意见')
      break
    case 'approve':
      requireState(s.phase==='review' && s.draft)
      s.approval={...s.draft}
      s.phase='approved'
      record(s,3)
      break
    case 'grant':
      requireState(s.phase==='approved' && s.draft && isCurrent(s,s.approval))
      s.phase='queued'
      s.grant={...s.draft}
      s.outbox.push({...s.draft,actionId:'M-'+(42+s.outbox.length),status:'queued',checks:0})
      record(s,4,'周恺另行许可本次代发。发送前需重核库存与收件人。')
      break
    case 'timeout':
    case 'dispatch': {
      const row=s.outbox.at(-1)
      requireState(s.phase==='queued' && row?.status==='queued' && isCurrent(s,row) &&
        isCurrent(s,s.approval) && isCurrent(s,s.grant))
      s.grant=null
      if(c.type==='timeout'){
        row.status='uncertain'
        s.phase='uncertain'
        record(s,6,'先核实 '+row.actionId+' 的收件记录，不得重新发送。','平台超时')
      } else acceptReceipt(s,row)
      break
    }
    case 'match':
    case 'mismatch': {
      const row=s.outbox.at(-1)
      requireState((s.phase==='uncertain'||s.phase==='manual') && row?.status==='uncertain')
      acceptReceipt(s,row,c.type==='mismatch')
      break
    }
  }
  return s
}

function purchaseView(s:State) {
  if (s.phase==='stopped') return null
  const a=warehouseA(s)
  const restricted=statusOnly(s)
  const row=s.outbox.at(-1)
  const sent=s.outbox.findLast(r=>r.status==='accepted')
  const budgetQuantity = row?.status === 'uncertain' ? row.quantity : a.missing
  const financialRequest = ['risk','sufficient'].includes(s.phase) ? null : {
    id:'PO-42', purpose, amount: budgetQuantity*rate, due:'当日 10:00',
    reply:s.phase==='status'?frames[8][2] : s.draft&&!restricted?frames[2][2] : '等待答复',
  }
  return {
    ...a, stock:400, supply:s.supply, stockRevision:s.stockRevision, phase:s.phase, rate,
    financialRequest, draft:s.draft, approved:sameDocument(s.approval,s.draft),
    authorized:!!s.grant && isCurrent(s,s.grant),
    action:row, accepted:sent, trail:s.trail.filter(r=>!restricted||r.title!=='取得预算意见').reverse(),
    canExample:canExample(s), statusOnly:restricted,
  }
}
export function view(s: State, actor: string) {
  if (actor !== 'director' && actor !== 'buyer') return null
  return {
    revision:s.revision, demo:actor==='director', a:purchaseView(s), b:warehouseB(),
    comparison:projectedConflict(s), ...(actor==='director' ? { share:s.share } : {}),
    ...(actor==='director' && s.share==='confirmed' ? { breakdown:[first.quantity,second.quantity] } : {}),
  }
}
export type SupplyDesk = NonNullable<ReturnType<typeof view>>
