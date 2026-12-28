import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {codexEnabled} from '../../chat/codex.ts'
import {codexAgencyModel} from './codex.ts'
import {createAgencyModel} from '../index.ts'
import {fail,scoped,type Context} from '../../store.ts'
import {board,command} from './commands.ts'
import {evidence,initAgencyLive} from './storage.ts'
import {advanceAgency} from './worker.ts'
import {current,limits,type AgencyLiveOptions,type ModelSource,type SourceRow} from './types.ts'
export type {AgencyLiveOptions} from './types.ts'

export async function registerAgencyLive(app:FastifyInstance,pool:Pool,
  auth:(req:FastifyRequest)=>Promise<Context>,options?:AgencyLiveOptions,paired?:(req:FastifyRequest)=>boolean){
  await initAgencyLive(pool)
  // Select the provider once per service. Missing pairing, login or quota
  // must never send the same material to a second provider.
  const codex=!options&&process.env.NEXUS_CODEX_CHAT==='1'
  const model:ModelSource=beforeSend=>{
    if(options){
      const {model:driver}=options
      return Object.assign(driver,{title:driver.title??'受控注入模型',profile:driver.profile??'injected'})
    }
    if(codex)return codexAgencyModel(beforeSend)
    try{return createAgencyModel()}catch{return undefined}
  }
  async function identity(req:FastifyRequest){
    const user=await auth(req)
    if(user.actor==='guest'||user.actor==='status')fail(403,'当前身份不能委托个人助理。')
    if(req.headers['x-session-revision']!==String(user.rev))fail(409,'请重新确认当前工作区。')
    return user
  }
  function access(req:FastifyRequest,user:Context){
    if(!codex)return
    if(user.device||!codexEnabled())return '本机 Codex 委托仅限本机个人工作区。'
    if(!paired?.(req))return '此浏览器尚未配对。请从管家主页重新配对，再回到这项职责。'
  }
  async function view(user:Context,issue?:string){
    // Do not misreport an existing approval as stale when another browser
    // views it without the launcher's cookie. Only the enrollment is hidden.
    const result=await board(pool,user,model)
    if(issue){
      delete result.model
      result.modelIssue=issue
    }else if(codex)result.codexCallLimit=limits.calls
    return result
  }
  app.get('/v1/agency',async req=>{
    const user=await identity(req)
    return view(user,access(req,user))
  })
  app.get('/v1/agency/sources',async req=>{
    const owner=await identity(req)
    return scoped(pool,owner,current(owner),async(c,deadline)=>{
      const {rows}=await c.query<SourceRow>(`SELECT body,work_binding FROM live_jobs j
        WHERE body->>'status'='active' AND NOT EXISTS (
          SELECT 1 FROM agency_live a WHERE a.job=j.id AND a.owner_rev=$1)
        ORDER BY body->>'createdAt' DESC,id`,[owner.rev])
      const sources=[]
      for(const row of rows){
        if(!await evidence(c,owner,row,deadline,false))continue
        sources.push({job:row.body.id,revision:row.body.rev,title:row.body.goal})
      }
      return {sources}
    })
  })
  app.post('/v1/agency',{bodyLimit:12_288},async req=>{
    const user=await identity(req)
    const issue=access(req,user)
    // Even dismissing a question or clearing a rule can wake a model.
    // Cancellation and privacy controls never require a fresh spending grant.
    const op=(req.body as {op?:unknown}|null)?.op
    if(issue&&op!=='cancel'&&op!=='stopMeasure'&&op!=='activity')fail(403,issue)
    await command(pool,user,req.body,model)
    return view(user,issue)
  })
  return (db:Pool,stop:AbortSignal)=>advanceAgency(db,stop,model,options)
}
