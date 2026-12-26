import {randomUUID,createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {request} from 'node:https'
import {z} from 'zod'
import type {BrowserContext,Page,Route} from 'playwright'
import type {Context} from '../store.ts'
import {fail} from '../store.ts'
import type {DeskBrowser} from './browser.ts'
import type {WorkFiles} from './files.ts'
import {fetchOnce,publicAddress,resolvePublicAddresses} from './network.ts'
import {sensitive} from '../chat/content.ts'
import {people,type Actor} from '../../shared/flows.ts'
import type {FormValues,FormPreview,FormView,ReportRef} from '../../shared/computer.ts'

const clean=(s:string)=>!sensitive(s)&&s.isWellFormed()&&!/https?:|[<>@\r\n]|(?:\d[- ]?){11}/i.test(s)
const reference=z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/).refine(clean)
const memo=z.string().trim().min(3).max(240).refine(clean)
export const formValues=z.strictObject({reference,memo})
const path=z.string().regex(/^\/[A-Za-z0-9_/-]{0,100}$/).refine(s=>!s.includes('//'))
const config=z.strictObject({
  tenant:z.string().min(8).max(128),actors:z.array(z.enum(Object.keys(people) as Actor[])).min(1),
  name:z.string().min(2).max(60).refine(clean),
  origin:z.string(),landing:path,rules:path,source:path,destination:path,
  tokenEnv:z.string().regex(/^NEXUS_FORM_(?:[A-Z0-9_]+_)?TOKEN$/)
})
type Profile={view:FormView;origin:string;secret?:string}
const offline='https://forms.nexus.test'
const sample:Profile={origin:offline,view:{offline:true,name:'本机工单演练',landing:offline+'/',
  rules:offline+'/rules',source:offline+'/new',destination:offline+'/tickets'}}

export async function formProfile(session:Context):Promise<Profile|undefined>{
  if(!process.env.NEXUS_FORM_CONFIG)return sample
  if(!session.device)return
  try{
    const c=config.parse(JSON.parse(await readFile(process.env.NEXUS_FORM_CONFIG,'utf8')))
    const {origin}=c
    if(session.tenant!==c.tenant||!c.actors.includes(session.actor))return
    if(new URL(publicAddress(origin)).origin!==origin||!origin.startsWith('https://'))return
    const paths=[c.landing,c.rules,c.source,c.destination]
    const secret=process.env[c.tokenEnv]
    if(!secret||!/^[!-~]{16,2048}$/.test(secret)||new Set(paths).size!==4||paths.some(p=>publicAddress(origin+p)!==origin+p))return
    return {origin,secret,view:{offline:false,name:c.name,landing:origin+c.landing,rules:origin+c.rules,
      source:origin+c.source,destination:origin+c.destination}}
  }catch{return}
}

function html(body:string){
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>岗位工作台 · 离线演练</title>'+
    '<style>body{font:20px/1.6 system-ui;background:#edf3f1;color:#18473f}main{max-width:720px;margin:50px auto;background:white;padding:36px 46px;border-radius:18px}'+
    'h1{font-size:32px}a,button{display:inline-block;background:#146c5c;padding:10px 22px;color:white;border:none;border-radius:9px;font:inherit;text-decoration:none;margin:8px 14px 0 0}'+
    'label{display:block}input,textarea{display:block;border:1px solid #a5bdb5;font:inherit;border-radius:7px;width:98%;padding:8px;margin:5px 0 12px}small{color:#657975}</style></head>'+
    '<body><main><small>本机工单服务　/　离线演练，不连接外部网站</small>'+body+'</main></body></html>'
}
function fixture(url:string){
  const {landing,rules,source}=sample.view
  if(url===landing)return html('<h1>设备服务台</h1><p>查阅登记要求后，补充设备跟进记录。</p><a href="/rules">查看登记规则</a><a href="/new">填写工作记录</a>')
  if(url===rules)return html('<h1>登记规则</h1><p>请核对工单编号，仅登记允许披露的事项。不得填写联系人、凭据或原始附件。</p><p>请返回服务台填写。</p>')
  if(url===source)return html('<h1>新增工作记录</h1><form action="/tickets" method="post"><label>工单编号<input name="reference" required></label>'+
    '<label>工作说明<textarea rows="3" name="memo" required></textarea></label><button type="submit">登记记录</button></form><p>先在工作区确认预览，才能登记。</p>')
  throw Error('地址不在允许范围内。')
}
const digest=(view:FormView,v:FormValues)=>createHash('sha256').update(JSON.stringify([view.source,view.destination,v.reference,v.memo])).digest('hex')
type Verify=()=>Promise<void>
type Grant={preview:FormPreview;page:Page;verify:Verify;signal:AbortSignal;done:boolean}
const receipt=z.strictObject({id:z.uuid(),digest:z.string().length(64),reference,receipt:z.string().regex(/^[A-Za-z0-9_-]{1,72}$/)})

