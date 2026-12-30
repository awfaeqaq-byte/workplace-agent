import {execFile} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify,stripVTControlCharacters} from 'node:util'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import {z} from 'zod'
import {desktopKeys,type DesktopTask,type DesktopJob,type DesktopState} from '../../shared/desktop.ts'
import {isKnownHomepage} from '../../shared/web-intent.ts'
import type {Pool} from 'pg'
import {WorkFiles,reportSource} from '../agent/files.ts'
import {codexEnabled} from '../chat/codex.ts'
import {sensitive} from '../chat/content.ts'
import {localRoot} from '../postgres.ts'
import {fail,type Context} from '../store.ts'
import {LocalDesktopBrowser} from './browser.ts'
import {watchPage} from './watch-page.ts'
import {BrowserHandoff} from './handoff.ts'
import {agentGoalLimit,validAgentGoal} from '../../shared/desktop-choice.ts'
import {companionContext} from '../companion/chat.ts'
import {checkPins} from '../chat/history.ts'
import {chooseDesktop,DesktopChoiceError,type PlanningContext} from './choice.ts'
import {AgentSession} from './agent-session.ts'
import {visionConfig} from './vision.ts'
import {RuntimeTurns} from '../runtime/turns.ts'
import {directRound,pageRound,submission,terminalTurn,trackedRound} from './turn.ts'
import {listDesktopFiles,readDesktopFile,writeDesktopFile} from './files.ts'
import {desktopPlan,visibleCommand} from './plan.ts'
import {queryDesktop} from './query.ts'
import {runLocalCommand,runnerAvailable} from './runner.ts'

const endpoint='/v1/chat/desktop'
const confirm={ticket:z.uuid(),confirmed:z.literal(true)}
const taskId=z.uuid().toLowerCase()
const operation={...confirm,operationId:taskId.optional()}
const browserOperation={...operation,interactive:z.literal(true).optional()}
const onView={...browserOperation,view:z.uuid()}
const pageRequest=(limit:number)=>z.string().trim().min(1).max(limit).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u).refine(value=>!sensitive(value))
const coordinate=z.number().min(0).max(1)
const point={x:coordinate,y:coordinate}
const delta=z.number().min(-2000).max(2000)
const userInput=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.enum(['click','move']),...point}),
  z.strictObject({kind:z.literal('drag'),points:z.array(z.strictObject(point)).min(2).max(128)}),
  z.strictObject({kind:z.literal('wheel'),...point,deltaX:delta,deltaY:delta}),
  z.strictObject({kind:z.literal('key'),key:z.enum(desktopKeys)}),
  z.strictObject({kind:z.literal('text'),text:z.string().min(1).max(256).regex(/^[^\p{Cc}]+$/u)}),
  z.strictObject({kind:z.literal('history'),action:z.enum(['back','forward','reload'])})
])
const input=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('state')}),
  z.strictObject({op:z.literal('tasks')}),
  z.strictObject({op:z.literal('task'),id:taskId}),
  z.strictObject({op:z.literal('cancel'),id:taskId}),
  z.strictObject({op:z.literal('resume'),id:taskId,token:z.uuid(),view:z.uuid()}),
  z.strictObject({op:z.literal('imageConsent'),id:taskId,token:z.uuid(),view:z.uuid(),allow:z.boolean()}),
  z.strictObject({op:z.literal('frame'),view:z.uuid().optional(),seq:z.int().nonnegative().optional()}),
  z.strictObject({op:z.literal('input'),view:z.uuid(),input:userInput}),
  z.strictObject({op:z.literal('choose'),goal:z.string().trim().max(agentGoalLimit).refine(validAgentGoal).refine(text=>!sensitive(text)),
    thread:z.uuid().optional(),view:z.uuid().optional(),feed:z.literal(true).optional(),image:z.literal(true).optional(),promptImage:z.literal(true).optional()})
    .refine(data=>(!data.feed||!!data.view)&&(!(data.image||data.promptImage)||!!data.thread)&&!(data.image&&data.promptImage)),
  z.strictObject({op:z.literal('agent'),...confirm,proposal:z.uuid(),view:z.uuid().optional(),operationId:taskId,interactive:z.literal(true)}),
  z.strictObject({op:z.literal('observe'),...onView,target:pageRequest(120).optional()}),
  z.strictObject({op:z.literal('assist'),...onView,goal:pageRequest(2000)}),
  z.strictObject({op:z.literal('browse'),...confirm,interactive:z.literal(true),operationId:taskId,view:z.uuid().optional(),goal:pageRequest(1000),image:z.literal(true).optional()}),
  z.strictObject({op:z.literal('plan'),goal:z.string().trim().min(1).max(12000)}),
  // Only a tracked read-only sandbox job can start without a manual approval.
  z.strictObject({op:z.literal('run'),...operation,confirmed:confirm.confirmed.optional(),
    readOnly:z.literal(true).optional(),command:z.string().refine(visibleCommand)})
    .refine(data=>data.confirmed===true||data.readOnly===true&&!!data.operationId),
  z.strictObject({op:z.literal('stop'),id:taskId}),
  z.strictObject({op:z.literal('import'),path:z.string().max(255),base64:z.string().max(11184812).refine(v=>!v||z.base64().safeParse(v).success)}),
  z.strictObject({op:z.literal('file'),path:z.string().max(4096)}),
  z.strictObject({op:z.literal('saved')}),
  reportSource.extend({op:z.literal('copy'),confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('copyToWeb'),path:z.string().max(140),digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('reveal')}),
  z.strictObject({op:z.literal('open'),...browserOperation,url:z.string().trim().max(4096)}),
  z.strictObject({op:z.literal('site'),...browserOperation,url:z.string().max(128).refine(isKnownHomepage)}),
  z.strictObject({op:z.literal('feed'),...browserOperation,action:z.enum(['inspect','next','previous']),view:z.uuid().optional()}),
  z.strictObject({op:z.literal('read')}),
  z.strictObject({op:z.literal('close')}),
])
type Request=z.infer<typeof input>
type ReadTask=()=>Promise<DesktopTask|undefined>

