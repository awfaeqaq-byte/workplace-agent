import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {fail,scoped,type Context,type Client} from '../store.ts'
import type {ActionView,BridgeState} from '../../shared/bridge.ts'
import {redact} from '../../shared/bridge.ts'
import {sensitive} from '../chat/content.ts'
import {WorkFiles,reportRef,reportSource} from '../agent/files.ts'
import {localBrowserMode} from '../agent/sandbox.ts'
import {kind,readConfig,type Connector} from './connector.ts'
import {acceptEvent,identifier,issue,revoke} from './events.ts'
import {initBridge} from './store.ts'
import {authorized,preview,projection,recover,scope,transition} from './outbox.ts'
const id=z.uuid(),rev=z.number().int().positive()
const message=z.string().trim().min(4).max(300).refine(t=>!sensitive(t)&&redact(t)===t&&!/[<>]/.test(t))
const command=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('issue'),job:id,rev,target:identifier,confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('revoke'),id}),
  z.strictObject({op:z.literal('preview'),job:id.optional(),caseId:id.optional(),rev:rev.optional(),report:reportRef.optional(),target:identifier,kind,message}),
  z.strictObject({op:z.literal('approve'),id,rev,confirmed:z.literal(true)}),
  z.strictObject({op:z.enum(['check','cancel']),id,rev})
])

async function state(c:Client,s:Context,service?:Connector):Promise<BridgeState>{
  const allowed=service&&authorized(service,s)?service:undefined
  const {rows:jobs}=await c.query<BridgeState['jobs'][number]>(`SELECT id,(body->>'rev')::int AS rev,body->>'goal' AS goal,
    body->>'status'='paused' AS paused,
    (body->>'status'='active' AND jsonb_array_length(body->'runs')>0) AS active,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v->>'key','title',v->>'title'))
      FROM jsonb_array_elements(body#>'{book,cases}') v WHERE v->>'state'='tracking'),'[]'::jsonb) AS cases
    FROM live_jobs WHERE body->>'status'<>'revoked' ORDER BY body->>'createdAt' DESC`)
  const {rows:keys}=await c.query('SELECT id,job,target,expires FROM bridge_keys WHERE NOT revoked AND expires>clock_timestamp()')
  const {rows:inbox}=await c.query('SELECT job,target,event,version,state,at,processed FROM bridge_events ORDER BY at DESC LIMIT 60')
  // Historical rows cannot inherit the current service's name just because
  // the two services support the same action. Never expose endpoint hashes.
  type Row=ActionView&{currentService:boolean;source_rev:number;fresh:boolean}
  const {rows}=await c.query<Row>(`SELECT ${projection},source_rev,expires>clock_timestamp() AS fresh,
    (endpoint=$1 AND kind=ANY($2::text[])) AS "currentService"
    FROM bridge_out ORDER BY updated DESC LIMIT 60`,[allowed?.endpoint??'',allowed?.kinds??[]])
  const byId=new Map(jobs.map(j=>[j.id,j]))
  const outbox=rows.map(({source_rev,fresh,...entry})=>{
    const job=entry.job?byId.get(entry.job):undefined
    const validSource=entry.job?!!job?.active&&job.rev===source_rev:source_rev===0&&!!entry.report
    return {...entry,previewReady:entry.status==='preview'&&fresh&&entry.currentService&&validSource&&
      (!entry.report||localBrowserMode)}
  })
  const {rows:audit}=await c.query('SELECT ref,detail,at FROM bridge_audit ORDER BY at DESC LIMIT 60')
  return {jobs,keys,inbox,outbox,audit,reports:localBrowserMode,
    service:allowed?{name:allowed.name,kinds:allowed.kinds}:undefined}
}

export async function registerBridge(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>){
  await initBridge(pool)
  const service=await readConfig()
  if(service){
    let stop:ReturnType<typeof recover>|undefined
    app.addHook('onReady',async()=>{stop=recover(pool,service)})
    app.addHook('preClose',async()=>stop?.())
  }
  async function session(req:FastifyRequest){
    const s=await auth(req)
    if(s.actor==='guest'||s.actor==='status')fail(404)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'身份已变化，请刷新。')
    return s
  }
  app.post('/v1/bridge/events',{bodyLimit:1536},async req=>acceptEvent(pool,req))
  // A separate user gesture lists or opens just one local source. Ordinary
  // bridge refreshes and the business connector never receive the report.
  app.get('/v1/bridge/reports',async req=>{
    const s=await session(req)
    return {files:localBrowserMode?await new WorkFiles(pool,s).list():[]}
  })
  app.post('/v1/bridge/reports',async req=>{
    const s=await session(req)
    if(!localBrowserMode)fail(404)
    const ref=reportSource.parse(req.body)
    const text=(await new WorkFiles(pool,s).get(ref.name,ref.version)).toString('utf8')
    return {text}
  })
  app.get('/v1/bridge',async req=>{
    const s=await session(req)
    return scoped(pool,s,scope(s),c=>state(c,s,service))
  })
  app.post('/v1/bridge',async req=>{
    const s=await session(req)
    const cmd=command.parse(req.body)
    if(cmd.op==='preview'){
      if(cmd.report&&!localBrowserMode)fail(403)
      if(cmd.job?!cmd.rev:!cmd.report||!!cmd.rev||!!cmd.caseId)fail(400,'请选择本人职责或工作区报告。')
    }
    if(cmd.op==='approve'||cmd.op==='check'||cmd.op==='cancel'){
      await transition(pool,s,service,cmd)
      return scoped(pool,s,scope(s),c=>state(c,s,service))
    }
    return scoped(pool,s,scope(s),async c=>{
      const issued=cmd.op==='issue'?await issue(c,cmd.job,cmd.rev,cmd.target):undefined
      if(cmd.op==='revoke')await revoke(c,cmd.id)
      if(cmd.op==='preview')await preview(c,s,service,cmd)
      return {...await state(c,s,service),issued}
    })
  })
}
