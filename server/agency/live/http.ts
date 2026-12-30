import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {createAgencyModel} from '../index.ts'
import {fail,scoped,type Context} from '../../store.ts'
import {board,command} from './commands.ts'
import {evidence,initAgencyLive} from './storage.ts'
import {advanceAgency} from './worker.ts'
import {current,type AgencyLiveOptions,type ModelSource,type SourceRow} from './types.ts'
export type {AgencyLiveOptions} from './types.ts'

export function liveModelSource(options?:AgencyLiveOptions):ModelSource{
  // Read the selected provider at each boundary. Never fall back to an
  // unrelated local model, nor reuse approval after a profile change.
  return snapshot=>{
    if(options){
      const {model:driver}=options
      const runtime=snapshot===undefined?options.runtime??driver.runtime:snapshot
      return Object.assign((...args:Parameters<typeof driver>)=>driver(...args),{
        title:driver.title??'受控注入模型',profile:driver.profile??'injected',...(runtime&&{runtime})})
    }
    try{
      if(snapshot===null)return createAgencyModel()
      return createAgencyModel(undefined,snapshot?{runtime:snapshot}:{planned:true})
    }catch{return undefined}
  }
}

export async function registerAgencyLive(app:FastifyInstance,pool:Pool,
  auth:(req:FastifyRequest)=>Promise<Context>,options?:AgencyLiveOptions){
  await initAgencyLive(pool)
  const model=liveModelSource(options)
  async function identity(req:FastifyRequest){
    const user=await auth(req)
    if(user.actor==='guest'||user.actor==='status')fail(403,'当前身份不能委托个人助理。')
    if(req.headers['x-session-revision']!==String(user.rev))fail(409,'请重新确认当前工作区。')
    return user
  }
  app.get('/v1/agency',async req=>board(pool,await identity(req),model))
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
    await command(pool,user,req.body,model)
    return board(pool,user,model)
  })
  return (db:Pool,stop:AbortSignal)=>advanceAgency(db,stop,model,options)
}
