import {z} from 'zod'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import {fail,type Context} from '../store.ts'
import {Workspace,localMessage} from './workspace.ts'
import {sensitive} from '../chat/content.ts'

const stamp=z.strictObject({id:z.uuid(),epoch:z.number().int().positive()})
const x=z.number().min(0).lt(1120)
const y=z.number().min(0).lt(720)
const human=z.discriminatedUnion('type',[
  z.strictObject({type:z.enum(['click','move']),x,y}),
  z.strictObject({type:z.literal('drag'),x,y,toX:x,toY:y}),
  z.strictObject({type:z.literal('wheel'),x,y,deltaY:z.number().finite()}),
  z.strictObject({type:z.literal('key'),key:z.string().min(1).max(32)}),
  z.strictObject({type:z.literal('text'),text:z.string().max(8000).refine(v=>!sensitive(v))}),
  z.strictObject({type:z.literal('navigate'),url:z.string().max(4096)}),
  z.strictObject({type:z.enum(['back','forward','reload'])}),
  z.strictObject({type:z.enum(['tab','closeTab']),index:z.number().int().min(0).max(100)}),
])
const control=stamp.extend({op:z.enum(['take','release','stop','close'])})
const upload=stamp.extend({name:z.string().min(1).max(140),base64:z.base64().max(550000)})
const input=stamp.extend({input:human})
const command=stamp.extend({command:z.string().min(1).max(480)})
const peek=z.strictObject({id:z.uuid()})
const file=peek.extend({name:z.string().min(1).max(140)})
const sessionKey=(s:Context)=>s.tenant+'-'+s.rev+'-'+s.actor

export function registerWorkspaces(app:FastifyInstance,auth:(req:FastifyRequest)=>Promise<Context>){
  const desks=new Map<string,Workspace>()
  const expire=async(s:Context,expected?:Workspace)=>{
    const id=sessionKey(s)
    const d=desks.get(id)
    if(expected&&d!==expected)return
    desks.delete(id)
    await d?.close()
  }
  const timer=setInterval(()=>{
    // Faults release the WSL processes immediately. Preserve the diagnostic
    // until the user can see it and explicitly restart, just like other state.
    for(const d of desks.values())if(d.closed||!d.busy&&d.idle>45*60_000)void expire(d.session,d)
  },60000).unref()
  app.addHook('preClose',async()=>{
    clearInterval(timer)
    await Promise.allSettled([...desks.values()].map(d=>expire(d.session)))
  })
  function ensure(s:Context,id?:string){
    let d=desks.get(sessionKey(s))
    if(id&&(!d||d.id!==id||d.closed||d.broken))fail(409,'电脑工作区已变化，请重新打开后再试。')
    if(!d||d.closed||d.broken){
      for(const item of desks.values())if(item.closed||item.broken&&(item===d||desks.size>=5))void expire(item.session,item)
      if(desks.size>=5)fail(429,'同时打开的工作区过多，请先关闭空闲工作区。')
      d=new Workspace(s)
      desks.set(sessionKey(s),d)
    }
    d.touch()
    return d
  }
  async function scope(req:FastifyRequest,start=false){
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请刷新当前身份。')
    const client=z.uuid().parse(req.headers['x-workspace-client'])
    const desk=start?ensure(s):desks.get(sessionKey(s))
    if(!desk||desk.closed)fail(404)
    return {s,desk,client}
  }
  async function guarded<T>(run:()=>Promise<T>){
    try{return await run()}catch(err){
      if((err as {statusCode?:number})?.statusCode)throw err
      fail(422,localMessage(err))
    }
  }
  app.post('/v1/workspace/start',async req=>{
    z.strictObject({}).parse(req.body)
    const {desk,client}=await scope(req,true)
    return desk.view(client)
  })
  app.get('/v1/workspace/state',async req=>{
    const {desk,client}=await scope(req)
    return desk.view(client)
  })
  app.get('/v1/workspace/frame',async(req,res)=>{
    const {id}=peek.parse(req.query)
    const {desk}=await scope(req)
    const epoch=desk.version
    const box=desk.focusBox
    const jpg=await guarded(()=>desk.frame(id))
    if(desk.closed||desk.version!==epoch)fail(409)
    if(box&&box===desk.focusBox)res.header('X-Nexus-Target',[box.x,box.y,box.width,box.height].map(Math.round).join(','))
    return res.type('image/jpeg').header('Cross-Origin-Resource-Policy','same-origin').send(jpg)
  })
  app.post('/v1/workspace/control',async req=>{
    const data=control.parse(req.body)
    const {desk,client,s}=await scope(req)
    try{await guarded(()=>desk.control(client,data,data.op))}
    finally{
      // A concurrent restart may already own this session key. Never remove
      // its replacement when the old machine's asynchronous close completes.
      if(desk.closed&&desks.get(sessionKey(s))===desk)desks.delete(sessionKey(s))
    }
    // Ownership is authoritative now. A slow renderer must not hold the
    // acknowledgement; the normal state poll refreshes the tab metadata.
    return desk.snapshot(client)
  })
  app.post('/v1/workspace/input',async req=>{
    const data=input.parse(req.body)
    const {desk,client}=await scope(req)
    await guarded(()=>desk.input(client,data,data.input))
    return desk.view(client)
  })
  app.post('/v1/workspace/command',async req=>{
    const data=command.parse(req.body)
    const {desk,client}=await scope(req)
    await guarded(()=>desk.command(client,data,data.command))
    return desk.view(client)
  })
  app.post('/v1/workspace/upload',async req=>{
    const data=upload.parse(req.body)
    const {desk,client}=await scope(req)
    await guarded(()=>desk.upload(client,data,data.name,Buffer.from(data.base64,'base64')))
    return desk.view(client)
  })
  app.get('/v1/workspace/file',async(req,res)=>{
    const {id,name}=file.parse(req.query)
    const {desk}=await scope(req)
    const buf=await guarded(()=>desk.getFile(id,name))
    if(desk.closed)fail(409)
    return res.header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(name))
      .header('Cross-Origin-Resource-Policy','same-origin').type('application/octet-stream').send(buf)
  })
  return {ensure,expire}
}
