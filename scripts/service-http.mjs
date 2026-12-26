import {request} from 'node:http'

// A startup port reservation can accept and immediately reset a connection.
// Node 26.3's bundled fetch can throw setTypeOfService EINVAL outside its
// promise on that path. Keep control traffic on a fresh IPv4 loopback socket.
const invalid=statusCode=>Object.assign(new Error('本机服务响应不符合预期。'),{code:'ERR_NEXUS_RESPONSE',statusCode})
const maxBody=16*1024
export function temporaryServiceError(error){
  return error?.name==='TimeoutError'||['ECONNREFUSED','ECONNRESET','ECONNABORTED','EPIPE','ETIMEDOUT'].includes(error?.code)
}

async function control(port,path,{timeout=2500,signal}={},secret){
  if(!Number.isInteger(port)||port<1024||port>65535)throw new RangeError('无效的本机端口。')
  if(!Number.isInteger(timeout)||timeout<1||timeout>30_000)throw new RangeError('无效的服务超时。')
  const shutdown=path==='/v1/local/shutdown'
  if(shutdown&&(typeof secret!=='string'||!/^[a-f0-9]{64}$/.test(secret)))throw new TypeError('无效的本机控制凭据。')
  signal?.throwIfAborted()
  const deadline=AbortSignal.timeout(timeout)
  const stop=signal?AbortSignal.any([signal,deadline]):deadline
  return new Promise((resolve,reject)=>{
    const fail=error=>reject(stop.aborted?stop.reason:error)
    const req=request({hostname:'127.0.0.1',family:4,port,path,agent:false,signal:stop,
      method:shutdown?'POST':'GET',maxHeaderSize:16*1024,
      headers:shutdown?{'x-nexus-control':secret,'content-type':'application/json','content-length':2}:{}},
    res=>{
      res.on('error',fail)
      const type=res.headers['content-type']?.split(';')[0].trim().toLowerCase()
      // Never follow a redirect, including on the authenticated POST. The
      // HTML check only needs headers and should not download the whole app.
      if(res.statusCode!==200||type!==(path==='/'?'text/html':'application/json')){
        reject(invalid(res.statusCode));res.destroy();return
      }
      if(path==='/'){resolve();res.destroy();return}
      const chunks=[]
      let size=0
      res.on('data',chunk=>{
        size+=chunk.length
        if(size>maxBody){reject(invalid(res.statusCode));res.destroy();return}
        chunks.push(chunk)
      })
      res.once('end',()=>{
        if(!res.complete){reject(invalid(res.statusCode));return}
        try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))}
        catch{reject(invalid(res.statusCode))}
      })
    })
    req.on('error',fail)
    req.end(shutdown?'{}':undefined)
  })
}

export async function serviceHealth(port,options){
  const data=await control(port,'/v1/health',options)
  if(data?.application!=='nexus-workbench'||data.database!=='PostgreSQL'||typeof data.instance!=='string'||
    !/^[a-f0-9]{32}$/.test(data.instance)||!Number.isInteger(data.workers)||data.workers<0||data.workers>2)throw invalid(200)
  return data
}
export function serviceHome(port,options){return control(port,'/',options)}
export async function serviceShutdown(port,secret,options={timeout:4000}){
  const reply=await control(port,'/v1/local/shutdown',options,secret)
  if(reply?.closing!==true)throw invalid(200)
}
