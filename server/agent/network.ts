import {lookup} from 'node:dns/promises'
import {request as https} from 'node:https'
import {request as http} from 'node:http'
import {createGunzip,createInflate,createBrotliDecompress} from 'node:zlib'
import {isIP} from 'node:net'
import ipaddr from 'ipaddr.js'
import type {BrowserContext,Route} from 'playwright'
import {linkCarriesCredential} from '../upstream/orca/support.ts'
import {fileName} from './sandbox.ts'
import {startPage} from './start-page.ts'
import {sensitive} from '../chat/content.ts'
import {meetingBoundary,privateWebInput} from '../../shared/web-intent.ts'

export const home='https://start.nexus.test/'
const max=8*1024*1024
const windowBytes=72*1024*1024
const special=/(?:^|\.)(?:local|localdomain|localhost|internal|invalid|onion|alt|home|corp|arpa|lan|private|test|intranet|example)$/i
export function publicIp(ip:string){
  return isIP(ip)===4&&ipaddr.parse(ip).range()==='unicast'&&ip!=='168.63.129.16'
}
const addressError='只可访问公开网页，不能打开本机、私网或带凭证的地址。'
export function publicAddress(raw:string){
  if(raw===home)return raw
  let u:URL
  try{u=new URL(raw)}catch{throw Error('请输入完整的网页地址。')}
  if(raw.length<=4096&&privateWebInput(u.href))throw Error(meetingBoundary)
  if(raw.length>4096||!['https:','http:'].includes(u.protocol)||u.port||u.username||u.password||
    u.hostname.endsWith('.')||!u.hostname.includes('.')||special.test(u.hostname)||linkCarriesCredential(raw)||
    isIP(u.hostname)&&!publicIp(u.hostname)||u.hostname.includes(':')||sensitive(decode(raw)))throw Error(addressError)
  // Apply to both the initial URL and each resolved Location header, including
  // same-origin subresource redirects followed by fetchOnce without Playwright.
  if(/(?:^|[/?&=_.-])(?:log-?(?:in|out)|sign-?(?:in|out|up)|delete|unsubscribe|checkout|purchase|oauth|authorize|sendmail|payment|transfer|confirmorder)(?:[/?&=_.-]|$)/i.test(decode(u.pathname+u.search)))
    throw Error('未开放账户和交易操作。')
  return u.href
}
function decode(s:string){try{return decodeURIComponent(s)}catch{return s}}

export function readOnlyAddress(raw:string){
  return new URL(publicAddress(raw))
}

export async function resolvePublicAddresses(hostname:string){
  if(isIP(hostname)){
    if(publicIp(hostname))return [hostname]
    throw Error(addressError)
  }
  const answers=await lookup(hostname,{family:4,all:true,verbatim:true})
  if(!answers.length||answers.some(a=>!publicIp(a.address)))throw Error(addressError)
  return [...new Set(answers.map(a=>a.address))]
}
export async function resolvePublic(hostname:string){
  return (await resolvePublicAddresses(hostname))[0]
}

// The OS resolver cannot be cancelled. Stop this request's wait immediately
// on takeover/timeout without cancelling a lookup shared by other resources.
function awaitAddress(pending:Promise<string[]>,signal:AbortSignal){
  signal.throwIfAborted()
  return new Promise<string[]>((resolve,reject)=>{
    const abort=()=>reject(signal.reason)
    signal.addEventListener('abort',abort,{once:true})
    pending.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort))
  })
}

// Keep a single DNS snapshot for both attempts. If one CDN endpoint cannot
// be reached, allow one other validated IP within the same total budget.
export async function withPublicAddress<T>(resolved:string|string[],signal:AbortSignal,
  request:(ip:string,attempt:AbortSignal)=>Promise<T>){
  signal.throwIfAborted()
  const addresses=typeof resolved==='string'?[resolved]:resolved
  if(!addresses.length||!addresses.every(publicIp))throw Error(addressError)
  if(addresses.length===1)return request(addresses[0],signal)
  const first=AbortSignal.any([signal,AbortSignal.timeout(4200)])
  try{return await request(addresses[0],first)}
  catch(err){
    signal.throwIfAborted()
    const code=(err as NodeJS.ErrnoException)?.code||''
    if(!first.aborted&&!['ETIMEDOUT','ECONNRESET','EHOSTUNREACH','ENETUNREACH','ECONNREFUSED'].includes(code))throw err
    return request(addresses[1],signal)
  }
}