async function childFolder(parent:string,name:string){
  const path=join(parent,name)
  await mkdir(path,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e})
  const info=await lstat(path)
  if(!info.isDirectory()||info.uid!==process.getuid?.()||info.mode&0o077)fail(409,'专属目录权限已变化，请检查本机工作区。')
  return path
}

class Desktop {
  root:string
  browser:LocalDesktopBrowser
  files:DesktopState['files']|undefined=[]
  job:DesktopJob|null=null
  ticket:string=randomUUID()
  life=new AbortController()
  agent=new AgentSession()
  worker?:{abort:AbortController;done:Promise<void>;rev?:number}
  busy?:Promise<unknown>
  takeover?:AbortController
  pending?:{id:string;rev:number;abort:AbortController;handoff?:BrowserHandoff;accepted:ReturnType<RuntimeTurns<DesktopTask>['accept']>}
  inputBusy=false
  querying=false
  reading=false
  available?:Promise<boolean>

  constructor(root:string){
    this.root=root
    // Render this profile directly in the desktop. Never capture the host screen.
    this.browser=new LocalDesktopBrowser(join(root,'chrome-profile'),true)
  }

  async close(){
    this.life.abort()
    this.agent.close()
    this.worker?.abort.abort()
    await Promise.allSettled([this.busy,this.worker?.done])
    await this.browser.close()
  }

  async start(directory:string,command:string,recheck:()=>Promise<void>,turn?:ReturnType<typeof terminalTurn>,readOnly=false){
    if(!await runnerAvailable())fail(409,'云电脑命令隔离不可用，执行已关闭。')
    const abort=turn?.abort??new AbortController()
    await turn?.prepare()
    await recheck()
    this.life.signal.throwIfAborted()
    abort.signal.throwIfAborted()
    const job:DesktopJob={id:turn?.id??randomUUID(),started:Date.now(),command,output:'',code:null,reason:'running'}
    this.job=job
    const done=runLocalCommand(directory,command,abort.signal,text=>{
      job.output+=stripVTControlCharacters(text)
    },readOnly?30000:120000,readOnly).catch(()=>{
      job.output+='\n未能启动或继续云电脑命令，请检查终端环境。'
      return {code:null,reason:'failed' as const}
    }).then(async result=>{
      const ended=Date.now()
      // Keep exclusive ownership until the process group has exited and
      // the same validated file scope has been scanned. Publish the files
      // and exit together, before a terminal receipt can stop client polls.
      this.files=await childFolder(this.root,'工作文件').then(listDesktopFiles).catch(()=>undefined)
      Object.assign(job,result,{ended})
      await turn?.finish(job)
    }).finally(()=>{this.worker=undefined})
    this.worker={abort,done,rev:turn?.rev}
  }

