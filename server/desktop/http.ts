import {execFile} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify,stripVTControlCharacters} from 'node:util'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import {z} from 'zod'
import {desktopKeys,type DesktopJob,type DesktopState,type FeedResult} from '../../shared/desktop.ts'
import {isKnownHomepage} from '../../shared/web-intent.ts'
import type {Pool} from 'pg'
import {WorkFiles,reportSource} from '../agent/files.ts'
import {codexEnabled} from '../chat/codex.ts'
import {sensitive} from '../chat/content.ts'
import {localRoot} from '../postgres.ts'
import {fail,type Context} from '../store.ts'
import {LocalDesktopBrowser} from './browser.ts'
import {desktopAssist} from './assist.ts'
import {listDesktopFiles,readDesktopFile,writeDesktopFile} from './files.ts'
import {desktopPlan,visibleCommand} from './plan.ts'
import {runLocalCommand,runnerAvailable} from './runner.ts'

const endpoint='/v1/chat/desktop'
const confirm={ticket:z.uuid(),confirmed:z.literal(true)}
const onView={...confirm,view:z.uuid()}
const pageRequest=(limit:number)=>z.string().trim().min(1).max(limit).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u).refine(value=>!sensitive(value))
const coordinate=z.number().min(0).max(1)
const point={x:coordinate,y:coordinate}
const delta=z.number().min(-2000).max(2000)
const userInput=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.enum(['click','move']),...point}),
  z.strictObject({kind:z.literal('wheel'),...point,deltaX:delta,deltaY:delta}),
  z.strictObject({kind:z.literal('key'),key:z.enum(desktopKeys)}),
  z.strictObject({kind:z.literal('text'),text:z.string().min(1).max(256).regex(/^[^\p{Cc}]+$/u)}),
  z.strictObject({kind:z.literal('history'),action:z.enum(['back','forward','reload'])})
])
const input=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('state')}),
  z.strictObject({op:z.literal('frame'),view:z.uuid().optional(),seq:z.int().nonnegative().optional()}),
  z.strictObject({op:z.literal('input'),view:z.uuid(),input:userInput}),
  z.strictObject({op:z.literal('observe'),...onView,target:pageRequest(120).optional()}),
  z.strictObject({op:z.literal('assist'),...onView,goal:pageRequest(2000)}),
  z.strictObject({op:z.literal('plan'),goal:z.string().trim().min(1).max(12000)}),
  z.strictObject({op:z.literal('run'),...confirm,command:z.string().refine(visibleCommand)}),
  z.strictObject({op:z.literal('stop'),id:z.uuid()}),
  z.strictObject({op:z.literal('import'),path:z.string().max(255),base64:z.string().max(11184812).refine(v=>!v||z.base64().safeParse(v).success)}),
  z.strictObject({op:z.literal('file'),path:z.string().max(4096)}),
  z.strictObject({op:z.literal('saved')}),
  reportSource.extend({op:z.literal('copy'),confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('copyToWeb'),path:z.string().max(140),digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('reveal')}),
  z.strictObject({op:z.literal('open'),...confirm,url:z.string().trim().max(4096)}),
  z.strictObject({op:z.literal('site'),...confirm,url:z.string().max(128).refine(isKnownHomepage)}),
  z.strictObject({op:z.literal('feed'),...confirm,action:z.enum(['inspect','next','previous'])}),
  z.strictObject({op:z.literal('read')}),
  z.strictObject({op:z.literal('close')}),
])
type Request=z.infer<typeof input>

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
  files:DesktopState['files']=[]
  job:DesktopJob|null=null
  ticket:string=randomUUID()
  life=new AbortController()
  worker?:{abort:AbortController;done:Promise<void>}
  busy?:Promise<unknown>
  takeover?:AbortController
  inputBusy=false
  reading=false
  available?:Promise<boolean>

  constructor(root:string){
    this.root=root
    // Render this profile directly in the desktop. Never capture the host screen.
    this.browser=new LocalDesktopBrowser(join(root,'chrome-profile'),true)
  }

  async close(){
    this.life.abort()
    this.worker?.abort.abort()
    await Promise.allSettled([this.busy,this.worker?.done])
    await this.browser.close()
  }

  async start(directory:string,command:string){
    if(!await runnerAvailable())fail(409,'云电脑命令隔离不可用，执行已关闭。')
    this.life.signal.throwIfAborted()
    const job:DesktopJob={id:randomUUID(),started:Date.now(),command,output:'',code:null,reason:'running'}
    this.job=job
    const abort=new AbortController()
    const done=runLocalCommand(directory,command,abort.signal,text=>{
      job.output+=stripVTControlCharacters(text)
    }).then(result=>{Object.assign(job,result)}).catch(()=>{
      job.reason='failed'
      job.output+='\n未能启动或继续云电脑命令，请检查终端环境。'
    }).finally(()=>{
      job.ended=Date.now()
      this.worker=undefined
    })
    this.worker={abort,done}
  }

  async perform(data:Exclude<Request,{op:'plan'|'frame'|'input'}>,files:WorkFiles,signal:AbortSignal,recheck:()=>Promise<void>){
    const directory=await childFolder(this.root,'工作文件')
    signal.throwIfAborted()
    if(this.worker&&data.op!=='state'&&data.op!=='stop')fail(409,'请先等当前命令结束或停止任务。')
    if('ticket' in data){
      if(data.ticket!==this.ticket)fail(409,'云电脑操作已变化，请刷新后核对，避免重复执行。')
      this.ticket=randomUUID()
    }
    let feed:FeedResult|undefined
    let result:Pick<DesktopState,'observation'|'reply'>|undefined
    switch(data.op){
      case 'observe':
        result={observation:await this.browser.observe(data.view,data.target,signal)}
        break
      case 'assist':{
        // A model turn can take much longer than a change of user. Recheck
        // before every tool call as well as before releasing the response.
        const scoped:Pick<LocalDesktopBrowser,'observe'|'follow'>={
          observe:async()=>{await recheck();return this.browser.observe(data.view,undefined,signal)},
          follow:async(_,ref)=>{await recheck();return this.browser.follow(data.view,ref,signal)}
        }
        result=await desktopAssist(data.goal,scoped,data.view,signal)
        break
      }
      case 'run':
        await this.start(directory,data.command)
        break
      case 'stop':
        if(!this.worker||this.job?.id!==data.id)fail(409,'任务已结束或发生变化，请刷新查看。')
        this.worker.abort.abort()
        await this.worker.done
        break
      case 'import':
        await writeDesktopFile(directory,data.path,Buffer.from(data.base64,'base64'))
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
        await writeDesktopFile(directory,data.name,bytes)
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
        await this.browser.open(data.url,{reuse:true})
        this.life.signal.throwIfAborted()
        if(data.op==='site'&&data.url==='https://www.douyin.com/')feed=await this.browser.feed('inspect')
        break
      case 'feed':
        feed=await this.browser.feed(data.action)
        break
      case 'read':
        return this.browser.read()
      case 'close':
        await this.browser.close()
        break
    }
    const available=await (this.available??=runnerAvailable())
    if(!this.worker)this.files=await listDesktopFiles(directory)
    return {ticket:this.ticket,files:this.files,job:this.job,available,connected:this.browser.connected,
      feedSupported:true,screenSupported:true,observationSupported:true,...(feed?{feed}:{}),...result} satisfies DesktopState
  }
}

