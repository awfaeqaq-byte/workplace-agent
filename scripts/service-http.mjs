import {request} from 'node:http'

// A startup port reservation can accept and immediately reset a connection.
// Node 26.3's bundled fetch can throw setTypeOfService EINVAL outside its
// promise on that path. Keep control traffic on a fresh IPv4 loopback socket.
const invalid=statusCode=>Object.assign(new Error('本机服务响应不符合预期。'),{code:'ERR_NEXUS_RESPONSE',statusCode})
const maxBody=16*1024
export function temporaryServiceError(error){
  return error?.name==='TimeoutError'||['ECONNREFUSED','ECONNRESET','ECONNABORTED','EPIPE','ETIMEDOUT'].includes(error?.code)
}

async function control(port,path,{timeout=2500,signal}={},secret,entry=false){
  if(!Number.isInteger(port)||port<1024||port>65535)throw new RangeError('无效的本机端口。')
  if(!Number.isInteger(timeout)||timeout<1||timeout>30_000)throw new RangeError('无效的服务超时。')
  const shutdown=path==='/v1/local/shutdown'
  const asset=entry&&path!=='/'
  if(asset&&!/^\/assets\/[\w.-]{1,160}\.(?:js|css)$/.test(path))throw invalid()
  if(shutdown&&(typeof secret!=='string'||!/^[a-f0-9]{64}$/.test(secret)))throw new TypeError('无效的本机控制凭据。')
  signal?.throwIfAborted()
  const deadline=AbortSignal.timeout(timeout)
  const stop=signal?AbortSignal.any([signal,deadline]):deadline
  return new Promise((resolve,reject)=>{
    const fail=error=>reject(stop.aborted?stop.reason:error)
    const req=request({hostname:'127.0.0.1',family:4,port,path,agent:false,signal:stop,
      method:shutdown?'POST':asset?'HEAD':'GET',maxHeaderSize:16*1024,
      headers:shutdown?{'x-nexus-control':secret,'content-type':'application/json','content-length':2}:{}},
    res=>{
      res.on('error',fail)
      const type=res.headers['content-type']?.split(';')[0].trim().toLowerCase()
      // Never follow a redirect. For entry assets verify metadata only.
      const expected=asset?(path.endsWith('.css')?type==='text/css':/^(?:text|application)\/javascript$/.test(type||'')):
        type===(path==='/'?'text/html':'application/json')
      if(res.statusCode!==200||!expected||asset&&!(Number(res.headers['content-length'])>0)){
        reject(invalid(res.statusCode));res.destroy();return
      }
      if(asset||path==='/'&&!entry){resolve();res.destroy();return}
      const chunks=[]
      let size=0
      res.on('data',chunk=>{
        size+=chunk.length
        if(size>maxBody){reject(invalid(res.statusCode));res.destroy();return}
        chunks.push(chunk)
      })
      res.once('end',()=>{
        if(!res.complete){reject(invalid(res.statusCode));return}
        const body=Buffer.concat(chunks).toString('utf8')
        if(entry){resolve(body);return}
        try{resolve(JSON.parse(body))}
        catch{reject(invalid(res.statusCode))}
      })
    })
    req.on('error',fail)
    req.end(shutdown?'{}':undefined)
  })
}

// All launchers use the same health verdict. Older services report only
// worker availability. Never present a missing scheduler report as success.
export function serviceReadiness({workers,runtime}){
  if(workers!==2)return 'WORKERS'
  if(runtime!==undefined&&runtime!=='ready')return 'SCHEDULERS'
  return 'READY'
}
export function schedulerLabel(runtime){
  if(runtime==='ready')return '调度正常'
  if(runtime==='degraded')return '调度异常，请在「任务进度」核对后台服务'
  if(runtime==='starting')return '调度启动中'
  return '未报告调度状态'
}

export async function serviceHealth(port,options){
  const data=await control(port,'/v1/health',options)
  if(data?.application!=='nexus-workbench'||data.database!=='PostgreSQL'||typeof data.instance!=='string'||
    !/^[a-f0-9]{32}$/.test(data.instance)||!Number.isInteger(data.workers)||data.workers<0||data.workers>2||
    data.runtime!==undefined&&!['starting','ready','degraded'].includes(data.runtime))throw invalid(200)
  return data
}
export function serviceHome(port,options){return control(port,'/',options)}
// The Codex launcher serves a Vite production build. Inspect only the
// same-origin entry files named by that build, never arbitrary page links.
export async function serviceEntry(port,options){
  const html=await control(port,'/',options,undefined,true)
  const assets=new Set(Array.from(html.matchAll(/\b(?:src|href)=["'](\/assets\/[\w.-]{1,160}\.(?:js|css))["']/g),m=>m[1]))
  if(assets.size>12||!html.includes('id="root"')||!Array.from(assets).some(path=>path.endsWith('.js'))||
    !Array.from(assets).some(path=>path.endsWith('.css')))throw invalid()
  await Promise.all(Array.from(assets,path=>control(port,path,options,undefined,true)))
}
export async function serviceShutdown(port,secret,options={timeout:4000}){
  const reply=await control(port,'/v1/local/shutdown',options,secret)
  if(reply?.closing!==true)throw invalid(200)
}
