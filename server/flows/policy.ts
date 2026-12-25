import { z } from 'zod'

const pageNames = { retail:'零售下单', fleet:'批量订购', renewal:'服务续订' } as const
const pageIds = ['retail','fleet','renewal'] as const
type PageID = typeof pageIds[number]
type Fee = {id:string, name:string, fen:number}
type Element = ({kind:'fee'} & Fee | {kind:'sum', fen:number} | {kind:'confirm' | 'paid'}) & {hidden?:boolean}
type Capture = {
  id:PageID, name:string, build:string, expected:Fee[], elements:Element[],
}
type Verdict = {pass:boolean, defects:string[], expectedFen:number, observedFen:number|null}
type Result = Capture & Verdict
const announcement = {
  article: 7, version: 2, scope: '订单确认页', effectiveAt: '2026-12-21',
  details: '确认前', total: '确认前',
} as const
const draft = { article: 7, version: 1, scope: '订单确认页', deadline: '2026-12-15' }
const oldStandard = {version:'3.5', details:'确认前', total:'支付后'} as const
const newStandard = {version:'3.6', details:'确认前', total:'确认前'} as const
const patchOptions = z.enum(['complete','wrong','hidden','partial'])
const args = z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('sample'),stage:z.enum(['draft','effective'])}),
  z.strictObject({op:z.literal('adopt')}),
  z.strictObject({op:z.literal('approve'),article:z.literal(announcement.article),
    announcementVersion:z.literal(announcement.version),internal:z.literal(oldStandard.version)}),
  z.strictObject({op:z.literal('test'),variant:patchOptions}),
  z.strictObject({op:z.literal('register'),build:z.string().max(32),stale:z.boolean()}),
  z.strictObject({op:z.literal('verify'),release:z.string().max(32),page:z.enum(pageIds)}),
])
type RecordEntry = {at:string, text:string}
type State = {
  stage:'draft'|'effective', revisionApproved:boolean,
  initial:Result[],
  tests: {build:string, variant:z.infer<typeof patchOptions>, pages:Result[]}[],
  releases: {id:string,build:string,screens:Capture[],reviewed:Result[]}[],
  log:RecordEntry[]
}
export function compareStandard(asOf:string,scope:string,internal:{details:string,total:string}) {
  const inScope = scope===announcement.scope && asOf>=announcement.effectiveAt
  return {
    inScope,
    detailsMismatch:inScope && internal.details!==announcement.details,
    totalMismatch:inScope && internal.total!==announcement.total,
  }
}
const fail = (statusCode:number,message:string):never => {throw Object.assign(new Error(message),{statusCode})}
const clone = <T>(value:T):T => structuredClone(value)
const data:Record<PageID,Fee[]>={
  retail:[{id:'product',name:'商品金额',fen:19200},{id:'shipping',name:'配送费',fen:800}],
  fleet:[{id:'product',name:'批量货款',fen:126000},{id:'shipping',name:'运费',fen:5600},{id:'handling',name:'装卸费',fen:900}],
  renewal:[{id:'service',name:'服务费',fen:29900},{id:'support',name:'支持费',fen:4500}],
}