type Result={status:number;headers:Record<string,string>;body:Buffer}
const subset=['content-type','content-language','content-security-policy','referrer-policy','x-content-type-options',
  'access-control-allow-origin','access-control-allow-methods','cross-origin-resource-policy','cross-origin-opener-policy',
  'permissions-policy','x-frame-options','content-disposition','location']
const redirect=(s:number)=>[301,302,303,307,308].includes(s)
export async function fetchOnce(url:URL,ip:string,method:string,accept:string,signal:AbortSignal,consume?:(n:number)=>void){
  signal.throwIfAborted()
  const request=url.protocol==='https:'?https:http
  // Only the public IP validated here can receive this exact GET. Neither a
  // system proxy nor a second resolver can change the destination. TLS uses
  // the original host. No cookies, client authorization or referrer forwarded.
  const response=await new Promise<import('node:http').IncomingMessage>((resolve,reject)=>{
    const req=request(url,{method,signal,agent:false,family:4,
      lookup:(_h,_options,cb)=>cb(null,ip,4),
      headers:{accept,'accept-encoding':'gzip, deflate, br','accept-language':'zh-CN,zh;q=0.9,en;q=0.6',
        'user-agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/161.0.0.0 Safari/537.36'}},resolve)
    req.once('error',reject);req.end()
  })
  try{
    const status=response.statusCode??0
    const headers:Record<string,string>={}
    for(const key of subset){
      const val=response.headers[key]
      if(typeof val==='string')headers[key]=val
    }
    if(redirect(status)){
      if(!headers.location)throw Error('目标站未提供有效跳转地址。')
      headers.location=publicAddress(new URL(headers.location,url).href)
      return {status,headers,body:Buffer.alloc(0)}
    }
    delete headers.location
    if(Number(response.headers['content-length'])>max)throw Error('单个资源超过 8 MB。')
    const encoding=response.headers['content-encoding']
    const inflater=encoding==='gzip'?createGunzip():encoding==='br'?createBrotliDecompress():encoding==='deflate'?createInflate():null
    if(encoding&&encoding!=='identity'&&!inflater)throw Error('不支持此网页编码。')
    if(inflater)response.once('error',()=>inflater.destroy(Error('下载中断。')))
    const stream=inflater?response.pipe(inflater):response
    const parts:Buffer[]=[]
    let n=0
    for await(const part of stream){
      signal.throwIfAborted()
      consume?.(part.length)
      n+=part.length
      if(n>max)throw Error('单个资源超过 8 MB。')
      parts.push(part)
    }
    return {status,headers,body:Buffer.concat(parts,n)}
  }finally{response.destroy()}
}

