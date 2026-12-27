import {request} from 'node:https'
import type {IncomingMessage} from 'node:http'
import {publicAddress,resolvePublic} from '../agent/network.ts'
import {fail} from '../store.ts'

// Validate the original text before URL parsing can normalize paths, credentials
// or IP literals. Save the canonical origin only, never a caller-supplied path.
export function publicPeerOrigin(raw:string):string{
  const host=typeof raw==='string'&&raw.length<=266&&/^https:\/\/([a-z0-9.-]+)(?::443)?\/?$/i.exec(raw)?.[1]
  const invalid='请输入小组中继的 HTTPS 公网域名，不含路径、登录信息或其他端口。'
  if(!host||host.length>253||!/[.][a-z][a-z0-9-]*$/i.test(host)||
    !host.split('.').every(label=>/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))fail(400,invalid)
  const origin='https://'+host.toLowerCase()
  try{publicAddress(origin)}catch{fail(400,invalid)}
  return origin
}

// DNS lookup cannot be cancelled. Stop waiting immediately if the owner leaves
// or the shared request deadline expires, without starting a late connection.
async function destination(host:string,signal:AbortSignal){
  signal.throwIfAborted()
  const {promise,resolve,reject}=Promise.withResolvers<string>()
  const abort=()=>reject(signal.reason)
  signal.addEventListener('abort',abort,{once:true})
  resolvePublic(host).then(resolve,reject)
  try{return await promise}finally{signal.removeEventListener('abort',abort)}
}

export async function publicPeerFetch(url:string,init:RequestInit):Promise<Response>{
  const route=/^(https:\/\/[^/]+)\/v1\/peers\/(join|sync|ask|reply|cancel)$/.exec(url)
  if(!route||publicPeerOrigin(route[1])!==route[1]||init.method!=='POST'||
    typeof init.body!=='string'||Buffer.byteLength(init.body)>8192)fail(400,'请核对小组请求。')
  const auth=new Headers(init.headers).get('authorization')
  if(route[2]==='join'?auth!==null:!auth||!/^Bearer [a-f0-9]{64}$/.test(auth))fail(400,'请核对小组身份。')
  const target=new URL(url)
  const signal=AbortSignal.any([AbortSignal.timeout(5500),...init.signal?[init.signal]:[]])
  const ip=await destination(target.hostname,signal)
  signal.throwIfAborted()
  // The original hostname remains the TLS identity and Host header. Only the
  // validated IPv4 address may receive this POST, with no retry or redirect.
  const response=await new Promise<IncomingMessage>((resolve,reject)=>{
    const req=request(target,{method:'POST',signal,agent:false,family:4,rejectUnauthorized:true,
      lookup:(_host,_opts,callback)=>callback(null,ip,4),
      headers:{'content-type':'application/json',...(auth?{authorization:auth}:{})}},resolve)
    req.once('error',reject)
    req.end(init.body)
  })
  try{
    const status=response.statusCode??0
    if(status>=400)return new Response(null,{status})
    if(status!==200||Number(response.headers['content-length'])>1_500_000)throw Error('中继响应无效。')
    const chunks:Buffer[]=[]
    let bytes=0
    for await(const chunk of response){
      signal.throwIfAborted()
      bytes+=chunk.length
      if(bytes>1_500_000)throw Error('中继响应过长。')
      chunks.push(chunk)
    }
    return new Response(Buffer.concat(chunks,bytes))
  }finally{response.destroy()}
}