  async snapshot(readTask?:ReadTask):Promise<DesktopState>{
    const available=await (this.available??=runnerAvailable())
    // A command can finish during the database read. Copy the job after it,
    // so its mutable status cannot advance past the returned list of files.
    const task=await readTask?.()
    if(!this.files)fail(422,'命令已结束，暂时无法核对专属文件。请刷新云电脑状态。')
    return {ticket:this.ticket,files:this.files,job:this.job?{...this.job}:null,task,available,connected:this.browser.connected,
      desktopChoiceSupported:true,feedSupported:true,screenSupported:true,observationSupported:true,taskSupported:true,
      operationsSupported:true,terminalTaskSupported:true,handoffSupported:true,browsingSupported:true,visionSupported:!!visionConfig(),codexVisionSupported:codexEnabled()}
  }

  // Decide only. Proposals carry no authority to execute, rotate a ticket
  // or create a task. Only a watch draft can suggest a filtered public URL.
  async choose({goal,view,feed,thread,image,promptImage}:Extract<Request,{op:'choose'}>,rev:number,signal:AbortSignal,recheck:()=>Promise<void>,planning?:PlanningContext&{scope:string}){
    if(this.worker)fail(409,'请先等当前命令结束或停止任务。')
    const current=async()=>{
      await recheck()
      if(!view)return
      const href=await this.browser.position(view,signal).catch(()=>undefined)
      // A stale optional page is not an error until a browser call actually
      // requires it. Explicit feed requests always require their own page.
      const address=this.browser.hasFrame(view)?href:undefined
      if(feed&&!address?.startsWith('https://www.douyin.com/'))fail(409,'云电脑画面已变化，请核对当前页面。')
      return address
    }
    this.agent.clear()
    const before=await current()
    const host=before?new URL(before).hostname:undefined
    const context={live:!!before,host,image:!!image,promptImage,recent:this.agent.recent(rev,thread),
      clarification:this.agent.takeQuestion(rev,thread,view,planning?.scope)}
    // A model round can exceed the screen stream's three-second idle
    // timeout. Keep only the document identity, and reacquire a fresh frame
    // before accepting the proposal. Navigation still invalidates the view.
    const release=view&&before?this.browser.retainDocument(view):undefined
    let first
    try{
      first=await chooseDesktop(goal,context,signal,undefined,planning)
      await recheck()
      // Pausing the screen stream while the model was choosing does not
      // invalidate a text response or a job independent of the browser.
      if(!first)return {choice:null}
      if(first.action==='ask'){
        this.agent.rememberQuestion(rev,thread,view,goal,first.target,planning?.scope)
        return {choice:{op:'ask',reply:first.target}}
      }
      if(first.action==='watch'||first.action==='studio'){
        if(first.action==='watch'&&first.target==='current'&&view&&before&&this.browser.hasFrame(view)){
          const gated=await this.browser.checkpoint(signal,view).catch(()=>true)
          const samePage=!gated&&await this.browser.position(view,signal).catch(()=>undefined)===before
          await recheck()
          if(samePage)return {choice:{op:first.action,...watchPage(before)}}
        }
        return {choice:{op:first.action}}
      }
      if(first.action==='terminal'||first.action==='files')return {choice:{op:first.action==='files'?'files':'plan'}}
      if(view&&release&&!this.browser.hasFrame(view)){
        if((await this.browser.frame())?.view!==view)fail(409,'云电脑画面已变化，请核对当前页面。')
      }
      if(await current()!==before)fail(409,'云电脑画面已变化，请核对当前页面。')
    }finally{release?.()}
    if(view&&!before)fail(409,'当前页面受限，未操作浏览器。请先在云电脑中完成登录或离开此页。')
    // Memory is for the initial choice only. A clarification informed by
    // memory must not become part of the subsequent page interaction loop.
    if(planning)context.clarification=undefined
    const proposal=this.agent.propose({goal,view,first,context,image},rev,this.ticket,thread)
    return {choice:{op:'agent',proposal,view,action:first.action}}
  }

