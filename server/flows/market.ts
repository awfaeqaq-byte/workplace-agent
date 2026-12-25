import {z} from 'zod'
import {marketScenario, inspectMarket, fairScenario, marketDesk} from '../reference/market.mjs'

const modes = z.enum(['event','organic','base','incomplete','tie','empty'])
const external = z.enum(['verified','withdrawn','denied'])
const action = z.discriminatedUnion('op', [
  z.strictObject({op:z.literal('sample'), mode:modes}),
  z.strictObject({op:z.literal('review'), day:z.union([z.literal(30),z.literal(31)]), total:z.union([z.literal(34),z.literal(35)]),
    converted:z.number().int().min(0).max(35), callback:z.boolean()}),
  z.strictObject({op:z.literal('replay')}),
  z.strictObject({op:z.literal('deny')}),
  z.strictObject({op:z.literal('stop')}),
  z.strictObject({op:z.literal('inspect'), source:external}),
  z.strictObject({op:z.literal('validate'), rule:z.enum(['sync','zero'])}),
  z.strictObject({op:z.literal('trial')}),
  z.strictObject({op:z.literal('rollback')}),
])
type Mode = z.infer<typeof modes>
type External = z.infer<typeof external>
type Decision = {
  decision:string, title:string, detail:string, notify:boolean, region?:string, count?:number[], sharePct?:number[],
  tagged?:number[], totals?:number[], nextDay?:number, nextReviewAt?:string, resultKey?:string, coalesced?:boolean,
}
type Batch = {day:30|31, converted:number, total:34|35, callback:boolean}
type Fair = {
  current:Decision, batch?:Batch, snapshot:ReturnType<ReturnType<typeof marketDesk>['snapshot']>,
  delivered:number, replayed:number, denied:boolean, day:7|30|31
}
// Old, pre-audit snapshots carried the day on the batch. The clock must
// survive removal of restricted counts from both state and projections.
const fairDay = (fair:Fair) => fair.day ?? fair.batch?.day ?? (fair.denied ? 30 : 7)
type State = {
  mode:Mode, stopped:boolean, result:Decision, fair?:Fair, check?:ReturnType<typeof inspectSources>,
  test?:ReturnType<typeof runValidation>, trial:'stable'|'active'|'rolled-back',
  log:string[]
}
const fail = (statusCode:number,message:string):never => { throw Object.assign(new Error(message),{statusCode}) }

// Build the three test inputs as different business situations, not alternative titles
// on the same graph. The reference ranker must actually reject ties and missing totals.
function series(mode:Mode) {
  const input = marketScenario(mode === 'incomplete' ? 'organic' : (mode === 'tie' || mode === 'empty') ? 'event' : mode)
  if (mode === 'incomplete') input.tagsComplete = false
  if (mode === 'tie') {
    input.rows[1].count = [63,55,28]
    for (const row of input.rows) row.tagged = [0,0,0]
  }
  if (mode === 'empty') for (const row of input.rows) { row.count[1] = 0; row.tagged[1] = 0 }
  return input
}
function start(mode:Mode):State {
  const result:Decision = inspectMarket(series(mode))
  const s:State = {mode, result, stopped:false, trial:'stable', log:['收到经营汇总，未读取客户明细。',result.title + '。']}
  if (result.decision === 'wait') {
    const desk = marketDesk(fairScenario('d7'))
    s.fair = {current:desk.tick(), snapshot:desk.snapshot(), delivered:0, replayed:0, denied:false,day:7}
  }
  return s
}
export const initial = () => start('event')