// Examine the exact element order rendered by the mock checkout. Reconcile the
// displayed lines against a separate invoice before accepting the visible total.
export function inspectOrder(screen:Capture):Verdict {
  const defects:string[]=[]
  const visible = screen.elements.filter(part=>!part.hidden)
  const confirm = visible.findIndex(part=>part.kind==='confirm')
  const paid = visible.findIndex(part=>part.kind==='paid')
  const before = confirm < 0 ? [] : visible.slice(0,confirm)
  const rows = before.filter(part=>part.kind==='fee')
  const sums = before.filter(part=>part.kind==='sum')
  const expectedFen = screen.expected.reduce((sum,line)=>sum+line.fen,0)
  if (confirm<0 || (paid>=0 && paid<confirm)) defects.push('确认步骤缺失或顺序错误')
  if (!screen.expected.length || rows.length !== screen.expected.length ||
    screen.expected.some(row=>!Number.isSafeInteger(row.fen) || row.fen<0 ||
      rows.filter(cell=>cell.id===row.id && cell.name===row.name && cell.fen===row.fen).length!==1))
    defects.push('确认前的费用明细与账单不符')
  if (sums.length===0) defects.push(visible.some(item=>item.kind==='sum') ? '确认后才显示合计' : '确认前未显示合计')
  else if (sums.length>1) defects.push('确认前有多项合计，口径不清')
  else if (!Number.isSafeInteger(expectedFen) || sums[0].fen !== expectedFen) defects.push('合计金额与账单不符')
  return {pass:!defects.length, defects, expectedFen, observedFen:sums[0]?.fen ?? null}
}
const audit = (screen:Capture):Result=>({...clone(screen),...inspectOrder(screen)})
function order(id:PageID):Capture {
  const expected = clone(data[id])
  const screen:Capture={id,name:pageNames[id],build:'WEB-17',expected,elements:expected.map(line=>({kind:'fee',...line}))}
  const sum:Element = {kind:'sum',fen:expected.reduce((value,row)=>value+row.fen,0)}
  if(id==='retail') screen.elements.push(sum)
  screen.elements.push({kind:'confirm'},{kind:'paid'})
  if(id==='fleet') screen.elements.push(sum)
  return screen
}
function patchPage(id:PageID,build:string,variant:z.infer<typeof patchOptions>):Capture {
  const screen=order(id)
  screen.build=build
  if(id==='retail' || (id==='renewal' && variant==='partial'))return screen
  const visibleFees=screen.elements.filter(row=>row.kind==='fee')
  const total=visibleFees.reduce((n,row)=>n+row.fen,0)+(id==='renewal' && variant==='wrong' ? 100 : 0)
  screen.elements=[...visibleFees,{kind:'sum',fen:total,hidden:id==='renewal' && variant==='hidden'}, {kind:'confirm'},{kind:'paid'}]
  return screen
}
function note(s:State,text:string) {
  const clock=9*60+5*s.log.length
  s.log.push({at:String(Math.floor(clock/60)).padStart(2,'0')+':'+String(clock%60).padStart(2,'0'),text})
}
function start(stage:State['stage']):State {
  const s:State={stage, revisionApproved:false, initial:[],tests:[],releases:[],log:[]}
  if(stage==='draft') note(s,'登记征求意见稿，等待正式版本。')
  else inspectInitial(s)
  return s
}
function inspectInitial(s:State) {
  const comparison=compareStandard('2026-12-21','订单确认页',oldStandard)
  if (!comparison.inScope || !comparison.totalMismatch) return fail(409,'无适用的时点差异')
  s.stage='effective'
  s.initial=pageIds.map(id=>audit(order(id)))
  note(s,'已核实公告第 2 版生效，核对 3 个测试页，发现 '+s.initial.filter(row=>!row.pass).length+' 处缺口。')
}
const issueIds = (s:State) => s.initial.filter(row=>!row.pass).map(row=>row.id)
function isClosed(s:State) {
  const last=s.releases.at(-1)
  return !!last && last.build===s.tests.at(-1)?.build && issueIds(s).every(id=>last.reviewed.some(row=>row.id===id && row.pass && row.build===last.build))
}
export const initial=()=>start('effective')