  async perform(data:Exclude<Request,{op:'choose'|'plan'|'frame'|'input'|'task'|'tasks'|'cancel'|'resume'|'imageConsent'}>,files:WorkFiles,signal:AbortSignal,recheck:()=>Promise<void>,readTask?:ReadTask){
    const directory=await childFolder(this.root,'工作文件')
    signal.throwIfAborted()
    if(this.worker&&data.op!=='state'&&data.op!=='stop')fail(409,'请先等当前命令结束或停止任务。')
    if('ticket' in data){
      if(data.ticket!==this.ticket)fail(409,'云电脑操作已变化，请刷新后核对，避免重复执行。')
      this.ticket=randomUUID()
    }
    let result:Pick<DesktopState,'feed'|'observation'|'reply'>|undefined
    switch(data.op){
      case 'observe':
      case 'assist':
        result=await pageRound(this.browser,data,signal,recheck)
        break
      case 'run':
        await this.start(directory,data.command,recheck,undefined,data.readOnly)
        break
      case 'stop':
        if(!this.worker||this.job?.id!==data.id)fail(409,'任务已结束或发生变化，请刷新查看。')
        this.worker.abort.abort()
        await this.worker.done
        break
      case 'import':
        await writeDesktopFile(directory,data.path,Buffer.from(data.base64,'base64'),signal)
        this.ticket=randomUUID()
        break
      case 'file':{
        const bytes=await readDesktopFile(directory,data.path)
        return {base64:bytes.toString('base64'),digest:createHash('sha256').update(bytes).digest('hex')}
      }
      case 'saved':
        return {saved:await files.list()}
      case 'copy':{
        const bytes=await files.get(data.name,data.version)
        this.life.signal.throwIfAborted()
        await writeDesktopFile(directory,data.name,bytes,signal)
        this.ticket=randomUUID()
        break
      }
      case 'copyToWeb':{
        const bytes=await readDesktopFile(directory,data.path)
        if(createHash('sha256').update(bytes).digest('hex')!==data.digest)fail(409,'文件发生变化，请重新预览。')
        await files.put(data.path,bytes,this.life.signal)
        break
      }
      case 'reveal':
        await promisify(execFile)('/usr/bin/open',['-a','Finder',directory],{
          env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME},timeout:5000,maxBuffer:4096,
        }).catch(()=>fail(422,'访达未能打开，请检查本机桌面。'))
        break
      case 'open':
      case 'site':
      case 'feed':
        result=await directRound(this.browser,data,signal,recheck)
        break
      case 'read':
        return this.browser.read()
      case 'close':
        await this.browser.close()
        break
    }
    if(!this.worker)this.files=await listDesktopFiles(directory)
    return {...await this.snapshot(readTask),...result} satisfies DesktopState
  }
}