function downloadName(url:URL,header='',mime=''){
  const name=decode(header.match(/filename\*\s*=\s*utf-8''([^;]+)/i)?.[1]||
    header.match(/filename\s*=\s*"?([^";]+)/i)?.[1]||url.pathname.split('/').pop()||'')
    .split(/[/\\]/).pop()?.replace(/[^.\p{L}\p{N} _()-]/gu,'_').replace(/^[. ]+/,'')||''
  if(fileName(name))return name
  if(/application\/pdf/.test(mime))return 'download.pdf'
  if(/text\/csv/.test(mime))return 'download.csv'
  return ''
}
type Hooks={
  download:(name:string,bytes:Buffer)=>Promise<void>
  status:(s:string)=>void
  taskOrigin?:()=>string|undefined
  operationSignal?:()=>AbortSignal|undefined
}
export async function connectNetwork(context:BrowserContext,hooks:Hooks,signal:AbortSignal){
  const resolutions=new Map<string,Promise<string[]>>()
  let current=0,started=Date.now(),requests=0,bytes=0
  const consume=(size:number)=>{
    // Account across concurrent responses before retaining their next chunk.
    bytes+=size
    if(bytes>windowBytes)throw Error('本分钟页面资源较多，请稍后再试。')
  }
  async function intercept(route:Route){
    const req=route.request()
    const navigation=req.isNavigationRequest()&&req.resourceType()==='document'
    const operation=hooks.operationSignal?.()
    const owner=operation?AbortSignal.any([signal,operation]):signal
    if(owner.aborted)return route.abort('blockedbyclient')
    if(!['GET','HEAD'].includes(req.method())||req.postDataBuffer()||
      !['document','script','stylesheet','image','font','xhr','fetch','other'].includes(req.resourceType())){
      if(navigation)hooks.status('工作区仅支持公开网页读取，未提交表单。')
      return route.abort('blockedbyclient')
    }
    if(req.url()===home){
      return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:req.method()==='HEAD'?'':startPage})
    }
    if(Date.now()-started>60_000){requests=0;bytes=0;started=Date.now();resolutions.clear()}
    if(++requests>480||bytes>=windowBytes||current>=(navigation?25:21)){
      if(navigation)hooks.status('本分钟页面资源较多，请稍后再试。')
      return route.abort('blockedbyclient')
    }
    current++
    try{
      const scope=hooks.taskOrigin?.()
      const check=(url:URL)=>{
        if(hooks.taskOrigin?.()!==scope||scope&&url.origin!==scope)throw Error('访问地址超出本轮任务的授权站点。')
        return url
      }
      const url=check(readOnlyAddress(req.url()))
      const timeout=AbortSignal.any([owner,AbortSignal.timeout(navigation?15500:8200)])
      const host=url.hostname
      let target=resolutions.get(host)
      if(!target){
        target=resolvePublicAddresses(host)
        resolutions.set(host,target)
        target.catch(()=>{if(resolutions.get(host)===target)resolutions.delete(host)})
      }
      const addresses=await awaitAddress(target,timeout)
      const accept=req.headers().accept||'*/*'
      const read=(address:URL)=>withPublicAddress(addresses,timeout,async(ip,attempt)=>{
        if(ip!==addresses[0]&&++requests>480)throw Error('本分钟页面资源较多，请稍后再试。')
        const data=await fetchOnce(check(address),ip,req.method(),accept,attempt,consume)
        attempt.throwIfAborted()
        // Subsequent page resources should prefer the reachable endpoint.
        if(ip!==addresses[0]&&resolutions.get(host)===target)
          resolutions.set(host,Promise.resolve([ip,...addresses.filter(x=>x!==ip)]))
        return data
      })
      let res:Result=await read(url)
      timeout.throwIfAborted()
      // Playwright routes only the first leg of a 30x response. The browser
      // must re-enter interception on a fresh navigation so the
      // destination keeps its own origin, TLS checks, history and address bar.
      if(redirect(res.status)&&navigation){
        const dest=check(readOnlyAddress(res.headers.location)).href.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')
        return await route.fulfill({status:200,contentType:'text/html; charset=utf-8',
          body:'<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url='+dest+'"><title>正在跳转</title>'})
      }
      for(let hop=0;redirect(res.status);hop++){
        if(hop>=4)throw Error('资源重定向次数过多。')
        if(++requests>480)throw Error('本分钟页面资源较多，请稍后再试。')
        const next=check(readOnlyAddress(res.headers.location))
        if(next.origin!==url.origin)throw Error('不在原站点提供脚本。')
        res=await read(next)
        timeout.throwIfAborted()
      }
      check(url)
      const disposition=res.headers['content-disposition']||''
      const mime=res.headers['content-type']||''
      if(navigation&&req.method()==='GET'&&res.status===200&&(/attachment/i.test(disposition)||/^(application\/(?:pdf|zip|octet-stream|vnd\.|msword)|text\/csv)/i.test(mime))){
        const name=downloadName(url,disposition,mime)
        if(!name)throw Error('不支持这种下载格式。')
        await hooks.download(name,res.body)
        owner.throwIfAborted()
        hooks.status('已下载到工作区 '+name)
        // A 204 preserves the current page without creating a host download.
        return await route.fulfill({status:204})
      }
      delete res.headers['content-disposition']
      return await route.fulfill(res)
    }catch(err){
      if(navigation&&!owner.aborted){
        const reason=err instanceof Error&&/^[\u4e00-\u9fff]/.test(err.message)?err.message:'公开网页暂时无法访问，可能超时或受站点限制。'
        hooks.status(reason)
      }
      await route.abort('blockedbyclient').catch(()=>{})
    }finally{current--}
  }
  await context.route('**/*',route=>intercept(route).catch(()=>route.abort().catch(()=>{})))
  await context.routeWebSocket('**/*',s=>{void s.close({code:1008,reason:'Read only'})})
}
