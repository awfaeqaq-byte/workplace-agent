import type {RuntimeHealth} from '../runtime/health.ts'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import type {LiveCommand} from '../../shared/live.ts'
import {type Context,fail} from '../store.ts'
import {home,readOnlyAddress} from '../agent/network.ts'
import {sensitive} from '../chat/content.ts'
import {applyLive,initLiveStore,liveBadges,readLive,wakeForFile,monitoredFeeds,refreshWorkFiles} from './store.ts'
import {startLiveRuntime} from './runtime.ts'
import {registerHandoff} from './handoff.ts'
import {registerAgencyLive,type AgencyLiveOptions} from '../agency/live/http.ts'
import {reviewNextHandoff} from './handoff-review.ts'
import {relayNext} from './handoff-relay.ts'
import {watchFeedChanges} from './changes.ts'
import {researchSchema} from './research-policy.ts'
import {crmThemes} from '../../shared/research-crm.ts'
import {proofSchema,readProofPage,type Captured} from './policy-proof.ts'
import {bidSchema,bidScope} from './bid.ts'
import {investigateLive} from './investigate.ts'
import {previewInspection} from './inspection.ts'
import {WorkFiles} from '../agent/files.ts'
import {textFile} from '../../shared/workspace.ts'
import {isCalendarSchedule,type CalendarSchedule} from '../../shared/live-calendar.ts'

const safe=(max:number,min=0)=>z.string().trim().min(min).max(max).refine(t=>!sensitive(t))
const input=z.strictObject({
  goal:safe(300,2), notes:safe(30_000), query:safe(100),
  calendar:z.custom<CalendarSchedule>(isCalendarSchedule).optional(),
  workFile:z.strictObject({name:safe(140,1).refine(name=>textFile.test(name)),version:z.uuid(),confirmed:z.literal(true)}).optional(),
  research:researchSchema.optional(),
  bid:bidSchema.optional(),
  crm:z.strictObject({confirmed:z.literal(true),complete:z.boolean(),source:safe(80,2),publications:safe(12_000),
    region:safe(50).refine(t=>!/[<>\p{Cc}\p{Cf}]/u.test(t)).optional()}).optional(),
  policy:z.strictObject({scope:safe(100,2),text:safe(30_000)}).optional(),
  feed:z.boolean().optional(), onFileChange:z.boolean().optional(), onSignal:z.boolean().optional(),
  reviewAt:z.union([z.literal(''),z.iso.datetime()]).optional(),
  urls:z.array(safe(2000,1)).max(4),
  everyMinutes:z.number().int().min(1).max(10_080)
})
const stamp={id:z.uuid(),rev:z.number().int().positive()}
const schema=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('policyProof'),...stamp,entry:proofSchema}),
  z.strictObject({op:z.literal('policyReview'),...stamp,entry:z.strictObject({
    version:safe(24,24),clause:safe(24,24),action:z.enum(['checked','outside','request','reopened']),reason:safe(400,4)})}),
  z.strictObject({op:z.literal('create'),key:z.uuid().optional(),input}),
  z.strictObject({op:z.literal('remember'),...stamp,note:safe(700)}),
  z.strictObject({op:z.literal('case'),...stamp,key:z.uuid(),action:z.enum(['accept','dismiss','close','reschedule','reopen']),
    receipt:safe(500).optional(),followAt:z.iso.datetime().optional()}),
  z.strictObject({op:z.literal('update'),...stamp,input}),
  z.strictObject({op:z.enum(['run','pause','resume','approve','revoke','delete']),...stamp})
])

export function parseLive(raw:unknown):LiveCommand{
  const parsed=schema.safeParse(raw)
  if(!parsed.success){
    if(parsed.error.issues.some(issue=>issue.path.includes('calendar')))
      fail(422,'请核对复查时区、星期和具体时刻。')
    if(parsed.error.issues.some(issue=>issue.path.includes('bid')))fail(422,'请确认本岗位授权，填写完整投标信息、投标回执和公告来源。')
    if(parsed.error.issues.some(issue=>issue.path.includes('research')))fail(422,'请核对查证范围、公开主题、域名与预算，避免内部编号或敏感内容。')
    if(parsed.error.issues.some(issue=>issue.path.at(-1)==='reviewAt'))
      fail(422,'复查时间请使用以 Z 结尾的 UTC 时间，留空可取消。')
    fail(422,'请核对目标、网址、资料长度和检查间隔。请勿填写密钥、密码等敏感信息。')
  }
  const cmd=parsed.data
  if('input' in cmd){
    const data=cmd.input
    if(data.calendar&&data.everyMinutes!==1440)fail(422,'请单独选择按时刻或按固定间隔复查。')
    if(data.workFile&&(data.feed||data.notes))fail(422,'工作区文件、专属 CSV 和粘贴的资料只能选择一种。')
    const local=!!(data.workFile||data.feed||data.notes)
    if(data.bid){
      if(data.crm||data.policy||data.query||data.urls.length||data.onSignal||data.research)
        fail(422,'投标结果核验仅使用本机档案，不传出目标、项目或主体资料。')
      if(!local)fail(422,'请先导入公告档案，或指定持续读取的本机文件。')
      try{bidScope(data.bid)}catch(e){fail(422,e instanceof Error?e.message:'请核对投标回执。')}
    }
    if(data.crm){
      if(!local)fail(422,'请导入本岗位获准查阅的 CRM 询盘明细。')
      if(data.policy||data.query||data.urls.length||data.onSignal)fail(422,'询盘核查只能使用本地资料和单独授权的行业词。')
      if(data.research&&(data.research.topic!=='public'||!crmThemes.some(t=>t===data.research?.subject)||data.research.domains.length))
        fail(422,'请选择公开行业词，不能将客户、项目或自定网址用于询盘检索。')
    }
    if(data.policy){
      if(!local)fail(422,'请提供本部门制度文本或获准的本机制度文件。')
      if(data.policy.text?data.urls.length!==0:data.urls.length!==1)fail(422,'请粘贴一份政策原文，或只指定一个公开原文地址。')
      if(data.query||data.onSignal||data.research&&data.research.topic!=='public')
        fail(422,'政策比对只使用指定原文，查找反证可另行授权自定公开主题。')
    }
    if(data.onSignal&&(!data.query||!(local||data.urls.length)))fail(422,'按需搜索需要填写公开搜索词，同时指定一份可独立检查的资料。')
    if(data.onFileChange&&!data.feed&&!data.workFile)fail(422,'提前复查需要明确选择持续读取本机文件。')
    if(data.feed&&data.notes)fail(422,'本机数据文件和粘贴的资料只能选择一种。')
    if(!data.research&&!local&&!data.query&&!data.urls.length)fail(422,'请添加公开网址、公开搜索词或本地资料。')
    if(data.reviewAt)data.reviewAt=new Date(data.reviewAt).toISOString()
    // readOnlyAddress checks syntax and blocks secrets. The fetcher resolves and
    // validates the actual IP on every request, including redirects.
    data.urls=[...new Set(data.urls.map(raw=>{
      try{
        const url=readOnlyAddress(raw)
        url.hash=''
        if(url.href!==home&&url.href.length<=2000)return url.href
      }catch{/* Report the same error for all malformed addresses. */}
      return fail(422,'请使用不含凭证的公开 HTTP 或 HTTPS 网页地址。')
    }))]
  }
  return cmd
}

