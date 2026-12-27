import type {FastifyInstance,FastifyRequest} from 'fastify'
import {randomBytes} from 'node:crypto'
import {lstat,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {localRoot} from '../postgres.ts'
import {fail} from '../store.ts'
import {codexEnabled} from './codex.ts'

// A demo session is intentionally easy to create. It is not a grant to spend
// the host's Codex quota. Exchange a single-use launcher link for a scoped,
// process-lifetime cookie, independently of the demo user and role.
export function registerCodexAccess(app:FastifyInstance,instance?:string){
  if(!codexEnabled())return (_req:FastifyRequest)=>false
  // Every launched service has a fresh instance. A leftover ticket must not
  // outlive that process even if shutdown was interrupted before cleanup.
  if(instance!==undefined&&!/^[a-f0-9]{32}$/.test(instance))throw Error('本机工作区实例标记无效。')
  const prefix=instance?instance+'-':''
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
    for(const path of ['/v1/chat','/v1/studio'])reply.setCookie(key,proof,{path,sameSite:'strict',httpOnly:true})
    // Only fixed in-app destinations. Never accept a redirect URL.
    const target=(req.query as {to?:unknown}).to
    return reply.redirect(target==='meetings'?'/#/meeting-desk':
      target==='peers'&&process.env.NEXUS_PEER_ORIGIN?'/#/handoff?peers=1':'/#/assistant',303)
  })
  return (req:FastifyRequest)=>req.cookies[key]===proof
}
