import { z } from 'zod'
import { readFileSync,existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fail } from '../store.ts'
import { publicSuite } from '../eval/questions.ts'
import { resultsSchema, score, synthetic, type Results } from '../eval/score.ts'
import { isSalesReviewEnabled } from '../eval/review.ts'
import { localSettings } from '../eval/local.ts'

const scenario = z.enum(['primary','backup','publicOnly','unsuitable'])
const selection = z.enum(['standard','damaged','imported','measured','thinking'])
type Scenario = z.infer<typeof scenario>
type Selection = z.infer<typeof selection>

// A static, verified past run. User imports live in a different, per-session
// field and cannot be promoted to the shipped reference by an HTTP command.
function recordedRun(suffix=''):Results|null {
  const file=new URL('../../docs/evidence/qwen3-4b'+suffix+'.json',import.meta.url)
  const checksum=new URL('../../docs/evidence/qwen3-4b'+suffix+'.json.sha256',import.meta.url)
  if(!existsSync(file)||!existsSync(checksum))return null
  try{
    const bytes=readFileSync(file)
    if(createHash('sha256').update(bytes).digest('hex')!==readFileSync(checksum,'utf8').trim().split(/\s+/)[0])return null
    const data=resultsSchema.parse(JSON.parse(bytes.toString('utf8')))
    if(data.model!=='Qwen3-4B-Q4_K_M'+suffix||data.results.length!==8||data.results.some(q=>q.attempts.some(a=>a.elapsedMs===null)))return null
    return data
  }catch{return null}
}
const measured=recordedRun()
const thinking=recordedRun('-thinking')
const summary=(packet:Results)=>{
  const {passed,total,p95Ms}=score(packet)
  return {passed,total,p95Ms}
}
const comparison=measured && thinking?{direct:summary(measured),thinking:summary(thinking)}:null

export type State = {
  scenario: Scenario
  selected: Selection
  imported: Results|null
}
const command = z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('route'), scenario}),
  z.strictObject({op:z.literal('select'), selected:selection}),
  z.strictObject({op:z.literal('import'), packet:resultsSchema}),
  z.strictObject({op:z.literal('remove')}),
])

type Service = {
  id:string; title:string; online:boolean; cost:number
  materials:string[]; purposes:string[]
}

/** An explicit allow-list. Cost can rank eligible providers only after policy and availability. */
export function chooseService(pool:Service[], material:string, purpose:string) {
  const checked = pool.map(service=>{
    const permitted = service.materials.includes(material) && service.purposes.includes(purpose)
    const eligible = permitted && service.online
    return {
      ...service, eligible,
      reason: !permitted ? '资料或用途不符' : !service.online ? '服务离线' : '可用',
    }
  })
  const selected = checked.filter(s=>s.eligible).sort((a,b)=>a.cost-b.cost)[0]
  return {checked, selected:selected?.id ?? null}
}

function route(mode:Scenario) {
  const allowed = {materials:['合同'], purposes:['条款抽取']}
  const general = {materials:['公开资料'], purposes:['公开摘要']}
  return chooseService([
    {id:'a', title:'内网模型 A', online:mode==='primary', cost:1, ...allowed},
    {id:'b', title:'内网模型 B', online:mode!=='publicOnly', cost:2, ...(mode==='unsuitable' ? general : allowed)},
    {id:'c', title:'公用服务', online:true, cost:0.1, ...general},
  ], '合同','条款抽取')
}
function reviewStatus(){
  if (!isSalesReviewEnabled()) return '未启用'
  try {
    localSettings('review')
    return '已配置，连通性待查'
  } catch { return '配置无效' }
}

export function initial():State {
  return {scenario:'primary',selected:thinking?'thinking':measured?'measured':'standard',imported:null}
}

export function apply(state:State,cmd:Record<string,unknown>,actor:string):State {
  if (actor !== 'director') fail(403,'只有演示员可管理评测')
  const parsed=command.safeParse(cmd)
  if (!parsed.success) {
    const field = parsed.error.issues[0].path.join('.')
    fail(400,field ? `格式错误，请检查 ${field}` : '无效的评测操作')
  }
  const c = parsed.data
  switch(c.op){
    case 'route': return {...state,scenario:c.scenario}
    case 'select':
      if (c.selected==='imported' && !state.imported) fail(409,'请先导入答卷')
      if (c.selected==='measured' && !measured) fail(409,'本机实测记录不可用')
      if (c.selected==='thinking' && !thinking) fail(409,'本机推理模式记录不可用')
      return {...state,selected:c.selected}
    case 'import': {
      const raw = JSON.stringify(c.packet)
      // PostgreSQL jsonb rejects embedded zero code points and isolated UTF-16 surrogates.
      if (Buffer.byteLength(raw)>512*1024 || /\\u(?:0000|d[89a-f][\da-f]{2})/i.test(raw.replaceAll('\\\\',''))) {
        fail(400,'答卷超出 512 KiB 或包含无效字符')
      }
      return {...state,selected:'imported',imported:c.packet}
    }
    case 'remove': return {...state,selected:'standard',imported:null}
  }
}

export function view(state:State,actor:string) {
  if (actor!=='director') return null
  const recordings={measured,thinking,imported:state.imported,standard:null,damaged:null}
  const archived=recordings[state.selected]
  const selected=archived||state.selected==='damaged'?state.selected:'standard'
  const packet=archived??synthetic(selected==='damaged')
  return {
    scenario:state.scenario, selected, route:route(state.scenario), review:reviewStatus(), hasMeasured:!!measured,
    packet, questions:publicSuite(), report:score(packet), hasImported:Boolean(state.imported),hasThinking:!!thinking,comparison,
  }
}
export type EvaluationView = NonNullable<ReturnType<typeof view>>
