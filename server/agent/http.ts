import {z} from 'zod'
import type {Pool} from 'pg'
import {initWorkFiles,WorkFiles,reportRef} from './files.ts'
import {localBrowserMode} from './sandbox.ts'
import {startWork} from './work.ts'
import {recipe} from './terminal.ts'
import {formValues} from './forms.ts'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import {fail,type Context} from '../store.ts'
import {startReview} from './review.ts'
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
const input=stamp.extend({input:human,frame:z.string().regex(/^[0-9a-f-]{36}\.[1-9][0-9]{0,11}$/).optional()})
const command=stamp.extend({command:z.string().min(1).max(480)})
const task=stamp.extend({goal:z.string().trim().min(2).max(1200)})
const work=z.union([task,stamp.extend({program:z.record(z.string(),z.unknown()),output:z.string().min(1).max(140).optional()})])
const form=z.discriminatedUnion('op',[
  stamp.extend({op:z.literal('prepare'),values:formValues,report:reportRef.optional()}),
  stamp.extend({op:z.enum(['preview','cancel'])}),
  stamp.extend({op:z.literal('approve'),preview:z.uuid(),confirmed:z.literal(true)})
])
const edit=stamp.extend({name:z.string().min(1).max(140),version:z.uuid(),confirmed:z.literal(true),
  op:z.enum(['update','delete']),text:z.string().min(1).max(409600).optional()})
const peek=z.strictObject({id:z.uuid()})
const file=peek.extend({name:z.string().min(1).max(140),version:z.uuid().optional()})
const sessionKey=(s:Context)=>JSON.stringify([s.tenant,s.actor,s.rev,'device' in s?s.device:null])

export function registerWorkspaces(app:FastifyInstance,auth:(req:FastifyRequest)=>Promise<Context>,pool?:Pool){
  if(pool)app.addHook('onReady',async()=>initWorkFiles(pool))
  const desks=new Map<string,Workspace>()
  const expire=async(s:Context,expected?:Workspace,reason='身份已更改，撤销本次控制权')=>{
    const id=sessionKey(s)
    const d=desks.get(id)
    if(expected&&d!==expected)return
    desks.delete(id)
    await d?.close(reason)
  }
  // Timer callbacks can be delayed across OS sleep. Recheck on entry
  // before touching the old desk, honoring any controls, or allocating a
  // slot. A legitimate job has an eight-minute maximum runtime.
  function reap(){
    for(const [key,d] of desks)if(d.retireIfIdle())desks.delete(key)
  }
  const timer=setInterval(reap,60000).unref()
  app.addHook('preClose',async()=>{
    clearInterval(timer)
    await Promise.allSettled([...desks.values()].map(d=>expire(d.session,d,'服务关闭，保留工作文件')))
  })
  function ensure(s:Context,id?:string){
    reap()
    let d=desks.get(sessionKey(s))
    if(id&&(!d||d.id!==id||d.closed||d.broken))fail(409,'电脑工作区已变化，请重新打开后再试。')
    if(!d||d.closed||d.broken){
      for(const item of desks.values())if(item.closed||item.broken&&(item===d||desks.size>=5))void expire(item.session,item)
      if(desks.size>=5)fail(429,'同时打开的工作区过多，请先关闭空闲工作区。')
      d=new Workspace(s,localBrowserMode&&pool&&s.actor!=='guest'&&s.actor!=='status'?new WorkFiles(pool,s):undefined)
      desks.set(sessionKey(s),d)
    }
    d.touch()
    return d
  }
  async function scope(req:FastifyRequest,start=false){
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请刷新当前身份。')
    const client=z.uuid().parse(req.headers['x-workspace-client'])
    if(!start)reap()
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
    const {desk,client}=await scope(req)
    const epoch=desk.version
    const box=desk.focusBox
    const jpg=await guarded(()=>desk.frame(id))
    if(desk.closed||desk.version!==epoch)fail(409)
    const frame=desk.frameCode(client,jpg)
    if(frame)res.header('X-Nexus-Frame',frame)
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
    await guarded(()=>desk.input(client,data,data.input,data.frame))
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
    const {id,name,version}=file.parse(req.query)
    const {desk}=await scope(req)
    const buf=await guarded(()=>desk.getFile(id,name,version))
    if(desk.closed)fail(409)
    return res.header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(name))
      .header('Cross-Origin-Resource-Policy','same-origin').type('application/octet-stream').send(buf)
  })
  app.post('/v1/workspace/edit',async req=>{
    const data=edit.parse(req.body)
    if((data.op==='update')!==(data.text!==undefined)||!data.text?.isWellFormed()&&data.text!==undefined)fail(422,'请检查文件内容。')
    const {desk,client}=await scope(req)
    await guarded(()=>desk.edit(client,data,data.name,data.version,data.text))
    return desk.view(client)
  })
  app.post('/v1/workspace/work',async req=>{
    const data=work.parse(req.body)
    const {desk,client}=await scope(req)
    if(!desk.persistent)fail(403)
    if(desk.id!==data.id||desk.version!==data.epoch||desk.snapshot(client).state!=='idle')
      fail(409,'请等待工作区就绪、交还控制权或停止已有任务。')
    await guarded(async()=>startWork(desk,'goal' in data?data.goal:{program:recipe(data.program),output:data.output},async()=>{
      if((await scope(req)).desk!==desk)fail(409,'工作区已变化。')
    }))
    return desk.snapshot(client)
  })
  app.post('/v1/workspace/form',async req=>{
    const data=form.parse(req.body)
    const {desk,client,s}=await scope(req)
    const current=data.op==='approve'?desk.snapshot(client).form?.preview:undefined
    const report=data.op==='prepare'?data.report:data.op==='approve'&&data.preview===current?.id?current.report:undefined
    if(report){
      if(!desk.persistent||!pool)fail(403)
      try{await new WorkFiles(pool,s).verifyReport(report)}
      catch(error){
        if(data.op==='approve')desk.expiredReport(client,data.preview)
        throw error
      }
    }
    desk.form(client,data,data.op,async()=>{
      if((await scope(req)).desk!==desk)fail(409,'桌面已变化。')
    },data.op==='prepare'?data.values:undefined,data.op==='approve'?data.preview:undefined,report)
    return desk.snapshot(client)
  })
  app.post('/v1/workspace/task',async req=>{
    const data=task.parse(req.body)
    const {desk,client}=await scope(req)
    if(!desk.canBrowse)fail(409,'浏览器暂不可用，可重开工作区后再试。')
    if(desk.id!==data.id||desk.version!==data.epoch||desk.snapshot(client).state!=='idle')
      fail(409,'请等待工作区就绪、交还控制权或停止已有任务。')
    // Both chat and review use this exact workspace and the same control lease.
    // Recheck identity and the instance before dispatch and before recording results.
    startReview(desk,data.goal,async()=>{
      if((await scope(req)).desk!==desk)fail(409,'电脑工作区已变化，请重新打开后再试。')
    })
    return desk.snapshot(client)
  })
  return {ensure,expire}
}