// The only business write path. Never follow redirects, retry, forward browser
// headers or expose the server credential to the page. DNS is pinned once.
async function post(profile:Profile,grant:Grant,payload:string){
  const {preview:p}=grant
  const signal=AbortSignal.any([grant.signal,AbortSignal.timeout(8000)])
  const url=new URL(publicAddress(profile.view.destination))
  const [ip]=await resolvePublicAddresses(url.hostname)
  await grant.verify()
  signal.throwIfAborted()
  if(p.expires<=Date.now())throw Error('批准已过期。')
  const response=await new Promise<import('node:http').IncomingMessage>((resolve,reject)=>{
    const q=request(url,{agent:false,family:4,method:'POST',signal,lookup:(_host,_opts,cb)=>cb(null,ip,4),
      headers:{'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(payload),
        'Idempotency-Key':p.id,'X-Nexus-Content-Digest':p.digest,authorization:'Bearer '+profile.secret}},resolve)
    q.once('error',reject)
    q.end(payload)
  })
  try{
    if(response.statusCode!==200&&response.statusCode!==201||!/^application\/json\b/i.test(String(response.headers['content-type'])))throw Error()
    let bytes=Buffer.alloc(0)
    for await(const chunk of response){
      if(chunk.length+bytes.length>4096)throw Error()
      bytes=Buffer.concat([bytes,chunk])
    }
    const ack=receipt.parse(JSON.parse(bytes.toString()))
    if(ack.id!==p.id||ack.digest!==p.digest||ack.reference!==p.reference||sensitive(ack.receipt))throw Error()
    return ack.receipt
  }finally{response.destroy()}
}

