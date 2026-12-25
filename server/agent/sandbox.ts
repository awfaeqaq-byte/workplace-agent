import {spawn,type ChildProcessWithoutNullStreams as Child} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium,type Browser,type ConnectOverCDPTransport} from 'playwright'
import {fileName,type FileInfo} from '../../shared/workspace.ts'
export {fileName,textFile} from '../../shared/workspace.ts'

const root=fileURLToPath(new URL('../../',import.meta.url))
export const ready=()=>process.platform==='win32'&&existsSync(join(root,'.local/p0/runtime/ready'))
export const localBrowserMode=process.platform==='darwin'||process.platform==='linux'
export const localBrowserLabel='本机临时浏览器 · Chromium · 仅公开只读'

// A fresh, non-persistent browser. There is no file or shell child process in
// this mode. The Node route handler fulfils approved requests itself. Chromium
// must not independently dial destinations if a request misses interception.
async function temporaryBrowser(){
  const env:Record<string,string>={}
  for(const key of ['PATH','HOME','LANG','LC_ALL','TMPDIR','TMP','TEMP','XDG_RUNTIME_DIR']){
    if(process.env[key])env[key]=process.env[key]
  }
  const candidates=[
    {},{channel:'chrome'},
    ...['/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/chromium','/usr/bin/chromium-browser']
      .filter(p=>existsSync(p)).map(executablePath=>({executablePath})),
    {channel:'msedge'},
  ]
  for(const options of candidates){
    try{
      return await chromium.launch({...options,headless:true,chromiumSandbox:true,env,timeout:10000,args:[
        '--disable-background-networking','--disable-sync','--disable-component-update','--disable-quic',
        '--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=http://127.0.0.1:0','--proxy-bypass-list=<-loopback>',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ]})
    }catch{/* The Playwright-managed build and installed browser channels are optional. */}
  }
  throw Error('尚未准备可用的本机浏览器，请安装 Chromium 或 Chrome 并确认浏览器可启动。')
}

function launch(kind:'browser'|'files'){
  if(!ready())throw Error('尚未准备 WSL 工作区，请检查本地组件。')
  const env:NodeJS.ProcessEnv={}
  for(const [name,value] of Object.entries(process.env))if(/^(windir|systemroot|userprofile|localappdata|temp|tmp|systemdrive)$/i.test(name))env[name]=value
  const child=spawn(join(process.env.SystemRoot??'C:\\Windows','System32','wsl.exe'),
    ['-d','Ubuntu','-u','nobody','--exec','/usr/bin/python3','-I','-B','server/agent/linux/launch.py',kind],
    {cwd:root,env,windowsHide:true,stdio:'pipe'})
  child.stderr.resume()
  child.stdin.on('error',()=>{if(!child.killed)child.kill()})
  child.on('error',()=>{})
  return child
}
function terminate(child:Child){
  if(child.exitCode!==null||child.signalCode!==null)return Promise.resolve()
  return new Promise<void>(resolve=>{
    const kill=setTimeout(()=>{child.kill();resolve()},2300)
    child.once('exit',()=>{clearTimeout(kill);resolve()})
    child.stdin.end()
  })
}

// Native Chrome CDP pipe. No debug port or host filesystem.
function wire(child:Child){
  let pending='',closed=false
  const pipe:ConnectOverCDPTransport={
    send(m){if(!closed&&child.stdin.writable)child.stdin.write(JSON.stringify(m)+'\0')},
    close(){void terminate(child)}
  }
  const close=()=>{if(!closed){closed=true;pipe.onclose?.('隔离浏览器已断开')}}
  child.once('error',close)
  child.once('close',close)
  child.stdout.setEncoding('utf8').on('data',(data:string)=>{
    if(closed)return
    const parts=(pending+data).split('\0')
    pending=parts.pop()!
    if(pending.length>32*1024**2){pipe.close();return}
    try{for(const item of parts)if(item)pipe.onmessage?.(JSON.parse(item))}
    catch{pipe.close();close()}
  })
  return pipe
}

