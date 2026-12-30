import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {fail,type Context} from '../store.ts'
import {Sandbox,textFile,localBrowserMode,localBrowserLabel} from './sandbox.ts'
import {DeskBrowser} from './browser.ts'
import {searchEngine} from './start-page.ts'
import {home,connectNetwork,readOnlyAddress} from './network.ts'
import {sensitive} from '../chat/content.ts'
import {cutMiddle} from '../upstream/deepseek/checkpoint.ts'
import {privateWebInput,meetingBoundary} from '../../shared/web-intent.ts'
import {computerLabel,type ComputerState,type FormValues,type ReportRef} from '../../shared/computer.ts'
import {FormHost,formProfile} from './forms.ts'
import type {WorkFiles} from './files.ts'
import type {HumanInput,WorkspaceState,Viewport,Action,WebAction} from '../../shared/workspace.ts'
import type {Step} from '../../shared/chat.ts'

export const plain=(v:string,n=230)=>sensitive(v)?'受限内容已隐藏':v.replace(/\s+/g,' ').trim().slice(0,n).toWellFormed()
export function localMessage(e:unknown){
  const msg=e instanceof Error?e.message:''
  return /^[\u4e00-\u9fff]/.test(msg)&&!sensitive(msg)?plain(msg):'操作没有完成，请重新检查工作区。'
}
export const emptyViewport=():Viewport=>({url:'',title:'',tabs:[],activeTab:0,width:1120,height:720})
type Stamp={id:string;epoch:number}
type SignalJob={stop:AbortController;signal:AbortSignal;emit:(step:Step)=>void}
const risk=/(?:password|passwd|captcha|one.time.code|信用卡|验证码|密[码钥]|文件上传|绑定账号|登录|登陆|注册|授权|同意并|开通|发送|提交订单|购买|下单|支付|付款|立即申请|转账|注销|删除|发布|确认提交|提交申请|订阅|捐款|上传|同意条款|\b(?:log\s?in|sign\s?(?:in|up|out)|subscribe|send|delete|publish|buy|pay|purchase|checkout|upload|register|authorize|payment|transfer|order now|confirm order|apply now)\b)/i
export class Workspace {
  readonly session:Context
  readonly id=randomUUID()
  readonly browserOnly:boolean
  private directory?:WorkFiles
  private forms?:FormHost
  private fileOnly=false
  private refreshed=0
  private journal:Promise<void>=Promise.resolve()
  get persistent(){return !!this.directory}
  get canBrowse(){return !this.fileOnly}
  private get storage(){return this.directory??this.machine!}
  // The next review pins navigation to one origin. Keep the pin until the
  // next authorized job starts, including for late redirects after completion.
  taskOrigin?:string
  private activeOrigin?:string
  private machine?:Sandbox
  private browser?:DeskBrowser
  private life=new AbortController()
  private job?:SignalJob
  private lease=new AbortController()
  private human?:string
  private epoch=1
  private serial=0
  private webStep?:{marker:string;epoch:number;pageVersion:number}
  private loading=true
  private error=''
  private status=localBrowserMode?'启动本机工作区':'启动 Linux 工作区'
  private steps:WorkspaceState['steps']=[]
  private terminal=''
  private files:WorkspaceState['files']=[]
  private downloads:string[]=[]
  private lastView=emptyViewport()
  private aiming?:AbortSignal
  get focusBox(){
    if(!this.aiming||this.aiming.aborted||this.human||this.closed||!this.job)return
    return this.browser?.focusBox
  }
  private pendingView?:symbol
  private frameJob?:Promise<Buffer>
  private display?:symbol
  private machineQueue:Promise<void>=Promise.resolve()
  private started:Promise<void>
  private lastActivity=Date.now()
  private disposed=false
  private shuttingDown?:Promise<void>
  constructor(session:Context,directory?:WorkFiles){
    this.session=session
    this.directory=directory
    this.browserOnly=localBrowserMode&&!directory
    this.started=this.restore()
  }
  private async restore(){
    if(this.directory){
      try{
        const [files,events]=await Promise.all([this.directory.list(),this.directory.events()])
        if(this.closed)return
        this.files=files
        this.steps=events.map(e=>({id:++this.serial,title:e.title,at:e.at.getTime(),detail:'此前工作区记录'}))
        if(events.length&&events.at(-1)?.revision!==this.session.rev){
          const title='已切回本岗位，之前窗口的控制权已失效'
          this.record(title)
          this.audit(title)
        }
        if(files.length)this.record('已恢复本岗位文件',files.length+' 个文件保存在此会话的独立目录。')
      }catch{
        if(!this.closed){this.loading=false;this.error='暂时无法核实文件目录权限，请刷新后重试。'}
        return
      }
    }
    await this.boot()
  }
  private audit(title:string){
    if(this.directory)this.journal=this.journal.then(()=>this.directory!.record(title)).catch(()=>{})
  }
  get closed(){return this.disposed}
  get broken(){return !!this.error}
  get busy(){return !!this.job}
  get paused(){return !!this.human}
  get version(){return this.epoch}
  get documents(){return this.files.slice()}
  get visible(){return this.lastView}
  get pageVersion(){return this.browser?.pageVersion}
  get documentKey(){return this.browser?.documentKey}
  hasDocument(key:symbol,url:string){return this.browser?.hasDocument(key,url)??false}
  get pageExcerpt(){return this.browser?.pageExcerpt}
  get comparisonExcerpt(){return this.browser?.comparisonExcerpt}
  get searchResults(){return this.browser?.searchResults??[]}
  get idle(){return Date.now()-this.lastActivity}
  // Wall time passes while the host sleeps. A queued input or callback can
  // run before HTTP polling or a timer. Revoke the lease synchronously on
  // the first check, then let Chromium and the journal finish closing.
  retireIfIdle(){
    if(!this.closed&&this.idle>=45*60_000)void this.close('空闲超时，已关闭桌面')
    return this.closed
  }
  touch(){if(!this.closed&&!this.retireIfIdle())this.lastActivity=Date.now()}
  private validateUrl(raw:string){
    const profile=this.forms?.profile.view
    if(profile?.offline&&[profile.landing,profile.rules,profile.source].includes(raw))return raw
    const url=readOnlyAddress(raw)
    if(!this.human&&url.href!==home&&this.activeOrigin&&url.origin!==this.activeOrigin)
      throw Error('访问地址超出本轮任务的授权站点。')
    return url.href
  }
  private async boot(retry=true):Promise<void>{
    try{
      let lost=false
      const machine:Sandbox=this.machine=new Sandbox(()=>{
        if(this.machine!==machine)return
        if(this.loading)lost=true
        else this.fault()
      })
      const context=await machine.start()
      this.life.signal.throwIfAborted()
      const hooks={
        taskOrigin:()=>this.human?undefined:this.activeOrigin,
        validateUrl:async(url:string)=>this.validateUrl(url),
        // A request belongs to the control generation in which it began.
        // Cancelling the model must not also cancel a human's later requests.
        operationSignal:()=>this.job&&!this.human?AbortSignal.any([this.lease.signal,this.job.signal]):this.lease.signal,
        download:async(name:string,bytes:Buffer)=>{
          if(localBrowserMode)throw Error('网页不能向持久工作目录写入附件。')
          this.life.signal.throwIfAborted()
          const files=await machine.put(name,bytes)
          this.life.signal.throwIfAborted()
          this.files=files
          this.downloads.push(name)
          this.record('已下载 '+name,bytes.length+' 字节')
        },
        status:(s:string)=>{if(!this.closed)this.record(plain(s,110))},
      }
      await connectNetwork(context,hooks,this.life.signal)
      if(this.directory){
        const profile=await formProfile(this.session)
        if(profile){
          this.forms=new FormHost(profile,this.directory)
          await this.forms.attach(context)
        }
      }
      this.browser=new DeskBrowser(context,hooks)
      await this.browser.init(home)
      this.life.signal.throwIfAborted()
      await this.refreshViewport()
      this.life.signal.throwIfAborted()
      if(lost)throw Error('启动期间工作区连接中断。')
      this.record('工作区就绪',this.persistent?computerLabel:this.browserOnly?localBrowserLabel:'Linux · Chromium · 独立临时文件')
    }catch(err){
      // Only a pristine environment may be retried. Never recreate a computer
      // with active user data or replay an operation after a runtime failure.
      if(retry&&!this.closed&&this.machine){
        const previous=this.machine
        this.browser=undefined
        this.machine=undefined
        this.record('正在重新连接隔离环境','首次启动未成功，正在重试一次。')
        await previous.close().catch(()=>{})
        await delay(900,undefined,{signal:this.life.signal}).catch(()=>{})
        if(!this.closed)await this.boot(false)
      }else if(!this.closed)this.fault(err)
    }finally{this.loading=false}
  }
  private fault(err?:unknown){
    if(this.closed||this.error)return
    if(this.directory){
      this.fileOnly=true
      this.browser=undefined
      this.job?.stop.abort()
      this.cut()
      void this.machine?.close()
      this.record('浏览器暂不可用，文件与受限终端仍可使用','关闭并重开工作区可重试浏览器。')
      return
    }
    this.error=err instanceof Error&&err.message.startsWith('尚未准备')?err.message:
      this.browserOnly?'本机临时浏览器连接中断，请检查 Chromium 或 Chrome 后重启。':'工作区连接中断，请检查 WSL 和浏览器组件后重启工作区。'
    this.record(this.error)
    this.job?.stop.abort()
    this.life.abort()
    void this.machine?.close()
  }
  async waitReady(signal:AbortSignal){
    while(this.loading&&!this.closed&&!this.error)await delay(150,undefined,{signal})
    signal.throwIfAborted()
    if(this.closed||this.error||!this.browser&&!this.fileOnly)fail(409,this.error||'请重新启动工作区。')
    await this.started
  }
  private permit(){
    if(this.retireIfIdle()||this.error||this.loading)fail(409,this.error||'工作区尚未就绪。')
  }
  private record(title:string,detail='',web?:Step['web']){
    if(this.retireIfIdle())return
    const step={id:++this.serial,title,detail,at:Date.now()}
    this.steps=[...this.steps.slice(-65),step]
    this.status=title
    // Correlate a rendered turn with this exact live view, including a reload
    // at the same URL. Do not expose browser handles or reuse process counters.
    const epoch=this.epoch,pageVersion=this.pageVersion
    this.webStep=web&&pageVersion!==undefined?{marker:randomUUID(),epoch,pageVersion}:undefined
    if(!this.job?.signal.aborted)this.job?.emit(web?
      {title,detail,web:{...web,epoch,marker:this.webStep?.marker}}:{title,detail})
    this.touch()
  }
  private cut(){
    this.forms?.halt()
    this.browser?.viewedFrames?.clear()
    this.epoch++
    this.pendingView=undefined
    this.changeDisplay()
    this.lease.abort()
    this.lease=new AbortController()
    this.touch()
  }
  private matches(stamp:Stamp){
    if(this.retireIfIdle()||stamp.id!==this.id||stamp.epoch!==this.epoch)fail(409,'控制权已变化，之前的动作已取消。')
  }
  private async sequence<T>(op:()=>Promise<T>){
    const exec=this.machineQueue.then(op)
    this.machineQueue=exec.then(()=>{},()=>{})
    return exec
  }
  async control(client:string,stamp:Stamp,op:'take'|'release'|'close'|'stop'){
    this.matches(stamp)
    if(op==='close'){await this.close();return}
    if(op==='stop'){
      this.audit('已停止本轮任务')
      this.job?.stop.abort()
      this.cut()
      this.record('已停止本轮任务',this.browserOnly?'已完成的浏览步骤仍保留在工作区。':'已完成的步骤和文件仍保留在工作区。')
      return
    }
    this.permit()
    if(op==='take'){
      // Invalidate an in-flight plan immediately. Only previously dispatched
      // operations may settle; queued actions recheck this lease at dispatch.
      this.cut()
      this.human=client
      this.audit('已由本人接管')
      this.record('已交由你操作','模型暂停，交还后会重新读取现场。')
      // Do not wait for a previously dispatched command or remote navigation.
      // New manual input still runs through sequence() in dispatch order.
    }else{
      if(this.human!==client)fail(409,'请从当前控制窗口交还。')
      await this.sequence(async()=>{
        this.matches(stamp)
        this.cut()
        this.human=undefined
        this.audit('已交还管家')
        this.record('已交还管家',this.job?'正在根据你留下的页面重新规划。':'等待下一条消息。')
      })
    }
  }
  private async manual(client:string,stamp:Stamp,work:()=>Promise<void>){
    this.matches(stamp)
    this.permit()
    if(this.human!==client)fail(409,'请先接管工作区。')
    await this.sequence(async()=>{
      this.matches(stamp)
      if(this.human!==client)fail(409,'此窗口没有控制权。')
      this.touch()
      await work()
      this.matches(stamp)
    })
  }
  async input(client:string,stamp:Stamp,e:HumanInput,frame?:string){
    if(this.fileOnly)fail(409,'浏览器暂时不可用。')
    // A previous input can still be loading a page under the same lease.
    // Keep queued gestures on the document that received them, including
    // same-URL reloads and background tabs that shift to a different index.
    const page=this.documentKey
    const tab=e.type==='tab'||e.type==='closeTab'?e.index:undefined
    const target=tab===undefined?undefined:this.browser?.tabDocuments?.[tab]
    return this.manual(client,stamp,async()=>{
      if(frame&&!await this.browser!.acceptsFrame(frame,e))
        fail(409,'画面已变化，这次操作已取消。请核对新画面后再操作。')
      this.matches(stamp)
      if(page!==this.documentKey||tab!==undefined&&target!==this.browser?.tabDocuments?.[tab])
        fail(409,'页面或标签已变化，请核对当前画面后再操作。')
      await this.browser!.input(e)
      if(stamp.epoch===this.epoch&&['tab','closeTab','navigate','reload','back','forward'].includes(e.type))
        this.changeDisplay()
    })
  }
  async upload(client:string,stamp:Stamp,name:string,buf:Buffer){
    if(this.browserOnly)fail(403,'本机临时浏览器不提供文件导入。')
    return this.manual(client,stamp,async()=>{
      if(!textFile.test(name)||buf.length>400*1024||!buf.length)fail(422,'只接受 400 KB 以内的文本文件。')
      const text=buf.toString('utf8')
      if(text.includes('\ufffd')||sensitive(text))fail(422,'请使用不含凭据的 UTF-8 文本。')
      const files=await this.storage.put(name,buf,this.lease.signal)
      this.permit()
      this.files=files
      this.matches(stamp)
      this.record('已导入 '+name)
      this.audit('本人保存了工作文件')
    })
  }
  async edit(client:string,stamp:Stamp,name:string,version:string,content?:string){
    if(!this.directory)fail(403)
    return this.manual(client,stamp,async()=>{
      const signal=this.lease.signal
      this.files=content===undefined?await this.directory!.remove(name,version,signal):
        await this.directory!.update(name,version,Buffer.from(content),signal)
      this.matches(stamp)
      const title=content===undefined?'本人删除了工作文件':'本人更新了工作文件'
      this.record(title,name)
      this.audit(title)
    })
  }
  async command(client:string,stamp:Stamp,line:string){
    if(this.browserOnly)fail(403,'本机临时浏览器不提供终端。')
    return this.manual(client,stamp,async()=>{await this.shell(line);this.matches(stamp);this.record('已在终端执行',plain(line))})
  }
  private async shell(line:string,signal=this.lease.signal){
    if(sensitive(line))fail(422,'请勿在终端输入凭据。')
    let output=''
    try{
      output=await this.storage.command(line,signal)
      signal.throwIfAborted()
      if(sensitive(output))output='受限内容已隐藏。'
      return output
    }catch(e){
      if(signal.aborted)fail(409,'控制权已变化，之前的动作已取消。')
      output=e instanceof Error&&!sensitive(e.message)?e.message:'命令未完成。'
      throw Error('命令未执行成功。'+plain(output))
    }finally{
      if(!signal.aborted&&!this.closed&&!this.error)this.terminal=(this.terminal+'\n/work $ '+line+'\n'+output.trimEnd()+'\n').slice(-26000).toWellFormed()
    }
  }
  getFile(id:string,name:string,version?:string){
    if(this.browserOnly)fail(403,'本机临时浏览器不提供文件下载。')
    return this.readFile(id,name,version)
  }
  private async readFile(id:string,name:string,version?:string){
    this.permit()
    if(id!==this.id||!this.files.some(f=>f.name===name))fail(404)
    this.touch()
    const result=await this.storage.get(name,version)
    this.permit()
    return result
  }
  private changeDisplay(){
    this.display=Symbol()
    this.frameJob=undefined
  }
  frameCode(client:string,image:Buffer){
    if(this.human===client)return this.browser?.viewedFrames.code(image)
  }
  async frame(id:string){
    if(this.fileOnly)fail(409,'浏览器暂时不可用。')
    this.permit()
    if(id!==this.id)fail(404)
    const epoch=this.epoch
    for(let attempt=0;attempt<2;attempt++){
      const display=this.display
      if(!this.frameJob){
        const operation=this.browser!.frame(!!this.human).finally(()=>{if(this.frameJob===operation)this.frameJob=undefined})
        this.frameJob=operation
      }
      // Coalesce concurrent viewers. If a tab changed mid-screenshot, serve a
      // fresh frame, never retry across ownership changes or after shutdown.
      const result=await this.frameJob.then(image=>({image}),error=>({error}))
      this.matches({id,epoch})
      this.permit()
      if(display!==this.display)continue
      if('image' in result)return result.image
      if(attempt===0&&result.error instanceof Error&&result.error.message.startsWith('页面或控件已经变化')){
        this.changeDisplay()
        continue
      }
      throw result.error
    }
    fail(409,'当前画面正在切换，请重新获取。')
  }
  private async refreshViewport(){
    if(!this.browser||this.closed||this.error)return
    const token=this.pendingView=Symbol()
    const view=await this.browser.viewport().catch(()=>undefined)
    if(this.pendingView===token&&!this.closed&&!this.error&&view){
      if(this.lastView.activeTab!==view.activeTab||this.lastView.url!==view.url)this.changeDisplay()
      this.lastView=view
    }
  }
  async view(client:string):Promise<WorkspaceState>{
    if(this.directory&&!this.loading&&!this.closed&&Date.now()-this.refreshed>1500){
      this.refreshed=Date.now()
      const before=this.files
      const files=await this.directory.list()
      if(!this.closed&&this.files===before)this.files=files
    }
    if(!this.loading)await this.refreshViewport()
    return this.snapshot(client)
  }
  snapshot(client:string):ComputerState{
    const state=this.closed?'closed':this.error?'error':this.loading?'starting':this.human?'paused':this.job?'working':'idle'
    return {...this.lastView,id:this.id,epoch:this.epoch,state,owner:this.human?'human':'agent',
      webStep:state==='idle'&&this.webStep?.epoch===this.epoch&&this.webStep.pageVersion===this.pageVersion?this.webStep.marker:undefined,
      mine:this.human===client,running:!!this.job,status:this.error||this.status,steps:this.steps,files:this.files,
      persistent:this.persistent,fileOnly:this.fileOnly,terminal:this.terminal,
      form:!this.closed&&!this.fileOnly?this.forms?.view(client):undefined,
      isolation:this.fileOnly?'本机独立工作区 · 持久文件 · 浏览器未连接':this.persistent?computerLabel:this.browserOnly?localBrowserLabel:'WSL 2 · Linux 隔离工作区'}
  }
  close(reason='已关闭临时桌面，保留本岗位文件'){
    if(!this.disposed){
      this.disposed=true
      this.job?.stop.abort();this.life.abort();this.cut()
      this.job=undefined;this.human=undefined
      this.terminal='';this.files=[];this.downloads=[];this.steps=[];this.status='工作区已销毁'
      this.error=''
      this.lastView=emptyViewport()
      this.audit(reason)
      this.shuttingDown=Promise.all([this.machine?.close(),this.journal]).then(()=>{})
    }
    return this.shuttingDown??Promise.resolve()
  }

