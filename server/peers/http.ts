import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {localRoot} from '../postgres.ts'
import {codexEnabled} from '../chat/codex.ts'
import {type Context,fail} from '../store.ts'
import {peerAction,peerClient} from './client.ts'
import {investigator} from './investigate.ts'

export function registerPeers(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,paired:(req:FastifyRequest)=>boolean){
  const path='/v1/chat/peers'
  const endpoint=process.env.NEXUS_PEER_ORIGIN
  const client=codexEnabled()?peerClient(localRoot,endpoint,async(tenant,actor,rev)=>{
    const match=await pool.query('SELECT 1 FROM sessions WHERE id=$1 AND actor=$2 AND rev=$3',[tenant,actor,rev])
    return match.rowCount===1
  },investigator(pool)):undefined
  app.get(path+'/tasks',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const s=await owner(req)
    if(!req.headers['x-workspace-scope'])fail(409,'请从当前工作区查看小组任务。')
    return client?client.tasks(s):{items:[]}
  })
  if(!client){
    app.get(path,async()=>({enabled:false}))
    app.get(path+'/contacts',async()=>({enabled:false,contacts:[]}))
    return
  }
  let timer:NodeJS.Timeout|undefined
  let closing=false
  let delay=4000
  const check=async()=>{
    try{await client.tick();delay=4000}
    catch{delay=Math.min(60_000,delay*2)}
    if(!closing)timer=setTimeout(()=>void check(),delay).unref()
  }
  app.addHook('onReady',async()=>{void check()})
  app.addHook('preClose',async()=>{closing=true;clearTimeout(timer);await client.close()})
  async function owner(req:FastifyRequest){
    if(!paired(req))fail(403,'请使用本机已配对的浏览器。')
    const s=await auth(req)
    if(s.device||s.actor!=='lin'&&s.actor!=='director')fail(403,'仅本机个人管家可用。')
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请刷新当前身份。')
    return s
  }
  function binding(req:FastifyRequest,required=false){
    const value=req.headers['x-peer-binding']
    if(value===undefined&&!required)return
    // Only an unpinned read or a first join may omit this check. Pass an
    // impossible label for invalid input so owned() checks the workspace first.
    return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:''
  }
  app.get(path,async req=>client.invoke(await owner(req),undefined,binding(req)))
  app.get(path+'/contacts',async req=>client.contacts(await owner(req)))
  app.post(path,{bodyLimit:8192},async req=>{
    const s=await owner(req)
    const body=req.body as {op?:unknown;origin?:unknown}|null
    if(body?.op==='invite'||body?.op==='join'&&body.origin!==undefined){
      if(!req.headers['x-workspace-scope']||req.headers.origin!=='http://'+req.headers.host||
        req.headers['sec-fetch-site']!=='same-origin')fail(403,'请在本机小组页面操作。')
      if(body.op==='invite')return client.invite(s,body,binding(req,true))
    }
    const cmd=peerAction.parse(req.body)
    const out=await client.invoke(s,cmd,binding(req,cmd.op!=='join'))
    if((cmd.op==='investigate'||cmd.op==='delegate'||cmd.op==='autonomy')&&!('replayed' in out))void client.tick().catch(()=>{})
    return out
  })
}
