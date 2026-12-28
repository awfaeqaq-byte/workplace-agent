import type {RuntimeHealth} from '../runtime/health.ts'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {fail,type Context} from '../store.ts'
import {registerStudioFiles} from './files.ts'
import {parseStudio} from './requests.ts'
import {codexEnabled} from '../chat/codex.ts'
import {catalog,codexEntry,requireService} from './catalog.ts'
import {listRemote} from './mcp.ts'
import {change,enqueue,enterprise,initStudio,owned,readJobMaterial,readStudio,scope} from './store.ts'
import {reviewExcerpt,type ReportPreview} from '../../shared/kernel.ts'
import {manageWatch,startWatches,watchDetail} from './watches.ts'
import {startStudio} from './runtime.ts'

export async function registerStudio(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,paired:(req:FastifyRequest)=>boolean,health?:RuntimeHealth){
  await initStudio(pool)
  registerStudioFiles(app,pool,auth)
  let worker:ReturnType<typeof startStudio>|undefined
  let watches:ReturnType<typeof startWatches>|undefined
  app.addHook('onReady',async()=>{worker=startStudio(pool,health);watches=startWatches(pool,health)})
  app.addHook('preClose',async()=>{await Promise.all([worker?.close(),watches?.close()])})
  const watchSelection=z.strictObject({id:z.uuid()})
  app.get('/v1/studio/watch',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const s=await auth(req)
    if(!req.headers['x-workspace-scope']||req.headers['x-session-revision']!==String(s.rev))
      fail(409,'请先确认设备和登录身份。')
    const result=watchSelection.safeParse(req.query)
    if(!result.success)fail(422,'请选择一项持续复算。')
    return watchDetail(pool,s,result.data.id)
  })
  app.post('/v1/studio/watch',async req=>{
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请先确认设备和登录身份。')
    const result=await manageWatch(pool,s,req.body)
    watches?.kick()
    return result
  })
  const inspections=new Set<string>()
  const selection=z.strictObject({id:z.uuid(),rev:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(n=>n<=2_147_483_647)})
  app.get('/v1/studio/report',async(req,reply):Promise<ReportPreview>=>{
    const s=await auth(req)
    reply.header('Cache-Control','no-store')
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请先确认设备和登录身份。')
    const input=selection.safeParse(req.query)
    if(!input.success)fail(422,'请选择一份有明确版本的调查。')
    const {material,at}=await readJobMaterial(pool,s,input.data,true)
    return {at,version:material.version,excerpt:reviewExcerpt(material.value)}
  })
  app.get('/v1/studio/count',async(req,reply)=>{
    const s=await auth(req)
    reply.header('Cache-Control','no-store')
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请先确认设备和登录身份。')
    return owned(pool,s,async c=>{
      const {rows:[row]}=await c.query<{count:number}>(`SELECT (
        (SELECT count(*) FROM studio_watches WHERE body->>'unread'='true')+
        (SELECT count(*) FROM studio_runs WHERE body->>'status'='unknown'
          OR (body->>'status'='approval' AND (body#>>'{approval,expires}')::timestamptz > now()))
      )::int AS count`)
      return row
    })
  })
  const view=z.strictObject({view:z.literal('list'),run:z.uuid().optional(),tools:z.literal('1').optional()})
  app.get('/v1/studio',async req=>{
    const s=await auth(req)
    const query=Object.keys(req.query as object).length?view.parse(req.query):undefined
    const state=await readStudio(pool,s,query)
    if(codexEnabled()&&(s.device||!paired(req)))state.models=state.models.filter(m=>m.id!==codexEntry.id)
    return state
  })
  app.post('/v1/studio',async req=>{
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'请先确认设备和登录身份。')
    const cmd=parseStudio(req.body)
    if(cmd.op==='create'&&codexEnabled()&&cmd.input.model===codexEntry.id&&(s.device||!paired(req)))
      fail(403,'请先从本机启动器连接 Codex。')
    const connection=cmd.op==='inspect'||cmd.op==='create'&&cmd.input.mode==='mcp'
    const lock=s.tenant+'|'+scope(s)
    if(connection){
      await owned(pool,s,async()=>{})
      if(inspections.has(lock)||inspections.size>=6)fail(429,'有工具目录正在读取，请稍候。')
      inspections.add(lock)
    }
    try{
      if(cmd.op==='inspect'){
        const def=requireService(await catalog(s.actor,enterprise(s)),cmd.service)
        const tools=await listRemote(def,AbortSignal.timeout(25000))
        return owned(pool,s,async()=>({tools}))
      }
      const id=cmd.op==='create'?await enqueue(pool,s,cmd):cmd.id
      if(cmd.op!=='create'){
        await change(pool,s,cmd)
        if(cmd.op==='cancel')worker?.cancel(id)
      }
      worker?.kick()
      return {id}
    }finally{if(connection)inspections.delete(lock)}
  })
}