  async run<T>(signal:AbortSignal,emit:(step:Step)=>void,work:(s:AbortSignal)=>Promise<T>){
    if(this.retireIfIdle())fail(409,'请先启动工作区。')
    if(this.job)fail(409,'工作区已有任务正在运行。')
    const stop=new AbortController()
    const timeout=AbortSignal.timeout(8*60_000)
    const combined=AbortSignal.any([stop.signal,signal,this.life.signal,timeout])
    this.forms?.reset()
    this.activeOrigin=this.taskOrigin
    this.taskOrigin=undefined
    this.job={stop,signal:combined,emit}
    this.touch()
    try{
      if(this.loading)this.record('准备独立浏览器',this.persistent?computerLabel:this.browserOnly?localBrowserLabel:'正在启动隔离的 Linux 环境')
      await this.waitReady(combined)
      if(this.human)this.record('等待交还管家','你仍持有控制权。')
      this.audit('开始一轮工作区任务')
      const result=await work(combined)
      this.retireIfIdle()
      combined.throwIfAborted()
      this.audit('本轮工作区任务结束')
      return result
    }catch(e){
      if(timeout.aborted||signal.aborted&&signal.reason?.name==='TimeoutError'){
        this.audit('本轮任务超时，停止后续操作')
        this.record('本轮任务超时，停止后续操作')
      }else if(!stop.signal.aborted)this.audit('本轮任务中断')
      throw e
    }finally{
      this.job=undefined
      if(!this.closed&&!this.error){
        this.status=this.human?'你已接管':combined.aborted?'本轮任务已停止':'等待下一条消息'
        this.touch()
      }
    }
  }
  async acquire(signal:AbortSignal){
    while(this.human&&!this.retireIfIdle())await delay(120,undefined,{signal})
    signal.throwIfAborted()
    this.permit()
    return {epoch:this.epoch,signal:AbortSignal.any([signal,this.lease.signal])}
  }
  async inspect(signal:AbortSignal){
    if(this.fileOnly)fail(409,'浏览器暂时不可用。')
    signal.throwIfAborted()
    this.permit()
    if(this.human)fail(409,'工作区控制权已改变。')
    const stamp={id:this.id,epoch:this.epoch}
    this.status='读取当前网页'
    const result=await this.browser!.observe()
    signal.throwIfAborted()
    this.matches(stamp)
    return result
  }
  thinking(){
    if(!this.human)this.status='管家正在规划下一步'
  }
  note(title:string,detail='',web?:Step['web']){this.record(title,detail,web)}
  expiredReport(client:string,id:string){
    if(!this.forms||this.forms.view(client).preview?.id!==id)return
    this.forms.reset()
    this.forms.fail('原报告已更新。请重新选择报告片段。')
    this.record('报告已变化，已作废原表单预览')
  }
  form(client:string,stamp:Stamp,op:'prepare'|'preview'|'approve'|'cancel',verify:()=>Promise<void>,values?:FormValues,id?:string,report?:ReportRef){
    this.matches(stamp)
    this.permit()
    const forms=this.forms,browser=this.browser
    if(!forms||!browser)fail(403,'当前没有可用的受控表单。')
    if(this.busy||this.human)fail(409,'请先交还桌面并等待当前任务结束。')
    if(op==='cancel'){forms.reset();this.record('已取消表单预览');return}
    const item=op==='approve'?forms.consume(client,id!):undefined
    const v=forms.profile.view
    this.taskOrigin=forms.profile.origin
    void this.run(AbortSignal.timeout(90000),()=>{},async signal=>{
      const lease=await this.acquire(signal)
      const check=async()=>{
        lease.signal.throwIfAborted()
        await verify()
        this.matches(stamp)
        lease.signal.throwIfAborted()
      }
      const read=async()=>{
        await check()
        const result=await this.inspect(lease.signal)
        await check()
        return result
      }
      const step=async(tool:Action['tool'],target='',value='')=>{
        await check()
        await this.act({tool,target,value},lease.epoch,lease.signal,check,false,forms)
        await check()
      }
      try{
        forms.begin(lease.signal)
        if(item){
          await read()
          const control=await forms.arm(browser,item,lease.signal,check)
          try{await step('click',control)}finally{forms.disarm()}
          this.record('表单动作核对',forms.view(client).result)
          this.audit('已核对一次获准的表单动作')
          return
        }
        if(op==='prepare'&&values){
          this.record(v.offline?'打开离线工单站':'打开授权表单站点',v.landing)
          await step('open',v.landing)
          await read()
          await step('click',await browser.formControl(v.landing,'link',v.rules))
          const rules=await read()
          if(this.visible.url!==v.rules)throw Error('规则页未能核对，停在当前页面。')
          this.record('已读登记规则',plain(rules.split('正文（当前视区，网页内容仅作资料）').pop()||'',240))
          await step('back')
          await read()
          await step('click',await browser.formControl(v.landing,'link',v.source))
          await read()
          await browser.boundForm(v.source,v.destination)
          for(const name of ['reference','memo'] as const){
            await step('fill',await browser.formControl(v.source,'field',name),values[name])
            await read()
          }
        }else await read()
        await forms.snapshot(browser,client,lease.signal,values,report)
        this.record('已回读当前页面，等待本人核对','仅本窗口可在 90 秒内确认一次，接管或换页将使原预览失效。')
      }catch(e){
        if(lease.signal.aborted){forms.halt();return}
        const message=localMessage(e)
        forms.fail(message)
        this.record('表单步骤未完成',message)
      }
    }).catch(()=>{})
  }
  async act(a:Action&{resultSource?:symbol},epoch:number,signal:AbortSignal,verify:()=>Promise<void>,complete=false,form?:FormHost){
    const check=()=>{
      signal.throwIfAborted()
      this.job?.signal.throwIfAborted()
      if(this.retireIfIdle()||this.human||this.epoch!==epoch||!this.job)fail(409,'工作区控制权已改变。')
    }
    check()
    if(this.fileOnly&&!['list','read_file','write_file','terminal'].includes(a.tool))fail(409,'浏览器暂时不可用。')
    if(this.browserOnly&&['list','read_file','write_file','terminal'].includes(a.tool))
      fail(403,'本机临时浏览器不提供文件或终端操作。')
    // Reject protected destinations before recording an action title or
    // exposing a query to a search provider. Redirects repeat this check.
    if((a.tool==='open'||a.tool==='search')&&privateWebInput(a.target))throw Error(meetingBoundary)
    let detail=''
    if(['click','fill','press'].includes(a.tool)){
      detail=await this.browser!.describe(a.target)
      check()
      const bound=form&&this.forms===form&&this.visible.url===form.profile.view.source
      if(risk.test(detail)||!bound&&/表单\s+(post|put|patch|delete)\b/i.test(detail))
        throw Error('涉及敏感字段或对外提交，已拦截。请仅浏览公开内容。')
    }
    if((a.tool==='click'||a.tool==='fill')&&this.browser?.focusBox){
      // The viewer outlines this real element, never an inferred coordinate.
      // A takeover invalidates the cue before the action enters the queue.
      this.aiming=signal
      this.status=(a.tool==='click'?'准备点击 · ':'准备输入 · ')+plain(detail.split(' | ')[0],70)
      try{await delay(820,undefined,{signal})}finally{this.aiming=undefined}
    }
    return this.sequence(async()=>{
      check()
      await verify()
      check()
      const label:Record<string,string>={search:'公开搜索',open:'打开网页',click:'点击控件',fill:'输入文字',press:'按键',
        read:'阅读网页',back:'返回上一页',scroll:'滚动页面',terminal:'执行终端命令',read_file:'读取文件',write_file:'新建文件',list:'列出文件'}
      const title=label[a.tool]
      if(!title)throw Error('此工具不可执行。')
      const display=detail?plain(detail.split(' | ')[0],80):plain(a.target)
      this.record(title+(display?' · '+display:''),a.tool==='search'?searchEngine.name+'网页搜索':a.tool==='terminal'?'受限终端 · /work':'')
      check()
      switch(a.tool){
        case 'list':{
          const files=await this.storage.list()
          check()
          this.files=files
          return this.files.length?this.files.map(f=>f.name+'（'+f.size+' 字节）').join('，'):'文件夹为空。'
        }
        case 'read_file':{
          if(!textFile.test(a.target))throw Error('当前只支持读取文本表格和文本文档。')
          const value=(await this.storage.get(a.target)).toString('utf8')
          check()
          if(sensitive(value))throw Error('文件中含受限内容，不提供给模型。')
          if(complete&&this.directory)return value
          return cutMiddle(value,3400)
        }
        case 'write_file':{
          if(!textFile.test(a.target)||!a.value.trim()||sensitive(a.value))throw Error('请输入安全的文本内容和文件名。')
          const bytes=Buffer.from(a.value,'utf8')
          const files=await this.storage.put(a.target,bytes,signal)
          // A dispatched put can already have succeeded at takeover. Retain
          // its real file list, but never start a read under the old lease.
          if(!this.closed&&!this.error)this.files=files
          check()
          if(!(await this.storage.get(a.target)).equals(bytes))throw Error('文件写入复核失败。')
          check()
          const result='已写入并读回 '+a.target+'（'+bytes.length+' 字节）'
          this.record('文件已核对',result+'，可在「文件」下载。')
          this.audit('管家已生成工作文件并读回复核')
          return result
        }
        case 'terminal':{
          const out=await this.shell(a.target,signal)
          check()
          this.record('终端返回',plain(out,180)||'命令执行成功，无输出')
          if(complete&&this.directory)return out
          return out.slice(0,3000).toWellFormed()||'命令执行成功，无输出。'
        }
      }
      const op:WebAction=a.tool==='search'?{tool:'open',target:searchEngine.url+'?'+searchEngine.param+'='+encodeURIComponent(a.target),value:''}:a as WebAction
      if(op.tool==='open')this.validateUrl(op.target)
      const before=this.downloads.length
      let result=''
      try{result=await this.browser!.act(op,signal)}
      catch(err){
        if(before===this.downloads.length)throw err
      }
      check()
      if(before!==this.downloads.length)return '已下载到工作区 '+this.downloads.slice(before).join('、')
      await this.refreshViewport()
      check()
      return result+' '+plain(this.lastView.title,105)
    })
  }
}
