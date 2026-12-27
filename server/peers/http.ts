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
  if(!codexEnabled()){
    app.get(path,async()=>({enabled:false}))
    app.get(path+'/contacts',async()=>({enabled:false,contacts:[]}))
    return
  }
  const client=peerClient(localRoot,endpoint,async(tenant,actor,rev)=>{
    const match=await pool.query('SELECT 1 FROM sessions WHERE id=$1 AND actor=$2 AND rev=$3',[tenant,actor,rev])
    return match.rowCount===1
  },investigator(pool))
  let timer:NodeJS.Timeout|undefined
  let closing=false
  let delay=4000
  async function check(){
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
  app.get(path,async req=>client.invoke(await owner(req)))
  app.get(path+'/contacts',async req=>client.contacts(await owner(req)))
  app.post(path,{bodyLimit:8192},async req=>{
    const s=await owner(req)
    const body=req.body as {op?:unknown;origin?:unknown}|null
    if(body?.op==='invite'||body?.op==='join'&&body.origin!==undefined){
      if(!req.headers['x-workspace-scope']||req.headers.origin!=='http://'+req.headers.host||
        req.headers['sec-fetch-site']!=='same-origin')fail(403,'请在本机小组页面操作。')
      if(body.op==='invite')return client.invite(s,body)
    }
    const cmd=peerAction.parse(req.body)
    const out=await client.invoke(s,cmd)
    if(cmd.op==='investigate'||cmd.op==='delegate')void client.tick().catch(()=>{})
    return out
  })
}