export function registerDesktop(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,paired:(req:FastifyRequest)=>boolean,instance?:string){
  if(process.platform!=='darwin'||!instance||!codexEnabled())return
  const desktops=new Map<string,Promise<Desktop>>()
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
    const id=key(s)
    if(closing)fail(409)
    if((data.op==='frame'||data.op==='input')&&!desktops.has(id))fail(404)
    if(!desktops.has(id)){
      const task=realpath(localRoot).then(path=>childFolder(path,'desktops')).then(path=>childFolder(path,id)).then(path=>new Desktop(path))
      desktops.set(id,task)
      task.catch(()=>desktops.delete(id))
    }
    const desk=await desktops.get(id)!
    // Frames may arrive while navigation is still in flight. Keep them out of
    // the file list, operation tickets, model prompts and conversation log.
    if(data.op==='frame'){
      if(closing||desk.life.signal.aborted||req.signal.aborted)fail(409)
      const frame=await desk.browser.frame().catch(()=>undefined)
      if(!frame)fail(404)
      await auth(req)
      if(closing||desk.life.signal.aborted||req.signal.aborted||!paired(req))fail(409)
      if(data.view===frame.view&&data.seq===frame.seq)return reply.code(204).send()
      return reply.type('image/jpeg').headers({
        'Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'private, no-store',
        'x-desktop-view':frame.view,'x-desktop-seq':String(frame.seq),'x-desktop-host':frame.host
      }).send(frame.jpeg)
    }
    await auth(req)
    if(closing||desk.life.signal.aborted||req.signal.aborted)fail(409,'管家身份已更新。')
    if(data.op==='input'){
      if(desk.inputBusy||desk.busy&&!desk.reading&&!desk.takeover||desk.worker)fail(409,'上一项操作尚未结束。')
      // Hover is incidental. A deliberate gesture takes priority over a
      // pending model choice. The browser serializes the actual input.
      if(data.input.kind!=='move')desk.takeover?.abort()
      desk.inputBusy=true
      try{
        await desk.browser.input(data.view,data.input)
        return reply.code(204).send()
      }catch{fail(409,'画面已变化或操作未完成，请核对当前网页。')}
      finally{desk.inputBusy=false}
    }
    if(data.op==='plan'){
      const signal=AbortSignal.any([desk.life.signal,req.signal])
      try{return await desktopPlan(data.goal,signal)}
      catch{fail(422,'暂时无法生成方案，请检查 Codex 登录及网络，去掉凭据或受限内容后重试。')}
    }
    // Serialize disk access and process starts. State polling never reads
    // the mutable directory while an untrusted child can change it.
    // A refresh in another tab must not block the stop button.
    while(desk.busy&&desk.reading){
      if(data.op==='state')return desk.busy
      await desk.busy.catch(()=>{})
      if(closing||desk.life.signal.aborted||req.signal.aborted)fail(409,'管家身份已更新。')
    }
    if(desk.busy||desk.inputBusy&&data.op!=='state')fail(409,'云电脑操作尚未结束，请稍后再试。')
    const turn=data.op==='assist'||data.op==='observe'?new AbortController():undefined
    const cancel=()=>turn?.abort()
    const signal=turn?AbortSignal.any([desk.life.signal,req.signal,turn.signal,AbortSignal.timeout(130_000)]):desk.life.signal
    const recheck=async()=>{
      const current=await auth(req)
      if(closing||signal.aborted||!paired(req)||current.device||key(current)!==id)fail(409,'云电脑协助已停止，请核对当前画面。')
    }
    try{
      if(turn){
        reply.header('Cache-Control','private, no-store')
        reply.raw.once('close',cancel)
        desk.takeover=turn
      }
      desk.reading=data.op==='state'
      desk.busy=desk.perform(data,new WorkFiles(pool,s),signal,recheck)
      const result=await desk.busy
      if(turn)await recheck()
      return result
    }catch(e){
      if(turn&&signal.aborted)fail(409,'云电脑协助已停止，请核对当前画面。')
      if(e instanceof Error&&'statusCode' in e)throw e
      if(data.op==='assist')fail(422,'未能完成当前网页的分析，请核对画面和 Codex 连接。')
      if(e instanceof Error&&!('code' in e)&&/^[\u4e00-\u9fff]/u.test(e.message)&&e.message.length<128)fail(422,e.message)
      fail(422,'云电脑操作未完成，请检查文件、网址或浏览器窗口。')
    }finally{
      if(turn)reply.raw.off('close',cancel)
      desk.takeover=undefined
      desk.busy=undefined
    }
  })
  return {expire}
}
