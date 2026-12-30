import type {RuntimeHealth} from '../runtime/health.ts'
import {startPolling} from '../runtime/polling.ts'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import type {CompanionCommand} from '../../shared/companion.ts'
import {fail,type Context} from '../store.ts'
import {readThread} from '../chat/history.ts'
import {badge,checkCompanionDraft,command,tickCompanion} from './store.ts'
import {recall} from './recall.ts'

const rev=z.number().int().min(0)
const hhmm=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const text=z.string().trim().min(2).max(240)
const history=z.strictObject({confirmed:z.literal(true),rev}).optional()
const schema=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('configure'),rev,settings:z.strictObject({
    collect:z.boolean(),decisions:z.boolean(),recall:z.boolean(),quiet:z.boolean(),from:hhmm,to:hhmm,
  }).refine(s=>!s.quiet||s.from!==s.to)}),
  z.strictObject({op:z.enum(['review','recent']),rev}),
  z.strictObject({op:z.literal('clear'),rev,history}),
  z.strictObject({op:z.literal('add'),rev,text}),
  z.strictObject({op:z.literal('rememberPreference'),rev,text,confirmed:z.literal(true),enableRecall:z.boolean()}),
  z.strictObject({op:z.literal('remind'),rev,id:z.uuid(),remindAt:z.iso.datetime(),expiresAt:z.iso.datetime()}),
  z.strictObject({op:z.literal('unschedule'),rev,id:z.uuid()}),
  z.strictObject({op:z.enum(['withdraw','forget']),rev,id:z.uuid(),history}),
  z.strictObject({op:z.literal('draft'),rev,id:z.uuid(),restart:z.literal(true).optional()}),
  z.strictObject({op:z.enum(['save','edit']),rev,id:z.uuid(),text,expiresAt:z.iso.datetime()}),
])

export async function registerCompanion(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,health?:RuntimeHealth){
  async function owner(req:FastifyRequest){
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'身份有变化，请刷新后重试。')
    return s
  }
  app.get('/v1/companion',async req=>command(pool,await owner(req)))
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
  app.post('/v1/companion',async req=>{
    const s=await owner(req)
    const cmd:CompanionCommand=schema.parse(req.body)
    if(cmd.op==='rememberPreference'&&(s.device||!['lin','director'].includes(s.actor)))fail(403,'请在本机个人工作区确认偏好。')
    if(cmd.op==='configure'&&(cmd.settings.collect||cmd.settings.recall)&&!s.device&&s.actor!=='lin'&&s.actor!=='director')
      fail(422,'当前身份未开放本机对话。')
    // A one-time import never changes ongoing collection or recall permissions.
    if(cmd.op==='recent'){
      const thread=s.device||s.actor==='lin'||s.actor==='director'?await readThread(pool,s):{id:'',rev:0,turns:[]}
      return command(pool,s,cmd,thread)
    }
    return command(pool,s,cmd)
  })
  let check:ReturnType<typeof startPolling>|undefined
  app.addHook('onReady',async()=>{
    check=startPolling({id:'companion',interval:15_000,health,scan:()=>tickCompanion(pool),
      warn:()=>app.log.warn('个人收件箱将在下轮重试。')})
  })
  app.addHook('preClose',async()=>check?.close())
}
