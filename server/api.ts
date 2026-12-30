import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {readTeamIdentity,registerTeam} from './team/index.ts'
import type {TeamIdentity} from '../shared/team.ts'
import {registerBridge} from './bridge/index.ts'
import Fastify, {type FastifyReply,type FastifyRequest} from 'fastify'
import cookie from '@fastify/cookie'
import files from '@fastify/static'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { randomBytes,createHash } from 'node:crypto'
import {RuntimeStreams} from './runtime/streams.ts'
import {initTaskChanges} from './runtime/changes.ts'
import {RuntimeHealth} from './runtime/health.ts'
import {listenForChanges} from './runtime/events.ts'
import type { Pool } from 'pg'
import { z } from 'zod'
import {isCalendarZone} from '../shared/live-calendar.ts'
import { people, type Actor } from '../shared/flows.ts'
import { execute, fresh, getDraft, insertTask, load, project } from './sales.ts'
import { changeFlow,flowView,oaRoute } from './flows.ts'
import { answerProgress } from './progress.ts'
import {registerCompanion} from './companion/index.ts'
import {registerNotices} from './notices/index.ts'
import {registerRuntimeOverview} from './runtime/overview.ts'
import {today} from './today.ts'
import {reviewBriefing,reviewFeed} from './review-feed.ts'
import {registerStudio} from './kernel/http.ts'
import {registerMeetings} from './meetings/http.ts'
import { registerLive } from './live/http.ts'
import type {AgencyLiveOptions} from './agency/live/http.ts'
import {registerCodexAccess} from './chat/pairing.ts'
import {registerDesktop} from './desktop/http.ts'
import {registerPeers} from './peers/http.ts'
import {codexEnabled} from './chat/codex.ts'
import { registerAssistant } from './chat/http.ts'
import { checkSession, fail, notify, scoped, setScope, tx, type Context } from './store.ts'

const idOf=(secret:string)=>createHash('sha256').update(secret).digest('hex')
const readOnly='GET'
const type=z.strictObject({actor:z.enum(Object.keys(people) as [Actor,...Actor[]])})
const checkWellFormed=(value:unknown):boolean=>{
  if(typeof value==='string')return value.isWellFormed() && !value.includes('\u0000')
  if(value && typeof value==='object')return Object.entries(value).every(([k,v])=>checkWellFormed(k)&&checkWellFormed(v))
  return true
}

const localSessionLabel=(tenant:string)=>createHash('sha256').update('ui-session:'+tenant).digest('hex').slice(0,24)

