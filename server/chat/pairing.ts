import type {FastifyInstance,FastifyRequest} from 'fastify'
import {execFile} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {lstat,unlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {z} from 'zod'
import {localRoot} from '../postgres.ts'
import {fail} from '../store.ts'
import {codexEnabled} from './codex.ts'

async function openMac(url:string){
  await promisify(execFile)('/usr/bin/open',[url],{timeout:5000,maxBuffer:4096,
    env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME,USER:process.env.USER,TMPDIR:process.env.TMPDIR}})
}
const destination=z.strictObject({to:z.enum(['assistant','peers','home'])})
const localPath='/v1/chat/pair-local'

// A page can ask macOS to open a new tab in the default browser. Only that
// browser gets the single-use link. The requester gets no link or cookie.
function registerLocalPairing(app:FastifyInstance,prefix:string,open:(url:string)=>Promise<void>){
  let next=0
  app.post(localPath,{bodyLimit:128},async req=>{
    const listen=app.server.address()
    const h=req.headers
    if(!codexEnabled()||!listen||typeof listen==='string'||listen.address!=='127.0.0.1'||
      req.socket.remoteAddress!=='127.0.0.1'||h.host!=='127.0.0.1:'+listen.port&&h.host!=='localhost:'+listen.port||
      h.origin!=='http://'+h.host||h['sec-fetch-site']!=='same-origin'||
      Object.keys(h).some(k=>/^(?:forwarded$|via$|x-forwarded-|x-real-ip$)/.test(k)))fail(403,'请在本机工作区重新配对。')
    if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type']??''))fail(415)
    const target=destination.safeParse(req.body)
    if(req.url!==localPath||!target.success)fail(400)
    if(Date.now()<next)fail(429,'请先查看默认浏览器，稍后再试。')
    next=Date.now()+10_000
    const id=randomBytes(24).toString('hex')
    const file=join(localRoot,'.codex-pair-'+prefix+id)
    const clear=()=>unlink(file).catch(()=>{})
    await writeFile(file,'',{mode:0o600,flag:'wx'}).catch(()=>fail(503,'未能创建本机配对请求。'))
    try{
      await open('http://127.0.0.1:'+listen.port+'/codex-pair/'+id+'?to='+target.data.to)
    }catch{
      // Never log a child process error, which can include the entire URL.
      await clear()
      fail(503,'未能打开本机默认浏览器。')
    }
    setTimeout(clear,90_000).unref()
    return {opened:true}
  })
}

// A demo session is intentionally easy to create. It is not a grant to spend
// the host's Codex quota. Exchange a single-use launcher link for a scoped,
// process-lifetime cookie, independently of the demo user and role.
export function registerCodexAccess(app:FastifyInstance,instance?:string,open=process.platform==='darwin'?openMac:undefined){
  if(!codexEnabled())return (_req:FastifyRequest)=>false
  // Every launched service has a fresh instance. A leftover ticket must not
  // outlive that process even if shutdown was interrupted before cleanup.
  if(instance!==undefined&&!/^[a-f0-9]{32}$/.test(instance))throw Error('本机工作区实例标记无效。')
  const prefix=instance?instance+'-':''
  if(instance&&open)registerLocalPairing(app,prefix,open)
  const key='nexus_chat_'+randomBytes(8).toString('hex')
  const proof=randomBytes(32).toString('hex')
  // Concurrent unlink calls can both report success on macOS. Claim the
  // ticket before the first await in this single-process HTTP server.
  const pending=new Set<string>()
  app.get<{Params:{id:string}}>('/codex-pair/:id',{exposeHeadRoute:false},async(req,reply)=>{
    if(!/^[a-f0-9]{48}$/.test(req.params.id))fail(404)
    const ticket=join(localRoot,'.codex-pair-'+prefix+req.params.id)
    if(pending.has(ticket))fail(404)
    pending.add(ticket)
    try{
      const info=await lstat(ticket).catch(()=>null)
      if(!info?.isFile()||info.mode&0o077||info.size!==0||Date.now()-info.mtimeMs>90_000)fail(404)
      await unlink(ticket).catch(()=>fail(404))
    }finally{pending.delete(ticket)}
    for(const path of ['/v1/chat','/v1/studio','/v1/agency','/v1/companion'])reply.setCookie(key,proof,{path,sameSite:'strict',httpOnly:true})
    // Only fixed in-app destinations. Never accept a redirect URL.
    const target=(req.query as {to?:unknown}).to
    return reply.redirect(target==='meetings'?'/#/meeting-desk':
      target==='peers'?'/#/handoff?peers=1':target==='home'?'/#/home':'/#/assistant',303)
  })
  return (req:FastifyRequest)=>req.cookies[key]===proof
}