export function registerDesktop(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,paired:(req:FastifyRequest)=>boolean,instance?:string){
  if(process.platform!=='darwin'||!instance||!codexEnabled())return
  const desktops=new Map<string,Promise<Desktop>>()
  const turns=new RuntimeTurns<DesktopTask>(pool,'desktop')
  let closing=false
  const key=(s:Context)=>createHash('sha256').update(JSON.stringify([s.tenant,s.actor])).digest('hex')
  async function expire(s:Context){
    const id=key(s),current=desktops.get(id)
    if(!current)return
    try{await (await current).close()}finally{if(desktops.get(id)===current)desktops.delete(id)}
  }
  app.addHook('preClose',async()=>{
    closing=true
    await Promise.allSettled([...desktops.values()].map(async d=>(await d).close()))
    desktops.clear()
  })
  async function check(req:FastifyRequest){
    const listen=app.server.address(),h=req.headers
    if(closing||!listen||typeof listen==='string'||listen.address!=='127.0.0.1'||req.socket.remoteAddress!=='127.0.0.1'||
      !codexEnabled()||req.url!==endpoint||!paired(req)||h.host!=='127.0.0.1:'+listen.port&&h.host!=='localhost:'+listen.port||
      h.origin!=='http://'+h.host||h['sec-fetch-site']!=='same-origin'||!h['x-session-revision']||!h['x-workspace-scope']||
      Object.keys(h).some(k=>/^(?:forwarded$|via$|x-forwarded-|x-real-ip$)/.test(k)))
      fail(403,'请在本机已配对的 Nexus 页面使用云电脑。')
  }
  app.post(endpoint,{bodyLimit:11*1024*1024,onRequest:check},async(req,reply)=>{
    const s=await auth(req)
    if(s.device||!['director','lin'].includes(s.actor))fail(403,'当前身份没有云电脑。')
    const data=input.parse(req.body)
    reply.header('Cache-Control','private, no-store')
    const id=key(s)
    if(closing)fail(409)
    if(data.op==='tasks'){
      // Listing history must not allocate a desktop or probe the terminal.
      const pending=(await desktops.get(id))?.pending
      if(pending?.rev===s.rev)await pending.accepted.catch(()=>{})
      const tasks=await turns.recent(s)
      if(closing||!paired(req)||req.signal.aborted)fail(409,'管家身份已更新。')
      return {tasks}
    }
    if((data.op==='frame'||data.op==='input')&&!desktops.has(id))fail(404)
    if(!desktops.has(id)){
      const task=realpath(localRoot).then(path=>childFolder(path,'desktops')).then(path=>childFolder(path,id)).then(path=>new Desktop(path))
      desktops.set(id,task)
      task.catch(()=>desktops.delete(id))
    }
    const desk=await desktops.get(id)!
    const stopped=()=>{
      // A role switch invalidates the old tab. Ordinary cancellation and
      // service shutdown must not invalidate the user's workspace.
      if(desk.life.signal.aborted&&!closing)reply.header('x-nexus-session-stale','1')
      fail(409,'云电脑协助已停止，请核对当前画面。')
    }
    // Reads can finish after the role has changed. Validate the response too,
    // including a state read shared with another tab. A tracked operation can
    // outlive its HTTP connection, but never its desktop or session.
    const authorize=async(signal:AbortSignal)=>{
      const current=await auth(req)
      if(closing||desk.life.signal.aborted||signal.aborted||!paired(req)||current.device||current.rev!==s.rev||key(current)!==id)stopped()
    }
    const deliver=async<T>(pending:Promise<T>)=>{
      const result=await pending
      await authorize(req.signal)
      return result
    }
    // Frames may arrive while navigation is still in flight. Keep them out of
    // the file list, operation tickets, model prompts and conversation log.
    if(data.op==='frame'){
      if(closing||desk.life.signal.aborted||req.signal.aborted)fail(409)
      const frame=await desk.browser.frame().catch(()=>undefined)
      if(desk.life.signal.aborted)stopped()
      if(!frame)fail(404)
      await authorize(req.signal)
      if(data.view===frame.view&&data.seq===frame.seq)return reply.code(204).send()
      return reply.type('image/jpeg').headers({
        'Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'private, no-store',
        'x-desktop-view':frame.view,'x-desktop-seq':String(frame.seq),'x-desktop-host':frame.host
      }).send(frame.jpeg)
    }
    await authorize(req.signal)
    if(data.op==='imageConsent'){
      const pending=desk.pending
      if(desk.inputBusy||pending?.id!==data.id||pending.rev!==s.rev||pending.abort.signal.aborted||
        !desk.browser.hasFrame(data.view)||
        !await pending.handoff?.imageConsent(data.token,data.view,data.allow,()=>authorize(req.signal)))
        fail(409,'授权请求或云电脑页面已变化，请核对当前任务。')
      return {ok:true}
    }
    if(data.op==='resume'){
      const pending=desk.pending
      if(desk.inputBusy||pending?.id!==data.id||pending.rev!==s.rev||
        !await pending.handoff?.resume(data.token,data.view,()=>authorize(req.signal)))
        fail(409,'请先在原页面完成验证，确认画面更新后再继续。')
      return reply.code(204).send()
    }
    if(data.op==='input'){
      if(desk.inputBusy||desk.busy&&!desk.reading&&!desk.takeover||desk.worker)fail(409,'上一项操作尚未结束。')
      // Hover is incidental. A deliberate gesture takes priority over a
      // pending model choice. The browser serializes the actual input.
      const hold=desk.pending?.handoff
      if(hold?.current&&(!hold.acceptingInput||desk.pending?.rev!==s.rev))fail(409,'正在核对当前画面。')
      if(!hold?.current&&data.input.kind!=='move'&&desk.browser.hasFrame(data.view)){
        desk.agent.clear()
        desk.takeover?.abort()
      }
      desk.inputBusy=true
      try{
        const signal=AbortSignal.any([desk.life.signal,req.signal])
        await desk.browser.input(data.view,data.input,signal)
        signal.throwIfAborted()
        return reply.code(204).send()
      }catch{
        if(desk.life.signal.aborted)stopped()
        fail(409,'画面已变化或操作未完成，请核对当前网页。')
      }
      finally{desk.inputBusy=false}
    }
    if(data.op==='plan'){
      const signal=AbortSignal.any([desk.life.signal,req.signal])
      let plan
      try{plan=await desktopPlan(data.goal,signal)}
      catch{
        if(signal.aborted)stopped()
        fail(422,'暂时无法生成方案，请检查 Codex 登录及网络，去掉凭据或受限内容后重试。')
      }
      await authorize(signal)
      if(plan.action==='list'||plan.action==='stats'){
        // Share the command/import lock. A query never runs shell input,
        // rotates an operation ticket or feeds its local result back to Codex.
        while(desk.busy&&desk.reading){
          await desk.busy.catch(()=>{})
          await authorize(signal)
        }
        if(desk.busy||desk.worker)fail(409,'工作文件正在更新，请稍后重新查询。')
        const {action,value}=plan
        const query=childFolder(desk.root,'工作文件').then(directory=>queryDesktop(directory,{action,value},signal))
        desk.reading=false
        desk.querying=true
        desk.busy=query
        try{
          const summary=await query
          await authorize(signal)
          return {action:'answer',query:true,summary,value:''}
        }catch(e){
          if(signal.aborted)stopped()
          if(e instanceof Error&&'statusCode' in e)throw e
          fail(422,'未能查询工作文件。请核对专属目录中的文件名和格式。')
        }finally{desk.busy=undefined;desk.querying=false}
      }
      if(plan.action==='calculate')return {...plan,action:'run',readOnly:true}
      return plan
    }
    // Progress and stop requests must not wait behind a model call. A replay
    // never releases a previous screen, question or generated answer.
    if(data.op==='task'||data.op==='cancel'){
      if(data.op==='cancel'){
        const {worker,pending}=desk
        if(worker?.rev===s.rev&&desk.job?.id===data.id){
          worker.abort.abort()
          await worker.done
        }else if(pending?.id===data.id&&pending.rev===s.rev){
          pending.abort.abort()
          await desk.busy?.catch(()=>{})
        }else fail(409,'这轮协助已结束，请查看最新进度。')
      }else if(desk.pending?.id===data.id)await desk.pending.accepted
      const task=await turns.get(s,data.id)
      if(!task)fail(404)
      await authorize(req.signal)
      const pending=desk.pending
      const hold=pending?.id===data.id&&pending.rev===s.rev&&task.state==='running'?pending.handoff:undefined
      const handoff=hold?.step===task.step?hold?.current:undefined
      return handoff?{task,handoff}:{task}
    }
    if(data.op==='state'&&(desk.pending||desk.takeover||desk.querying)){
      await desk.pending?.accepted
      return deliver(desk.snapshot(()=>turns.get(s)))
    }
    // Serialize disk access and process starts. State polling never reads
    // the mutable directory while an untrusted child can change it.
    // A refresh in another tab must not block the stop button.
    while(desk.busy&&desk.reading){
      if(data.op==='state')return deliver(desk.busy)
      await desk.busy.catch(()=>{})
      await authorize(req.signal)
    }
    const submitted='operationId' in data?data:undefined
    const tracked=submitted?.operationId?submission(submitted.operationId,submitted):undefined
    if(tracked&&data.op==='run'&&data.readOnly)tracked.input.push('read-only')
    const interactive='interactive' in data&&data.interactive
    if(interactive){
      if(!tracked)fail(409,'交还操作需要任务编号。')
      tracked.input.push('interactive')
    }
    const agent=data.op==='agent'?desk.agent.pending(data,s.rev,desk.ticket):undefined
    const staleFeed=(data.op==='feed'||data.op==='agent')&&data.view&&!desk.browser.hasFrame(data.view)
    const stalePlan=data.op==='agent'&&!agent
    if(tracked&&('ticket' in data)&&(desk.busy||desk.worker||staleFeed||stalePlan||data.ticket!==desk.ticket)){
      if(desk.pending?.id===tracked.id)await desk.pending.accepted
      const prior=await turns.get(s,tracked.id,tracked)
      if(prior)return {task:prior,replayed:true}
      fail(409,'云电脑已变化或正在工作，请核对后再试。')
    }
    if(staleFeed)fail(409,'云电脑画面已变化，请核对当前页面。')
    if(desk.busy||desk.inputBusy&&data.op!=='state')fail(409,'云电脑操作尚未结束，请稍后再试。')
    const turn=tracked||data.op==='assist'||data.op==='observe'||data.op==='choose'?new AbortController():undefined
    const cancel=()=>turn?.abort()
    const signal=turn?AbortSignal.any([desk.life.signal,...(tracked?[]:[req.signal]),turn.signal,AbortSignal.timeout(interactive?900_000:130_000)]):desk.life.signal
    const recheck=()=>authorize(signal)
    try{
      if(turn){
        if(!tracked)reply.raw.once('close',cancel)
        if(data.op!=='run')desk.takeover=turn
      }
      desk.reading=data.op==='state'
      if(data.op==='choose'){
        desk.busy=(async()=>{
          // Browsing does not depend on a notebook being available. Only a
          // successful lookup can include preferences. Once used, their pin
          // must remain valid for the entire decision.
          const memory=data.thread?await companionContext(pool,s,data.goal,'planning').catch(()=>undefined):undefined
          const planning=memory?.pin?{prompt:memory.prompt,
            scope:createHash('sha256').update(JSON.stringify([memory.pin,memory.refs.map(r=>r.id)])).digest('hex'),check:async()=>{
            await recheck()
            await checkPins(pool,s,{companion:memory.pin})
          }}:undefined
          return desk.choose(data,s.rev,signal,recheck,planning)
        })()
      }else if(tracked&&turn&&submitted){
        if(desk.worker)fail(409,'请先等当前命令结束或停止任务。')
        const accepted=turns.accept(s,tracked)
        const handoff=interactive?new BrowserHandoff():undefined
        desk.pending={id:tracked.id,rev:s.rev,abort:turn,accepted,handoff}
        desk.busy=accepted.then(async receipt=>{
          if(receipt.replayed)return receipt
          desk.ticket=randomUUID()
          if(submitted.op==='run'){
            const terminal=terminalTurn(turns,s,tracked.id,turn,desk.life.signal)
            try{
              const directory=await childFolder(desk.root,'工作文件')
              await desk.start(directory,submitted.command,recheck,terminal,submitted.readOnly)
            }catch(error){
              await terminal.finish()
              throw error
            }
            return desk.snapshot(()=>turns.get(s,tracked.id))
          }
          if(submitted.op==='agent')desk.agent.clear()
          const output=await trackedRound(turns,s,tracked.id,desk.browser,submitted,signal,recheck,turn.signal,handoff,agent)
          await recheck()
          if('questionView' in output){
            const {questionView,...visible}=output
            if(agent&&questionView)desk.agent.rememberQuestion(s.rev,agent.thread,questionView,agent.goal,output.reply)
            return {...await desk.snapshot(),...visible}
          }
          if(agent&&'reply' in output&&output.reply&&output.task.state==='done'){
            desk.agent.remember(s.rev,agent.thread,agent.goal,output.reply)
          }
          return {...await desk.snapshot(),...output}
        })
      }else{
        if(data.op==='browse'||data.op==='agent')fail(409,'连续浏览需要已受理的任务。')
        desk.busy=desk.perform(data,new WorkFiles(pool,s),signal,recheck,data.op==='state'?()=>turns.get(s):undefined)
      }
      const result=await desk.busy
      await recheck()
      return result
    }catch(e){
      if(signal.aborted)stopped()
      if(e instanceof Error&&'statusCode' in e)throw e
      if(data.op==='choose')fail(422,e instanceof DesktopChoiceError?e.message:'未收到可用的模型答复，未执行云电脑操作。请检查 Codex 连接后重试。')
      if(data.op==='assist')fail(422,'未能完成当前网页的分析，请核对画面和 Codex 连接。')
      if(e instanceof Error&&!('code' in e)&&/^[\u4e00-\u9fff]/u.test(e.message)&&e.message.length<128)fail(422,e.message)
      fail(422,'云电脑操作未完成，请检查文件、网址或浏览器窗口。')
    }finally{
      if(turn)reply.raw.off('close',cancel)
      desk.takeover=undefined
      desk.pending=undefined
      desk.busy=undefined
    }
  })
  async function recent(s:Context,thread:string){
    const desktop=await desktops.get(key(s))
    return desktop?.agent.recent(s.rev,thread)??[]
  }
  return {expire,recent}
}