export class FormHost{
  readonly profile:Profile
  private files:WorkFiles
  private staged?:{client:string;preview:FormPreview;page:Page}
  private boundReport?:ReportRef
  private grant?:Grant
  private reading?:AbortSignal
  private result=''
  private receipt=''
  constructor(profile:Profile,files:WorkFiles){
    this.profile=profile
    this.files=files
  }
  async attach(context:BrowserContext){
    const previous=await this.files.lastForm()
    if(previous){
      this.result='上次动作 '+previous.id+(previous.receipt?' 已有回执。':' 结果待核对，请勿重发。')
      this.receipt=previous.receipt||''
    }
    await context.route('**/*',async route=>{
      try{await this.route(route)}catch{await route.abort('blockedbyclient').catch(()=>{})}
    })
  }
  private async route(route:Route){
    const req=route.request(),url=req.url(),v=this.profile.view
    if(new URL(url).origin!==this.profile.origin){
      // First navigation in a popup can predate its Playwright Frame.
      // The public network guard still checks the entire navigation. Block
      // third-party resources requested by an authorized form as before.
      if(!req.isNavigationRequest()&&req.frame().url().startsWith(this.profile.origin+'/'))return route.abort('blockedbyclient')
      return route.fallback()
    }
    if(req.resourceType()!=='document'||!req.isNavigationRequest()||req.frame().parentFrame())return route.abort('blockedbyclient')
    const send=(body:string)=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',body,
      headers:{'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'",
        'Referrer-Policy':'no-referrer','Cache-Control':'no-store'}})
    if(req.method()==='GET'&&[v.landing,v.rules,v.source].includes(url)&&this.reading&&!this.reading.aborted){
      if(v.offline)return send(fixture(url))
      const signal=AbortSignal.any([this.reading,AbortSignal.timeout(8500)])
      const address=new URL(publicAddress(url))
      const [ip]=await resolvePublicAddresses(address.hostname)
      const page=await fetchOnce(address,ip,'GET','text/html',signal)
      signal.throwIfAborted()
      if(page.status!==200||!/^text\/html\b/i.test(page.headers['content-type']||'')||page.body.length>256000)throw Error()
      const body=new TextDecoder('utf-8',{fatal:true}).decode(page.body)
      if(/<meta\b[^>]*http-equiv|<iframe\b|<script\b/i.test(body))throw Error()
      return send(body)
    }
    const g=this.grant
    if(!g||g.done||req.method()!=='POST'||url!==v.destination||req.frame()!==g.page.mainFrame()||
      !/^application\/x-www-form-urlencoded\b/.test(req.headers()['content-type']||''))return route.abort('blockedbyclient')
    g.done=true
    const p=g.preview
    const body=new URLSearchParams({reference:p.reference,memo:p.memo}).toString()
    if(req.postData()!==body)throw Error()
    await g.verify()
    g.signal.throwIfAborted()
    if(p.expires<=Date.now())throw Error()
    const previous=await this.files.reserveForm(p.id,p.digest,g.signal,p.report)
    if(previous){
      this.result='相同请求已有动作 '+previous.id+'，未重复提交。'
      this.receipt=previous.receipt||''
      return send(html('<h1>未重复提交</h1>'))
    }
    this.result='动作 '+p.id+' 结果待核对，不会自动重发。'
    this.receipt=''
    g.signal.throwIfAborted()
    const code=v.offline?'LOCAL-'+p.id.slice(0,12):await post(this.profile,g,body)
    await this.files.confirmForm(p.id,code)
    this.result=(v.offline?'离线演练已登记。':'已核对企业回执。')+'动作 '+p.id
    this.receipt=code
    return send(v.offline?html('<h1>已登记</h1><p>回执 '+code+'</p>'):
      '<!DOCTYPE html><meta charset="utf-8"><title>回执核实</title><h1>企业表单回执已核实</h1>')
  }
  view(client:string):FormView{
    const preview=this.staged?.client===client&&this.staged.preview.expires>Date.now()?this.staged.preview:undefined
    return {...this.profile.view,preview,result:this.result,receipt:this.receipt}
  }
  reset(){
    this.staged=undefined
    this.reading=undefined
    this.grant=undefined
  }
  begin(signal:AbortSignal){this.reset();this.reading=signal;this.receipt='';this.result='正在按可见页面操作。'}
  halt(){this.reset();this.result='操作已停止。请核对当前画面，原预览已经失效。'}
  fail(message:string){
    this.reading=undefined
    if(!this.result.includes('结果待核对'))this.result=message
  }
  async snapshot(browser:DeskBrowser,client:string,signal:AbortSignal,expected?:FormValues,source?:ReportRef){
    const v=this.profile.view
    const {page,values}=await browser.boundForm(v.source,v.destination)
    // Retain provenance on a human takeover, stop or later re-read. Only an
    // explicit fresh preparation may switch the underlying source.
    if(expected)this.boundReport=source
    const report=this.boundReport
    if(report)await this.files.verifyReport(report)
    const actual=formValues.parse(values)
    if(values.reference!==actual.reference||values.memo!==actual.memo||
      expected&&(expected.reference!==actual.reference||expected.memo!==actual.memo))throw Error('字段已变化或包含首尾空格，请重新核对。')
    await browser.formControl(v.source,'field','reference')
    await browser.formControl(v.source,'field','memo')
    await browser.formControl(v.source,'submit',v.destination)
    signal.throwIfAborted()
    this.reading=undefined
    this.result='已读回网页中的两个字段，待本人批准。'
    this.staged={client,page,preview:{...actual,id:randomUUID(),digest:digest(v,actual),expires:Date.now()+90000,report}}
  }
  consume(client:string,id:string){
    const item=this.staged
    if(!item||item.client!==client||item.preview.id!==id||item.preview.expires<=Date.now())
      fail(409,'预览失效，或当前窗口未取得此次确认权。')
    this.staged=undefined
    return item
  }
  async arm(browser:DeskBrowser,item:ReturnType<FormHost['consume']>,signal:AbortSignal,verify:Verify){
    const v=this.profile.view
    const {page,values}=await browser.boundForm(v.source,v.destination)
    if(page!==item.page||digest(v,values)!==item.preview.digest)throw Error('页面或表单参数已变化，请重新读取。')
    const id=await browser.formControl(v.source,'submit',v.destination)
    const verifyBinding=async()=>{
      await verify()
      if(item.preview.report)await this.files.verifyReport(item.preview.report)
    }
    await verifyBinding()
    signal.throwIfAborted()
    this.grant={...item,signal,verify:verifyBinding,done:false}
    return id
  }
  disarm(){
    const called=this.grant?.done
    this.grant=undefined
    if(!called)throw Error('没有匹配的浏览器请求，未执行提交。')
  }
}