export async function createApi(pool:Pool,port:number,workers:()=>number=()=>0,instance?:string,owner?:string,agency?:AgencyLiveOptions) {
  // Reject a bad UI path before opening the persistent LISTEN connection.
  const uiDir=process.env.NEXUS_UI_DIR
  if(uiDir&&uiDir!=='dist'&&!/^\.local\/[a-z0-9-]+-dist$/.test(uiDir))throw Error('前端目录应为 dist 或 .local/<名称>-dist。')
  const app=Fastify({logger:false,bodyLimit:800*1024,requestTimeout:15_000,connectionTimeout:0,forceCloseConnections:true})
  await app.register(cookie)
  const host='127.0.0.1:'+port
  const origin=process.env.NEXUS_PUBLIC_ORIGIN
  const proxy=origin?new URL(origin):null
  if(proxy&&(proxy.protocol!=='https:'||origin!==proxy.origin||proxy.username||proxy.password))throw Error('请提供 HTTPS 来源，不带路径、末尾斜线或凭据。')
  const publicRequest=(req:FastifyRequest)=>!!proxy&&req.headers.host===proxy.host
  const oldCookie='nexus_demo_'+port
  const cookieId=owner?'nexus_demo_w'+owner.slice(0,24):oldCookie
  // This is the hash of the running local launch, not the current checkout
  // on disk. Only a matching, identified Codex launcher injects it in the UI.
  const revision=process.env.NEXUS_BUILD_ID
  const uiBuild=instance&&owner&&codexEnabled()&&revision&&/^[a-f0-9]{64}$/.test(revision)?revision:undefined
  const streams=new RuntimeStreams()
  const health=new RuntimeHealth()
  let unlisten:(()=>Promise<void>)|undefined
  let heartbeat:NodeJS.Timeout|undefined
  app.addHook('onReady',async()=>{
    unlisten=await listenForChanges(pool,health,streams.announce,streams.resync)
    heartbeat=setInterval(streams.heartbeat,15_000).unref()
  })
  app.addHook('preClose',async()=>{
    clearInterval(heartbeat)
    streams.close()
    await unlisten?.()
  })

  app.addHook('onRequest',async(req,reply)=>{
    const cost=['/Nexus-Cost.html','/cost'].includes(req.url.split('?')[0])
    reply.headers({
      'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'"+(cost?" 'unsafe-inline'":"")+
        (proxy||cost?'':"; connect-src 'self' ws://127.0.0.1:17880 http://127.0.0.1:17880")+"; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
      'Cache-Control':req.url.startsWith('/assets/')?'public,max-age=31536000,immutable':'no-store, private'
    })
    const target=req.headers.host??''
    if(!publicRequest(req)&&port>0 && target!==host && target!=='localhost:'+port) fail(403,'演示只接受本机请求')
    if(req.headers.origin && req.headers.origin!==(publicRequest(req)?origin:'http://'+target))fail(403,'跨站请求已停止')
    if(publicRequest(req)){
      if(req.url.startsWith('/v1/local/')||req.url.startsWith('/v1/demo/'))fail(404)
      if(!['GET','HEAD'].includes(req.method)&&req.headers.origin!==origin)fail(403,'此操作需要同源登录。')
    }
    if(req.headers['sec-fetch-site']==='cross-site' && req.url.startsWith('/v1/'))fail(403,'跨站请求已停止')
    if(req.method!==readOnly && req.method!=='HEAD' && !/^application\/json\b/i.test(req.headers['content-type']??''))fail(415,'请使用 JSON 请求')
  })
  app.addHook('preHandler',async(req)=>{
    if(!checkWellFormed(req.body))fail(400,'请求含不支持的字符')
  })
  app.setErrorHandler((err,req,reply)=>{
    const e=err as Error & {statusCode?:number;workspaceChanged?:boolean}
    if(e.workspaceChanged)reply.header('x-nexus-session-stale','1')
    const code=e instanceof z.ZodError?400:(e.statusCode??500)
    const msg=code===404?{}:code===400?{message:'请核对字段格式与可操作范围。'}:
      code>=500?{message:'本地服务暂时不可用，请稍后再试。'}:{message:e.message}
    if(code>=500)console.error('[API]',req.method, req.routeOptions.url, e.message)
    return reply.code(code).send(msg)
  })
  app.setNotFoundHandler((_req,res)=>res.code(404).send({}))
  async function identity(req:FastifyRequest):Promise<(Context&{team?:TeamIdentity})|undefined|null>{
    const team=await readTeamIdentity(pool,req,cookieId)
    if(team!==undefined)return team
    if(publicRequest(req))return null
    const key=req.cookies[cookieId]??req.cookies[oldCookie]
    if(!key||!/^[a-f0-9]{64}$/.test(key))return
    const {rows}=await pool.query<Context>('SELECT id as tenant,actor,rev FROM sessions WHERE id=$1',[idOf(key)])
    return rows[0]
  }
  async function auth(req:FastifyRequest){
    const s=await identity(req)
    if(!s)fail(401,'请重新打开本机演示')
    const scope=req.headers['x-workspace-scope']
    // An already open tab can outlive its cookie. Two local workspaces may
    // both be director/rev 1, just as two devices can hold the same role.
    // Non-UI clients keep their existing cookie + revision contract.
    if(scope!==undefined&&scope!==workspaceStamp({...s,localScope:s.device?undefined:localSessionLabel(s.tenant)}))
      throw Object.assign(new Error('工作区已切换，已停止旧页面的请求。'),{statusCode:409,workspaceChanged:true})
    if(s.device&&/^\/v1\/(?:demo|flows|sales|events|cases|drafts|progress|chat\/save)(?:\/|$)/.test(req.routeOptions.url??''))fail(404)
    const stamp=req.headers['x-session-revision']
    if(stamp!==undefined&&stamp!==String(s.rev))fail(409,'身份已更新，请刷新后再操作')
    return s
  }
  const paired=registerCodexAccess(app,instance)
  const desktop=registerDesktop(app,pool,auth,paired,instance)
  registerPeers(app,pool,auth,paired)
  const workspaces=registerAssistant(app,pool,auth,paired,!!desktop,desktop?.recent)
  await registerTeam(app,pool,auth,{key:cookieId,secure:!!proxy,expire:s=>{
    meetings.expire(s)
    return workspaces.expire(s)
  }})
  await registerLive(app,pool,auth,health,agency,paired)
  const meetings=await registerMeetings(app,pool,auth,paired,undefined,streams.meetingChanged)
  const receiptProgress=await registerBridge(app,pool,auth,health)
  await registerCompanion(app,pool,auth,health,req=>codexEnabled()&&paired(req))
  await registerStudio(app,pool,auth,paired,health)
  registerNotices(app,pool,auth,paired,meetings.pending,ok=>health.record('notices',ok),receiptProgress)
  await initTaskChanges(pool)
  registerRuntimeOverview(app,pool,auth,health,receiptProgress)
  app.get('/v1/today',async req=>{
    const user=await auth(req)
    if(req.headers['x-session-revision']!==String(user.rev))fail(409,'请刷新后查看当前岗位。')
    const pending=await meetings.count(user)
    const state=await today(pool,user,undefined,receiptProgress)
    if(pending)state.focus.unshift({id:'meeting',title:pending+' 份会议邀请待答复',href:'#/meeting-desk',
      reason:'先审阅邀请范围，同意后才能查看选段',level:'reply',area:'meeting',at:state.at})
    return state
  })
  app.get('/v1/today/reviews',async req=>{
    const user=await auth(req)
    if(req.headers['x-session-revision']!==String(user.rev))fail(409,'请刷新后查看当前岗位。')
    return reviewFeed(pool,user)
  })
  app.get('/v1/today/briefing',async(req,reply)=>{
    const user=await auth(req)
    if(req.headers['x-session-revision']!==String(user.rev))fail(409,'请刷新后查看当前岗位。')
    reply.header('Cache-Control','private, no-store')
    if(!Object.keys(req.query as object).length)return reviewBriefing(pool,user)
    const query=z.strictObject({
      period:z.enum(['yesterday','today','night']),zone:z.string().max(80).refine(isCalendarZone)
    }).safeParse(req.query)
    if(!query.success)fail(422,'请核对简报时段和本机时区。')
    return reviewBriefing(pool,user,Date.now(),query.data.period,query.data.zone)
  })
  app.get('/v1/health',async()=>{
    await pool.query('SELECT 1')
    return {application:'nexus-workbench',version:'0.15.0-rc.2',profile:process.env.NEXUS_PUBLIC_ORIGIN?'team':'local',workers:workers(),runtime:health.snapshot().state,database:'PostgreSQL',mode:'local-demo',instance,
      codexPairing:instance&&codexEnabled()?'instance':undefined}
  })
  app.get('/favicon.ico',async(_req,reply)=>reply.redirect('/nexus.svg'))
  app.get('/v1/session',async(req,reply)=>{
    let s=await identity(req)
    if(s===null)return {actor:'guest',rev:0,workers:0,team:null}
    if(s?.team)return {actor:s.actor,rev:s.rev,workers:workers(),runtime:health.snapshot().state,team:s.team}
    if(s && !req.cookies[cookieId] && req.cookies[oldCookie]){
      // Migrate a previously authenticated same-port demo without losing its progress.
      reply.setCookie(cookieId,req.cookies[oldCookie]!,{httpOnly:true,sameSite:'strict',path:'/v1',maxAge:30*86400})
    }
    if(!s){
      const token=randomBytes(32).toString('hex')
      const tenant=idOf(token)
      await tx(pool,async c=>{
        await c.query('INSERT INTO sessions(id) VALUES($1)',[tenant])
        await setScope(c,tenant,'sales')
        await insertTask(c,fresh(tenant))
      })
      reply.setCookie(cookieId,token,{httpOnly:true,sameSite:'strict',path:'/v1',maxAge:30*86400})
      s={tenant,actor:'director',rev:1}
    }
    // A fresh local cookie can have the same role and revision as the previous
    // one. Distinguish their in-memory forms without exposing a tenant or token.
    const localScope=localSessionLabel(s.tenant)
    return {actor:s.actor,rev:s.rev,workers:workers(),runtime:health.snapshot().state,localScope,uiBuild,localDesktop:desktop?true:undefined,desktopAgent:desktop?true:undefined,peerContacts:codexEnabled()||undefined}
  })
  // This is the one explicit simulator control, not an enterprise sign-in endpoint.
  app.post('/v1/demo/actor',async(req)=>{
    const {actor}=type.parse(req.body)
    const s=await auth(req)
    if(s.device)fail(404)
    const result=await tx(pool,async c=>{
      const r=await c.query('UPDATE sessions SET actor=$1,rev=rev+1 WHERE id=$2 AND rev=$3 RETURNING actor,rev',[actor,s.tenant,s.rev])
      if(!r.rowCount)fail(409,'身份已更新')
      await notify(c,s.tenant,'identity')
      return r.rows[0]
    })
    await Promise.all([workspaces.expire(s),desktop?.expire(s)])
    return result
  })
  async function subscribe(req:FastifyRequest,reply:FastifyReply){
    const s=await auth(req)
    // Register while holding the identity lock so a revocation between the
    // cookie lookup and subscription cannot leave a stale listener behind.
    await tx(pool,async c=>{
      await checkSession(c,s)
      reply.hijack()
      const r=reply.raw
      r.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'})
      streams.attach(r,s,!!desktop&&req.routeOptions.url==='/v1/chat/stream'&&paired(req),
        s.team?Date.parse(s.team.expiresAt):Infinity)
    })
  }
  // Keep the existing pairing cookie scoped to /v1/chat.
  app.get('/v1/stream',{exposeHeadRoute:false},subscribe)
  app.get('/v1/chat/stream',{exposeHeadRoute:false},subscribe)
  app.get('/v1/sales',async req=>{
    const s=await auth(req)
    return scoped(pool,s,'sales',async c=>project(c,s))
  })
  app.post('/v1/progress',async req=>answerProgress(pool,await auth(req),req.body))
  app.post('/v1/sales/commands',async req=>{
    const s=await auth(req)
    await scoped(pool,s,'sales',c=>execute(c,s,req.body))
    return {ok:true}
  })
  app.get<{Params:{id:string,generation:string}}>('/v1/drafts/:generation/:id',async req=>{
    const s=await auth(req)
    if(s.actor!=='director' && s.actor!=='lin')fail(404)
    return scoped(pool,s,'sales',async c=>{
      const t=await load(c,'share')
      if(t.generation!==req.params.generation)fail(404)
      return getDraft(c,t,req.params.id)
    })
  })
  app.get<{Params:{name:string}}>('/v1/flows/:name',async req=>flowView(pool,await auth(req),req.params.name))
  for(const action of ['command','reset']){
    app.post<{Params:{name:string}}>('/v1/flows/:name/'+action,async req=>changeFlow(pool,await auth(req),req.params.name,req.body,action==='reset'))
  }
  app.post('/v1/events',async(req,reply)=>{
    const data=await oaRoute(pool,await auth(req),'event',req.body)
    return reply.code(202).send(data)
  })
  app.get('/v1/cases/OA-17',async req=>oaRoute(pool,await auth(req),'get'))
  app.post('/v1/cases/OA-17/steps',async req=>oaRoute(pool,await auth(req),'step',req.body))
  const dist=join(process.cwd(),uiDir||'dist')
  app.get('/cost',async(_req,reply)=>{
    const original=await readFile(join(dist,'Nexus-Cost.html'),'utf8')
    return reply.type('text/html; charset=utf-8').send(original.replace('</body>','<script src="/cost-active.js"></script></body>'))
  })
  if(existsSync(dist))await app.register(files,{root:dist,cacheControl:false,etag:false,dotfiles:'deny'})
  return app
}