function inspectSources(source:External) {
  if (source === 'denied') return {source, reads:0, title:'保留内部调查建议', detail:'没有公开检索授权。未检查外部市场，无法判断招标需求。'}
  const query = ['东南亚','冷链仓储','招标公告','招聘原文']
  const notices = source === 'verified'
    ? ['SEA-17','SEA-23','SEA-41'].map(id => ({id, version:1, expires:'2027-01-20', revoked:false}))
    : [{id:'SEA-17', version:2, expires:'2027-01-20', revoked:true},
      ...Array.from({length:3},()=>({id:'SEA-17', version:1, expires:'2027-01-20', revoked:false}))]
  const latest = new Map<string, typeof notices[number]>()
  for (const notice of notices) {
    const previous = latest.get(notice.id)
    if (!previous || notice.version > previous.version) latest.set(notice.id,notice)
  }
  const accepted = [...latest.values()].filter(row => !row.revoked && row.expires >= '2026-12-21').map(row=>row.id)
  const revoked = [...latest.values()].filter(row => row.revoked).map(row=>row.id)
  return {
    source, reads:1, query, accepted, revoked, hiring:2, records:notices,
    title:accepted.length ? '建议在经营会上讨论' : '撤掉招标依据',
    detail:accepted.length ? '请业务部门抽查询盘、核算新渠道配送成本。暂不建议新增拓展预算。'
      : '三条转载对应同一个已撤项目。仅保留招聘线索，先核查内部询盘质量。',
  }
}
function runValidation(rule:'sync'|'zero') {
  const samples = [
    {name:'渠道标签未同步', tagsComplete:false, authorized:true, expected:'incomplete'},
    {name:'已同步且确实为零', tagsComplete:true, authorized:true, expected:'verify'},
    {name:'已撤回汇总权限', tagsComplete:true, authorized:false, expected:'stop'},
  ]
  return {rule, results:samples.map(row => {
    const input = marketScenario('organic')
    Object.assign(input, {tagsComplete:row.tagsComplete, authorized:row.authorized})
    input.rows[0].region = '南区'
    input.rows[0].count = [32,43,52]
    // Compare an overbroad candidate with the batch-completeness check on held-out rows.
    if (rule === 'zero' && input.rows[0].tagged.every((x:number)=>x === 0)) input.tagsComplete = false
    const test = inspectMarket(input)
    return {name:row.name, actual:test.decision, passed:test.decision === row.expected}
  })}
}
function checkFair(fair:Fair, batch:Batch, duplicate = false) {
  if (fair.denied) return fail(403, '转化汇总尚未授权')
  const input = fairScenario(batch.callback ? 'both' : 'high')
  input.day = batch.day
  if (!('batch' in input)) return fail(409, '复查样本缺少历史基线')
  const currentBatch = { ...input.batch, total:batch.total, converted:batch.converted, version:'snapshot-' + batch.day }
  const desk = marketDesk({...input, batch:currentBatch}, fair.snapshot)
  const current:Decision = desk.tick()
  fair.snapshot = desk.snapshot()
  if (current.notify) fair.delivered++
  if (duplicate && current.decision === 'close' && current.resultKey === fair.current.resultKey) {
    fair.replayed++
    return
  }
  fair.current = current
  fair.day = batch.day
  fair.batch = batch
}
export function apply(state:State, cmd:Record<string,unknown>, actor:string): State {
  if (!['director','boss'].includes(actor)) return fail(403,'无权查看经营汇总')
  const parsed = action.safeParse(cmd)
  if (!parsed.success) return fail(400,'请核对经营分析参数')
  const a = parsed.data
  if (actor !== 'director' && !['trial','rollback','validate','stop'].includes(a.op))
    return fail(403,'仅演示员可调整样本')
  if (a.op === 'sample') return start(a.mode)
  if (state.stopped) return fail(409,'委托已停止，请重新建立演练')
  const s = structuredClone(state)
  const note = (text:string) => { s.log = [...s.log, text].slice(-20) }
  switch (a.op) {
    case 'stop': {
      if (s.fair) {
        const desk = marketDesk(fairScenario('stop'),s.fair.snapshot)
        desk.tick()
        s.fair = {snapshot:desk.snapshot(),current:{title:'已停止',detail:'',decision:'stop',notify:false},delivered:0,replayed:0,denied:true,day:fairDay(s.fair)}
      }
      s.result = inspectMarket({authorized:false})
      s.stopped = true
      s.log = []
      delete s.check
      delete s.test
      break
    }
    case 'review':
      if (!s.fair || s.fair.current.nextDay !== a.day) return fail(409,'本事项无对应的复查预约')
      if (a.converted > a.total) return fail(400,'转化数不能超过到齐数量')
      checkFair(s.fair, {day:a.day,total:a.total,converted:a.converted,callback:a.callback})
      note('第 ' + a.day + ' 天 · ' + s.fair.current.title + '。')
      break
    case 'replay':
      if (!s.fair?.batch || !s.fair.current.resultKey) return fail(409,'没有可重放的完整批次')
      checkFair(s.fair, s.fair.batch, true)
      note('已登记过相同批次，跳过重复提醒。')
      break
    case 'deny': {
      if (!s.fair) return fail(409,'暂无展会事项')
      if (s.fair.denied) return s
      const day = fairDay(s.fair)
      const desk = marketDesk(fairScenario('denied'),s.fair.snapshot)
      const current = day === 7
        ? {decision:'request',notify:false,title:'已关闭转化查阅',detail:'保留原委托，第 30 天复查前需另获转化查阅权。'}
        : desk.tick(day)
      s.fair = {current, snapshot:desk.snapshot(), delivered:0, replayed:0, denied:true, day}
      s.log = ['已关闭转化汇总查阅权，保留原委托。']
      break
    }
    case 'inspect':
      if (s.result.decision !== 'verify') return fail(409,'本轮无需外查')
      s.check = inspectSources(a.source)
      s.log = s.log.slice(0,2)
      note(s.check.title + '。')
      break
    case 'validate':
      if (s.trial === 'active') return fail(409, '已有试用规则，请先回退')
      s.test = runValidation(a.rule)
      note('校验候选规则，通过 ' + s.test.results.filter(r=>r.passed).length + ' / 3。')
      break
    case 'trial':
      if (!s.test?.results.every(r=>r.passed) || s.trial === 'active') return fail(409,'需先通过全部独立样本')
      s.trial = 'active'
      note('经营负责人批准模拟试用，限本地样本。')
      break
    case 'rollback':
      if (s.trial !== 'active') return fail(409,'暂未试用新规则')
      s.trial = 'rolled-back'
      note('已回退模拟试用，查阅范围不变。')
  }
  return s
}
export function view(s:State, actor:string) {
  if (!['director','boss'].includes(actor)) return null
  if (s.stopped) return {stopped:true as const}
  const input = series(s.mode)
  const rows = input.rows.map((row:{region:string,count:number[],tagged:number[]}) => ({
    region:row.region, count:row.count, tagged:input.tagsComplete ? row.tagged : null,
  }))
  const fair = s.fair
  return {
    stopped:false as const, mode:s.mode, rows, result:s.result, check:s.check,
    trial:s.trial, test:s.test, log:s.log,
    ...(fair && {fair:{
      current:fair.current, day:fairDay(fair),
      ...(fair.batch && {total:fair.batch.total, ...(fair.batch.total === 35 && {converted:fair.batch.converted})}),
      denied:fair.denied, delivered:fair.delivered, replayed:fair.replayed,
    }}),
  }
}
export type MarketView = NonNullable<ReturnType<typeof view>>
