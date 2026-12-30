import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {agencyMessageLimit,sources,type ChatView,type ChatEvent,type Source} from '../../shared/chat.ts'
import {fail,type Context} from '../store.ts'
import {sensitive} from './content.ts'
import {checkPins,checkStamp,readThread,storeThread,saveIntoThread,type ThreadData} from './history.ts'
import {closeEngine,engineStatus,warm} from './interactive.ts'
import {respond} from './assistant.ts'
import {localBrowserMode} from '../agent/sandbox.ts'
import {registerWorkspaces} from '../agent/http.ts'
import {recordCompanionTurn} from '../companion/chat.ts'
import {respondComputer} from '../agent/loop.ts'
import {browserChoice} from '../agent/browser-choice.ts'
import type {AgencyLiveOptions} from '../agency/live/http.ts'
import {homeEnabled,homeService} from './agency-home.ts'

const stamp=z.strictObject({id:z.uuid(),rev:z.number().int().positive()})
const safeText=(size:number)=>z.string().trim().min(1).max(size).refine(t=>!sensitive(t))
const workspace=z.strictObject({client:z.uuid(),id:z.uuid().optional()})
const message=stamp.extend({
  text:safeText(agencyMessageLimit),source:z.enum(Object.keys(sources) as [Source,...Source[]]),
  expired:z.boolean().optional(),
  agency:z.strictObject({profile:z.string().min(1).max(160),presentationPin:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    files:z.array(z.strictObject({name:z.string().max(100),data:z.string().min(1).max(13981016)})).min(1).max(6).optional()}).optional(),
  computer:workspace.optional(),autoBrowser:workspace.optional(),
  edited:z.strictObject({key:z.uuid(),content:safeText(4000)}).optional(),
})
const save=stamp.extend({key:z.uuid(),content:safeText(4000),confirmed:z.literal(true)})

function failure(err:unknown):ChatEvent{
  const e=err as Error & {statusCode?:number}
  const status=e?.statusCode??0
  const expired=[401,403,404,409].includes(status)
  const message=e?.name==='AbortError'?'已停止任务，请查看工作区中保留的进度。':status===404?'当前身份无法读取这项资料，请换一个任务或检查授权。':
    (expired||status===400||/^(模型|本机|本轮|对话内容|生成参数|拒绝)/.test(e?.message))?e.message:
    '这次对话中断了。请稍后重试。'
  return {type:'failure',message,expired}
}