export function apply(state:State,cmd:Record<string,unknown>,actor:string):State {
  if(!['director','legal'].includes(actor))return fail(403,'无权处理此政策')
  const parsed = args.safeParse(cmd)
  if(!parsed.success)return fail(400,'检查参数无效')
  const a=parsed.data
  if(actor!=='director' && a.op!=='approve')return fail(403,'法务仅能核准制度修订稿')
  if(a.op==='sample')return start(a.stage)
  const s=clone(state)
  const test=s.tests.at(-1)
  const release=s.releases.at(-1)
  if(a.op==='adopt'){
    if(s.stage!=='draft')return fail(409,'已登记正式公告')
    inspectInitial(s)
    return s
  }
  if(s.stage!=='effective')return fail(409,'尚无适用的生效条款')
  if(a.op==='approve'){
    if(s.revisionApproved)return fail(409,'修订稿已核准')
    s.revisionApproved=true
    note(s,'按公告 v'+a.announcementVersion+' 第 '+a.article+' 条核准模拟制度 '+a.internal+' → '+newStandard.version+' 条，确认前展示明细及合计。')
    return s
  }
  if(!s.revisionApproved)return fail(409,'请法务先核准修订稿')
  if(a.op==='test'){
    if(isClosed(s))return fail(409,'已完成全部复核')
    if(test && test.pages.every(p=>p.pass) && !(release?.build===test.build && release.reviewed.some(row=>!row.pass)))
      return fail(409,'当前测试已通过，请先检查本次发布')
    const build='WEB-'+(18+s.tests.length)
    const pages=pageIds.map(id=>audit(patchPage(id,build,a.variant)))
    s.tests.push({build,variant:a.variant,pages})
    note(s,build+' 测试版通过 '+pages.filter(row=>row.pass).length+' / '+pages.length+' 页，保存页面快照。')
  }
  if(a.op==='register'){
    if(!test || a.build!==test.build || test.pages.some(row=>!row.pass))return fail(409,'请先通过当前版本的全部测试页')
    if(release?.build===a.build)return fail(409,'本版已登记，无需重复')
    const id='REL-'+String(s.releases.length+1).padStart(2,'0')
    const screens=pageIds.map(page=>a.stale && page==='renewal' ? order(page):patchPage(page,a.build,test.variant))
    s.releases.push({id,build:a.build,screens,reviewed:[]})
    note(s,'登记模拟发布 '+id+'，开始逐页复核 '+a.build+'。')
  }
  if(a.op==='verify'){
    if(!release || release.id!==a.release || release.build!==test?.build)return fail(409,'发布记录不匹配，请核对最新版本')
    if(!issueIds(s).includes(a.page))return fail(409,'该页未登记原始问题')
    if(release.reviewed.some(row=>row.id===a.page))return s
    const screen=release.screens.find(row=>row.id===a.page)
    if(!screen)return fail(409,'缺少页面快照')
    const result=audit(screen)
    if(screen.build!==release.build){
      result.pass=false
      result.defects.unshift('页面版本与发布记录不符')
    }
    release.reviewed.push(result)
    note(s,result.name+' · '+result.build+' 线上模拟复核'+(result.pass?'通过。':'失败，请重新修复。'))
  }
  return s
}

export function view(s:State,actor:string) {
  if(!['director','legal'].includes(actor))return null
  if(s.stage==='draft')return {stage:'draft' as const,log:s.log, draft}
  const test=s.tests.at(-1)
  const release=s.releases.at(-1)
  const current=release && release.build===test?.build ? release : undefined
  const issues=issueIds(s)
  const passing=!!test && test.pages.every(row=>row.pass)
  const failed = current?.reviewed.some(row=>!row.pass)
  const next=!s.revisionApproved?'approve':isClosed(s)?'done':!passing || failed?'test':!current?'register':'verify'
  return {
    stage:'effective' as const, revisionApproved:s.revisionApproved, initial:s.initial, tests:s.tests, issues, next, log:s.log,
    announcement, internal:oldStandard.version, revisedInternal:newStandard.version,
    comparison:compareStandard('2026-12-21','订单确认页',s.revisionApproved ? newStandard : oldStandard),
    // Only captured evidence is visible. A release record cannot reveal pages that were never rechecked.
    releases:s.releases.map(r=>({id:r.id,build:r.build,reviewed:r.reviewed})),
    complete:issues.filter(id=>current?.reviewed.some(row=>row.id===id && row.pass)),
  }
}
export type PolicyView=NonNullable<ReturnType<typeof view>>
export type OrderResult=Result
