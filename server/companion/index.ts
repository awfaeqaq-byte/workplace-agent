import type {RuntimeHealth} from '../runtime/health.ts'
import {startPolling} from '../runtime/polling.ts'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import type {CompanionCommand} from '../../shared/companion.ts'
import {fail,type Context} from '../store.ts'
import {readThread} from '../chat/history.ts'
import {badge,checkCompanionDraft,command,tickCompanion} from './store.ts'
import {personalDesk} from './chat.ts'
import {recall} from './recall.ts'

const rev=z.number().int().min(0)
const hhmm=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const text=z.string().trim().min(2).max(240)
const history=z.strictObject({confirmed:z.literal(true),rev}).optional()
const schema=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('configure'),rev,settings:z.strictObject({
    collect:z.boolean(),decisions:z.boolean(),recall:z.boolean(),externalRecall:z.boolean().optional(),
    autoSave:z.boolean().optional(),planningRecall:z.boolean().optional(),
    quiet:z.boolean(),from:hhmm,to:hhmm,
  }).refine(s=>!s.quiet||s.from!==s.to)}),
  z.strictObject({op:z.enum(['review','recent']),rev}),
  z.strictObject({op:z.literal('clear'),rev,history}),
  z.strictObject({op:z.literal('add'),rev,text}),
  z.strictObject({op:z.literal('remind'),rev,id:z.uuid(),remindAt:z.iso.datetime(),expiresAt:z.iso.datetime()}),
  z.strictObject({op:z.literal('unschedule'),rev,id:z.uuid()}),
  z.strictObject({op:z.enum(['withdraw','forget']),rev,id:z.uuid(),history}),
  z.strictObject({op:z.literal('draft'),rev,id:z.uuid(),restart:z.literal(true).optional()}),
  z.strictObject({op:z.enum(['save','edit']),rev,id:z.uuid(),text,expiresAt:z.iso.datetime()}),
])

export async function registerCompanion(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,
  health?:RuntimeHealth,canShareRecall:(req:FastifyRequest)=>boolean=()=>false){
  async function owner(req:FastifyRequest){
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'身份有变化，请刷新后重试。')
    return s
  }
  // Pairing belongs to this browser and is never stored in the notebook.
  async function inbox(req:FastifyRequest,s:Context,cmd?:CompanionCommand){
    const canShare=personalDesk(s)&&canShareRecall(req)
    if(cmd?.op==='configure'){
      const cfg=cmd.settings
      if((cfg.collect||cfg.recall)&&!s.device&&!personalDesk(s))fail(422,'当前身份未开放本机对话。')
      if(cfg.autoSave&&!personalDesk(s))fail(403,'只有个人工作区支持自动记住偏好。')
      if(cfg.recall&&cfg.externalRecall&&!personalDesk(s))fail(403,'只有本机个人工作区可授权联网引用。')
    }
    // A one-time import never changes ongoing collection or recall permissions.
    const thread=cmd?.op!=='recent'?undefined:
      s.device||personalDesk(s)?await readThread(pool,s):{id:'',rev:0,turns:[]}
    const view=await command(pool,s,cmd,thread,undefined,canShare)
    return canShare?{...view,canShareRecall:true}:view
  }
  app.get('/v1/companion',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    return inbox(req,await owner(req))
  })
  app.get('/v1/companion/recall',async (req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    return recall(pool,await owner(req))
  })
  app.get('/v1/companion/badge',async req=>badge(pool,await owner(req)))
  app.post('/v1/companion/draft',async req=>{
    const s=await owner(req)
    const input=z.strictObject({id:z.uuid(),version:rev.positive(),goal:z.string().trim().min(2).max(300)}).parse(req.body)
    return checkCompanionDraft(pool,s,input,input.goal)
  })
  app.post('/v1/companion',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    return inbox(req,await owner(req),schema.parse(req.body))
  })
  let check:ReturnType<typeof startPolling>|undefined
  app.addHook('onReady',async()=>{
    check=startPolling({id:'companion',interval:15_000,health,scan:(signal,progress)=>tickCompanion(pool,undefined,signal,progress),
      warn:()=>app.log.warn('个人收件箱将在下轮重试。')})
  })
  app.addHook('preClose',async()=>check?.close())
}
