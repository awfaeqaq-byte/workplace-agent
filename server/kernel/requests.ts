import {z} from 'zod'
import {modes,type StudioCommand} from '../../shared/kernel.ts'
import {sensitive} from '../chat/content.ts'
import {safeURL} from '../live/sources.ts'
import {fail} from '../store.ts'
import {name} from './catalog.ts'

const text=(max:number,min=1)=>z.string().trim().min(min).max(max).refine(s=>s.isWellFormed()&&!sensitive(s))
const stamp={id:z.uuid(),rev:z.number().int().positive().max(2_147_483_647)}
const source=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('note'),text:text(100000,0)}),
  z.strictObject({kind:z.literal('file'),name:text(140),version:z.uuid()}),
  z.strictObject({kind:z.literal('job'),...stamp})
])
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/)
const intent=z.strictObject({
  goal:text(600,2),mode:z.enum(Object.keys(modes) as [keyof typeof modes,...(keyof typeof modes)[]]),model:name,source,
  skill:z.strictObject(stamp).optional(),code:text(12000).optional(),
  examples:z.array(z.strictObject({input:text(8000),expected:text(8000)})).max(4).optional(),
  public:z.strictObject({query:text(140,0),urls:z.array(text(2000)).max(4),confirmed:z.literal(true)}).optional(),
  external:z.strictObject({profile:fingerprint,confirmed:z.literal(true)}).optional(),
  remote:z.strictObject({service:name,tool:text(128),schema:fingerprint,arguments:text(16000)}).optional()
})
const schema=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('create'),key:z.uuid(),input:intent}),
  z.strictObject({op:z.literal('inspect'),service:name}),
  z.strictObject({op:z.enum(['approve','cancel','export','delete','deleteSkill']),...stamp}),
  z.strictObject({op:z.literal('verify'),outcome:z.enum(['recorded','absent']),evidence:text(400,4),...stamp}),
  z.strictObject({op:z.literal('save'),title:text(68),description:text(640,0),...stamp}),
  z.strictObject({op:z.literal('toggle'),enabled:z.boolean(),...stamp})
])
export function parseStudio(value:unknown):StudioCommand{
  const parsed=schema.safeParse(value)
  if(!parsed.success)fail(422,'请检查目标、输入长度、工具配置与确认内容。请勿粘贴密码、令牌等凭据。')
  const cmd=parsed.data
  if(cmd.op!=='create')return cmd
  const i=cmd.input
  const builtIn=['local','rules'].includes(i.model)
  if(builtIn===!!i.external)fail(422,'选择管理方模型时，需要明确授权发送资料。')
  if(!!i.remote!==(i.mode==='mcp')||!!i.skill!==(i.mode==='skill')||!!i.code!==(i.mode==='custom'))fail(422,'操作类型与附加参数不匹配。')
  if(i.public){
    if(!['agent','summarize'].includes(i.mode)||i.model==='rules'||!i.public.urls.length&&!i.public.query)fail(422,'公开查阅需要提供网址或检索词，并使用分析或整理模式。')
    try{i.public.urls=[...new Set(i.public.urls.map(v=>safeURL(v).href))]}
    catch{fail(422,'仅支持无凭据的公开只读网址。')}
  }
  if(i.mode==='mcp'){
    if(i.model!=='rules'||i.source.kind!=='note'||i.source.text||i.examples)fail(422,'工具预览仅接受明确填写的 JSON 参数。')
  }else{
    if(i.source.kind==='note'&&!i.source.text&&!i.public)fail(422,'请先选择一份资料或填写文本。')
    if(['custom','skill'].includes(i.mode)&&i.model!=='rules')fail(422,'试跑程序只在本机执行。')
    if(i.mode==='summarize'&&(i.examples||i.model==='rules'))fail(422,'整理文字需要一个可用模型。')
    if(i.mode==='skill'&&i.examples)fail(422,'已保存的工具沿用原有样例。')
    for(const sample of i.examples??[]){
      try{JSON.parse(sample.expected)}catch{fail(422,'请将预期结果写成合法的 JSON。')}
    }
  }
  return cmd
}