type Pending={resolve:(value:unknown)=>void;reject:(reason:Error)=>void}
export class Sandbox{
  private browserProcess?:Child
  private fileProcess?:Child
  private requests=new Map<number,Pending>()
  private counter=0
  private closed=false
  private browser?:Browser
  private onLoss:()=>void
  constructor(onLoss:()=>void){
    this.onLoss=onLoss
    if(localBrowserMode)return
    this.fileProcess=launch('files')
    this.browserProcess=launch('browser')
    for(const child of [this.fileProcess,this.browserProcess]){
      child.once('close',()=>this.lost())
      child.once('error',()=>this.lost())
    }
    const feed=createInterface({input:this.fileProcess.stdout,crlfDelay:Infinity})
    feed.on('line',line=>{
      try{
        const {id,result,error}=JSON.parse(line)
        const entry=this.requests.get(id)
        if(!entry)return
        this.requests.delete(id)
        if(error)entry.reject(Error(String(error).slice(0,540)))
        else entry.resolve(result)
      }catch{this.lost()}
    })
  }
  private lost(){
    if(this.closed)return
    void this.close()
    this.onLoss()
  }
  async start(){
    if(this.closed)throw Error('工作区已关闭。')
    const [browser]=localBrowserMode?[await temporaryBrowser()]:await Promise.all([
      chromium.connectOverCDP(wire(this.browserProcess!),{timeout:45000,isLocal:false,noDefaults:true}),
      this.request<FileInfo[]>({op:'list'},45000)
    ])
    this.browser=browser
    if(this.closed){await browser.close();throw Error('工作区已关闭。')}
    browser.once('disconnected',()=>this.lost())
    return browser.newContext({
      viewport:{width:1120,height:720},screen:{width:1120,height:720},locale:'zh-CN',
      timezoneId:'Asia/Shanghai',serviceWorkers:'block',acceptDownloads:false,
      permissions:[],javaScriptEnabled:!localBrowserMode,bypassCSP:false,ignoreHTTPSErrors:false,
    })
  }
  private request<T>(payload:object,timeout=20000):Promise<T>{
    if(localBrowserMode)return Promise.reject(Error('本机临时浏览器只支持公开网页，不提供文件或终端操作。'))
    if(this.closed||!this.fileProcess?.stdin.writable)return Promise.reject(Error('文件工作区不可用。'))
    const id=++this.counter
    const {resolve,reject,promise}=Promise.withResolvers<unknown>()
    const timer=setTimeout(()=>{
      this.requests.delete(id)
      reject(Error('工作区操作超时，请检查文件列表后再试。'))
    },timeout)
    this.requests.set(id,{resolve,reject})
    this.fileProcess.stdin.write(JSON.stringify({...payload,id})+'\n')
    return promise.finally(()=>clearTimeout(timer)) as Promise<T>
  }
  list(){return this.request<FileInfo[]>({op:'list'})}
  command(command:string){
    if(!command.trim()||command.length>480)throw Error('请输入 480 字以内的受限命令。')
    return this.request<string>({op:'command',command})
  }
  put(name:string,bytes:Buffer){
    if(!fileName(name))throw Error('请使用单个常见文档、文本、表格或图片文件名。')
    if(bytes.length>8*1024*1024)throw Error('单文件不能超过 8 MB。')
    return this.request<FileInfo[]>({op:'put',name,data:bytes.toString('base64')})
  }
  async get(name:string){
    if(!fileName(name))throw Error('文件名不可用。')
    const raw=await this.request<string>({op:'read',name})
    return Buffer.from(raw,'base64')
  }
  async close(){
    if(this.closed)return
    this.closed=true
    for(const {reject} of this.requests.values())reject(Error('工作区已关闭。'))
    this.requests.clear()
    if(this.browser)await Promise.race([this.browser.close().catch(()=>{}),delay(800,undefined,{ref:false})])
    await Promise.allSettled([this.browserProcess&&terminate(this.browserProcess),this.fileProcess&&terminate(this.fileProcess)])
  }
}
