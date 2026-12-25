import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {fail,type Context} from '../store.ts'
import {Sandbox,textFile} from './sandbox.ts'
import {DeskBrowser} from './browser.ts'
import {home,connectNetwork,publicAddress} from './network.ts'
import {sensitive} from '../chat/content.ts'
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
  private machine?:Sandbox
  private browser?:DeskBrowser
  private life=new AbortController()
  private job?:SignalJob
  private lease=new AbortController()
  private human?:string
  private epoch=1
  private serial=0
  private loading=true
  private error=''
  private status='启动 Linux 工作区'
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
  constructor(session:Context){
    this.session=session
    this.started=this.boot()
  }
  get closed(){return this.disposed}
  get broken(){return !!this.error}
  get busy(){return !!this.job}
  get paused(){return !!this.human}
  get version(){return this.epoch}
  get documents(){return this.files.slice()}
  get visible(){return this.lastView}
  get idle(){return Date.now()-this.lastActivity}
  touch(){this.lastActivity=Date.now()}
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
        validateUrl:async(url:string)=>publicAddress(url),
        // A request belongs to the control generation in which it began.
        // Cancelling the model must not also cancel a human's later requests.
        operationSignal:()=>this.job&&!this.human?AbortSignal.any([this.lease.signal,this.job.signal]):this.lease.signal,
        download:async(name:string,bytes:Buffer)=>{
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
      this.browser=new DeskBrowser(context,hooks)
      await this.browser.init(home)
      this.life.signal.throwIfAborted()
      await this.refreshViewport()
      this.life.signal.throwIfAborted()
      if(lost)throw Error('启动期间工作区连接中断。')
      this.record('工作区就绪','Linux · Chromium · 独立临时文件')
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
    this.error=err instanceof Error&&err.message.startsWith('尚未准备')?err.message:'工作区连接中断，请检查 WSL 和浏览器组件后重启工作区。'
    this.record(this.error)
    this.job?.stop.abort()
    this.life.abort()
    void this.machine?.close()
  }
  async waitReady(signal:AbortSignal){
    while(this.loading&&!this.closed&&!this.error)await delay(150,undefined,{signal})
    signal.throwIfAborted()
    if(this.closed||this.error||!this.browser)fail(409,this.error||'请重新启动工作区。')
    await this.started
  }
  private permit(){
    if(this.closed||this.error||this.loading)fail(409,this.error||'工作区尚未就绪。')
  }
  private record(title:string,detail=''){
    if(this.closed)return
    const step={id:++this.serial,title,detail,at:Date.now()}
    this.steps=[...this.steps.slice(-65),step]
    this.status=title
    if(!this.job?.signal.aborted)this.job?.emit({title,detail})
    this.touch()
  }
  private cut(){
    this.epoch++
    this.pendingView=undefined
    this.changeDisplay()
    this.lease.abort()
    this.lease=new AbortController()
    this.touch()
  }
  private matches(stamp:Stamp){
    if(this.closed||stamp.id!==this.id||stamp.epoch!==this.epoch)fail(409,'控制权已变化，之前的动作已取消。')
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
      this.job?.stop.abort()
      this.cut()
      this.record('已停止本轮任务','已完成的步骤和文件仍保留在工作区。')
      return
    }
    this.permit()
    if(op==='take'){
      // Invalidate an in-flight plan immediately. Only previously dispatched
      // operations may settle; queued actions recheck this lease at dispatch.
      this.cut()
      this.human=client
      this.record('已交由你操作','模型暂停，交还后会重新读取现场。')
      // Do not wait for a previously dispatched command or remote navigation.
      // New manual input still runs through sequence() in dispatch order.
    }else{
      if(this.human!==client)fail(409,'请从当前控制窗口交还。')
      await this.sequence(async()=>{
        this.matches(stamp)
        this.cut()
        this.human=undefined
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
  async input(client:string,stamp:Stamp,e:HumanInput){
    return this.manual(client,stamp,async()=>{
      await this.browser!.input(e)
      if(stamp.epoch===this.epoch&&['tab','closeTab','navigate','reload','back','forward'].includes(e.type))
        this.changeDisplay()
    })
  }
  async upload(client:string,stamp:Stamp,name:string,buf:Buffer){
    return this.manual(client,stamp,async()=>{
      if(!textFile.test(name)||buf.length>400*1024||!buf.length)fail(422,'只接受 400 KB 以内的文本文件。')
      const text=buf.toString('utf8')
      if(text.includes('\ufffd')||sensitive(text))fail(422,'请使用不含凭据的 UTF-8 文本。')
      const files=await this.machine!.put(name,buf)
      this.permit()
      this.files=files
      this.matches(stamp)
      this.record('已导入 '+name)
    })
  }
  async command(client:string,stamp:Stamp,line:string){
    return this.manual(client,stamp,async()=>{await this.shell(line);this.matches(stamp);this.record('已在终端执行',plain(line))})
  }
  private async shell(line:string){
    if(sensitive(line))fail(422,'请勿在终端输入凭据。')
    let output=''
    try{
      output=await this.machine!.command(line)
      if(sensitive(output))output='受限内容已隐藏。'
      return output
    }catch(e){
      output=e instanceof Error&&!sensitive(e.message)?e.message:'命令未完成。'
      throw Error('命令未执行成功。'+plain(output))
    }finally{
      if(!this.closed&&!this.error)this.terminal=(this.terminal+'\n/work $ '+line+'\n'+output.trimEnd()+'\n').slice(-26000).toWellFormed()
    }
  }
  async getFile(id:string,name:string){
    this.permit()
    if(id!==this.id||!this.files.some(f=>f.name===name))fail(404)
    this.touch()
    const result=await this.machine!.get(name)
    this.permit()
    return result
  }
  private changeDisplay(){
    this.display=Symbol()
    this.frameJob=undefined
  }
  async frame(id:string){
    this.permit()
    if(id!==this.id)fail(404)
    const epoch=this.epoch
    for(let attempt=0;attempt<2;attempt++){
      const display=this.display
      if(!this.frameJob){
        const operation=this.browser!.frame().finally(()=>{if(this.frameJob===operation)this.frameJob=undefined})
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
    if(!this.loading)await this.refreshViewport()
    return this.snapshot(client)
  }
  snapshot(client:string):WorkspaceState{
    const state=this.closed?'closed':this.error?'error':this.loading?'starting':this.human?'paused':this.job?'working':'idle'
    return {...this.lastView,id:this.id,epoch:this.epoch,state,owner:this.human?'human':'agent',
      mine:this.human===client,running:!!this.job,status:this.error||this.status,steps:this.steps,files:this.files,
      terminal:this.terminal,isolation:'WSL 2 · Linux 隔离工作区'}
  }
  close(){
    if(!this.disposed){
      this.disposed=true
      this.job?.stop.abort();this.life.abort();this.cut()
      this.job=undefined;this.human=undefined
      this.terminal='';this.files=[];this.downloads=[];this.steps=[];this.status='工作区已销毁'
      this.error=''
      this.lastView=emptyViewport()
      this.shuttingDown=this.machine?.close()
    }
    return this.shuttingDown??Promise.resolve()
  }

  async run<T>(signal:AbortSignal,emit:(step:Step)=>void,work:(s:AbortSignal)=>Promise<T>){
    if(this.job)fail(409,'工作区已有任务正在运行。')
    if(this.closed)fail(409,'请先启动工作区。')
    const stop=new AbortController()
    const combined=AbortSignal.any([stop.signal,signal,this.life.signal])
    this.job={stop,signal:combined,emit}
    this.touch()
    try{
      if(this.loading)this.record('准备独立浏览器','正在启动隔离的 Linux 环境')
      await this.waitReady(combined)
      if(this.human)this.record('等待交还管家','你仍持有控制权。')
      const result=await work(combined)
      combined.throwIfAborted()
      return result
    }finally{
      this.job=undefined
      if(!this.closed&&!this.error){
        this.status=this.human?'你已接管':combined.aborted?'本轮任务已停止':'等待下一条消息'
        this.touch()
      }
    }
  }
  async acquire(signal:AbortSignal){
    while(this.human&&!this.closed)await delay(120,undefined,{signal})
    signal.throwIfAborted()
    this.permit()
    return {epoch:this.epoch,signal:AbortSignal.any([signal,this.lease.signal])}
  }
  async inspect(signal:AbortSignal){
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
  note(title:string,detail=''){this.record(title,detail)}
  async act(a:Action,epoch:number,signal:AbortSignal,verify:()=>Promise<void>){
    const check=()=>{
      signal.throwIfAborted()
      this.job?.signal.throwIfAborted()
      if(this.human||this.epoch!==epoch||this.closed||!this.job)fail(409,'工作区控制权已改变。')
    }
    check()
    let detail=''
    if(['click','fill','press'].includes(a.tool)){
      detail=await this.browser!.describe(a.target)
      check()
      if(risk.test(detail)||/表单\s+(post|put|patch|delete)\b/i.test(detail))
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
      this.record(title+(display?' · '+display:''),a.tool==='search'?'搜狗网页搜索':a.tool==='terminal'?'受限终端 · /work':'')
      check()
      switch(a.tool){
        case 'list':{
          const files=await this.machine!.list()
          check()
          this.files=files
          return this.files.length?this.files.map(f=>f.name+'（'+f.size+' 字节）').join('，'):'文件夹为空。'
        }
        case 'read_file':{
          if(!textFile.test(a.target))throw Error('当前只支持读取文本表格和文本文档。')
          const value=(await this.machine!.get(a.target)).toString('utf8')
          check()
          if(sensitive(value))throw Error('文件中含受限内容，不提供给模型。')
          return value.slice(0,3400).toWellFormed()+(value.length>3400?'…〔文件节选〕':'')
        }
        case 'write_file':{
          if(!textFile.test(a.target)||!a.value.trim()||sensitive(a.value))throw Error('请输入安全的文本内容和文件名。')
          const bytes=Buffer.from(a.value,'utf8')
          const files=await this.machine!.put(a.target,bytes)
          // A dispatched put can already have succeeded at takeover. Retain
          // its real file list, but never start a read under the old lease.
          if(!this.closed&&!this.error)this.files=files
          check()
          if(!(await this.machine!.get(a.target)).equals(bytes))throw Error('文件写入复核失败。')
          check()
          const result='已写入并读回 '+a.target+'（'+bytes.length+' 字节）'
          this.record('文件已核对',result+'，可在「文件」下载。')
          return result
        }
        case 'terminal':{
          const out=await this.shell(a.target)
          check()
          this.record('终端返回',plain(out,180)||'命令执行成功，无输出')
          return out.slice(0,3000).toWellFormed()||'命令执行成功，无输出。'
        }
      }
      const op:WebAction=a.tool==='search'?{tool:'open',target:'https://www.sogou.com/web?query='+encodeURIComponent(a.target),value:''}:a as WebAction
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