export async function registerLive(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,
  health?:RuntimeHealth,agency?:AgencyLiveOptions,paired?:(req:FastifyRequest)=>boolean){
  await initLiveStore(pool)
  await registerHandoff(app,pool,auth)
  const agencyNext=await registerAgencyLive(app,pool,auth,agency,paired)
  // A recovered job can finish immediately and touch the bridge/event tables.
  // Wait for all schema migrations, or it may contend with DDL and lose its
  // first lease before the HTTP service has even opened.
  let runtime:ReturnType<typeof startLiveRuntime>
  let stopWatching:ReturnType<typeof watchFeedChanges>
  app.addHook('onReady',async()=>{
    runtime=startLiveRuntime(pool,investigateLive,async(db,signal)=>{
      const delivered=await relayNext(db,signal)
      return await reviewNextHandoff(db,signal)||delivered
    },health,agencyNext)
    stopWatching=watchFeedChanges(()=>monitoredFeeds(pool),async(id,since)=>{
      if(await wakeForFile(pool,id,Date.now(),since))runtime.kick()
    },async()=>{
      if(await refreshWorkFiles(pool))runtime.kick()
    },health)
  })
  app.addHook('preClose',async()=>{
    await stopWatching?.()
    await runtime?.close()
  })
  app.post('/v1/live/inspect',{bodyLimit:192*1024},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'工作区已变化，请核对岗位后重试。')
    if(s.actor==='guest'||s.actor==='status')fail(403,'当前身份不能试查内部资料。')
    const result=await previewInspection(req.body,AbortSignal.timeout(8000))
    const latest=await auth(req)
    if(latest.tenant!==s.tenant||latest.actor!==s.actor||latest.rev!==s.rev||latest.device!==s.device)
      fail(409,'工作区已变化，未返回本次结果。')
    return result
  })
  app.get('/v1/live/work-files',async req=>{
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请刷新后查看当前岗位。')
    return {files:await new WorkFiles(pool,s).list()}
  })
  app.get('/v1/live/badges',async req=>liveBadges(pool,await auth(req)))
  app.get('/v1/live',async req=>{
    const s=await auth(req)
    const key=z.uuid().optional().safeParse(req.headers['x-live-create-key'])
    if(!key.success)fail(422,'职责操作号无效。')
    return readLive(pool,s,key.data)
  })
  app.post('/v1/live',async req=>{
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请刷新页面，确认当前身份后重试。')
    const command=parseLive(req.body)
    if('input' in command&&command.input.bid&&['guest','status'].includes(s.actor))fail(403,'当前岗位无权核查投标回执。')
    if('input' in command&&command.input.crm&&['guest','status'].includes(s.actor))fail(403,'当前岗位无权导入客户业务明细。')
    let capture:Captured|undefined
    if(command.op==='policyProof'&&command.entry.action==='snapshot'&&command.entry.url){
      const current=(await readLive(pool,s)).jobs.find(j=>j.id===command.id)
      if(!current)fail(404)
      if(current.rev!==command.rev)fail(409,'职责已变化，请重新选择。')
      capture=await readProofPage(current,command.entry,s.actor)
      const fresh=await auth(req)
      if(fresh.tenant!==s.tenant||fresh.actor!==s.actor||fresh.rev!==s.rev)fail(409,'请刷新页面，确认当前身份。')
    }
    const state=await applyLive(pool,s,command,capture)
    // Never interrupt a newer run spawned by another tab after this commit.
    if('id' in command)runtime.cancel(command.id,command.rev)
    if(!state.replayed)runtime.kick()
    return state
  })
}