export function registerAssistant(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,paired:(req:FastifyRequest)=>boolean,hasDesktop=false,agency?:AgencyLiveOptions){
  const home=homeService(pool,agency)
  async function view(req:FastifyRequest,s:Context,{id,rev,turns,expired}:ThreadData):Promise<ChatView>{
    return {id,rev,turns,expired,engine:homeEnabled(s)?await home.status(s):status(req)}
  }
  const unpaired='此浏览器未配对，请在本机重新配对后再发消息。'
  function status(req:FastifyRequest){
    const value=engineStatus()
    return value.provider==='codex'&&!paired(req)?{...value,state:'missing' as const,detail:unpaired}:value
  }
  const active=new Map<string,AbortController>()
  app.addHook('preClose',async()=>{
    for(const controller of active.values())controller.abort()
    await closeEngine()
  })
  async function session(req:FastifyRequest){
    const s=await auth(req)
    if(!s.device&&s.actor!=='director'&&s.actor!=='lin')fail(404)
    return s
  }
  const workspaces=registerWorkspaces(app,localBrowserMode?auth:session,pool)
  async function exclusive<T>(s:Context,fn:(signal:AbortSignal)=>Promise<T>){
    const key=s.tenant+':'+s.actor
    if(active.has(key))fail(409,'这一轮还在进行，请等它结束或先停止。')
    const ctrl=new AbortController()
    active.set(key,ctrl)
    try{return await fn(ctrl.signal)}finally{active.delete(key)}
  }
  app.get('/v1/chat',async req=>{
    const s=await session(req)
    return view(req,s,await readThread(pool,s))
  })
  app.get('/v1/chat/status',async req=>{
    const s=await session(req)
    if(homeEnabled(s))return home.status(s)
    const current=status(req)
    // Only a currently paired, local chat can refresh a stale login. Many
    // open tabs share one bounded login check and no prompt is sent.
    if(!s.device&&current.provider==='codex'&&current.state==='cold'){
      void warm().catch(()=>{})
      return status(req)
    }
    return current
  })
  app.post('/v1/chat/start',async req=>{
    const s=await session(req)
    z.strictObject({}).parse(req.body)
    if(homeEnabled(s))return home.status(s)
    const engine=engineStatus()
    if(engine.provider==='codex'&&!paired(req))return status(req)
    if(engine.provider==='codex'||engine.state!=='missing')void warm().catch(()=>{})
    return engineStatus()
  })
  app.post('/v1/chat/reset',async req=>{
    const s=await session(req)
    const data=stamp.parse(req.body)
    return exclusive(s,async()=>view(req,s,await storeThread(pool,s,data)))
  })
  app.post('/v1/chat/save',async req=>{
    const s=await session(req)
    const data=save.parse(req.body)
    return exclusive(s,async()=>view(req,s,await saveIntoThread(pool,s,data)))
  })
  // Only the local, personal host accepts the larger base64 upload envelope.
  app.post('/v1/chat/send',{bodyLimit:process.env.NEXUS_PUBLIC_ORIGIN||process.env.NEXUS_PUBLIC_PROXY?800*1024:28*1024*1024},async (req,reply)=>{
    if(engineStatus().provider==='codex'&&!paired(req))fail(403,unpaired)
    const s=await session(req)
    if(s.device&&engineStatus().provider==='codex')fail(403,'Codex 仅供本机个人工作区使用。')
    const input=message.parse(req.body)
    const planned=homeEnabled(s)&&!input.computer
    if(!planned&&input.text.length>2000)fail(400,'此入口最多接收 2000 字。')
    if(input.agency&&!planned||planned&&(!input.agency||req.headers['x-session-revision']!==String(s.rev)))
      fail(409,'个人助理的身份或配置已变化，请刷新后重新发送。')
    if(input.agency?.files&&input.source!=='general')fail(409,'请使用仅对话模式核对本轮附件。')
    if(s.device&&!input.computer){
      if(input.source!=='auto'&&input.source!=='general')fail(404)
      input.source='general'
    }
    if(input.autoBrowser&&(input.computer||s.device||input.expired||engineStatus().provider!=='codex'))
      fail(409,'当前会话无法自动浏览，请刷新后重试。')
    if((input.computer||input.autoBrowser)&&(input.edited||input.source!=='auto'||req.headers['x-session-revision']!==String(s.rev)))fail(409,'电脑工作区的身份或资料来源有变化，请重试。')
    await exclusive(s,async signal=>{
      const thread=await readThread(pool,s)
      checkStamp(thread,input)
      if(input.computer&&thread.pins.companion)fail(409,'这段对话引用了本人记忆。请新开对话后再使用电脑。')
      if(!!input.expired!==!!thread.expired)fail(409,'业务资料刚刚更新，请核对后重试。')
      const plan=planned?await home.authorize(s,input.agency,input.text):undefined
      if(reply.raw.destroyed||signal.aborted)return
      reply.hijack()
      const res=reply.raw
      const disconnect=new AbortController()
      const cancel=AbortSignal.any([signal,disconnect.signal])
      res.once('close',()=>{if(!res.writableEnded)disconnect.abort()})
      for(const [name,value] of Object.entries(reply.getHeaders()))if(value!==undefined)res.setHeader(name,value)
      res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8',
        'Cache-Control':'no-store, private','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'})
      const emit=(e:ChatEvent)=>{
        if(!cancel.aborted&&!res.writableEnded&&!res.destroyed)res.write(JSON.stringify(e)+'\n')
      }
      const keepAlive=setInterval(()=>{if(!cancel.aborted&&!res.destroyed)res.write('\n')},12_000)
      try{
        // Ordinary chat does not even allocate a browser until the model
        // selects a validated, read-only action. Never pass the proposal
        // through the request schema or let clients supply a model decision.
        const auto=input.autoBrowser
        const browse=auto&&!thread.pins.companion?async()=>{
          const plan=await browserChoice(input.text,cancel)
          if(!plan)return
          cancel.throwIfAborted()
          if(!paired(req))fail(403,unpaired)
          checkStamp(await readThread(pool,s),input)
          await checkPins(pool,s,thread.pins)
          cancel.throwIfAborted()
          const desk=workspaces.ensure(s,auto.id)
          if(desk.snapshot(auto.client).owner!=='agent')fail(409,'有人正在接管工作区，请交还后再试。')
          return respondComputer(pool,s,thread,input.text,desk,emit,cancel,plan)
        }:undefined
        const result=input.computer?
          await respondComputer(pool,s,thread,input.text,workspaces.ensure(s,input.computer.id),emit,cancel):
          await respond(pool,s,thread,input,emit,cancel,browse,hasDesktop&&!s.device,plan)
        const last=result.turns.at(-1)
        if(last&&!last.workspace&&!cancel.aborted)await recordCompanionTurn(pool,s,last).catch(()=>{})
        await checkPins(pool,s,result.pins)
        emit({type:'done',view:await view(req,s,result)})
      }catch(error){
        if(!cancel.aborted)emit(failure(error))
      }finally{
        clearInterval(keepAlive)
        if(!res.destroyed&&!res.writableEnded)res.end()
      }
    })
    return reply
  })
  return workspaces
}
