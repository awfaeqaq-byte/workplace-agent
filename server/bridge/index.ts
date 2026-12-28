import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import type {RuntimeHealth} from '../runtime/health.ts'
import {z} from 'zod'
import {fail,scoped,type Context,type Client} from '../store.ts'
import type {ActionView,BridgeState,ReceiptView} from '../../shared/bridge.ts'
import {redact} from '../../shared/bridge.ts'
import {sensitive} from '../chat/content.ts'
import {WorkFiles,reportRef,reportSource} from '../agent/files.ts'
import {localBrowserMode} from '../agent/sandbox.ts'
import {kind,readConfig,type Connector} from './connector.ts'
import {acceptEvent,identifier,issue,revoke} from './events.ts'
import {receiptProgress} from './progress.ts'
import {initBridge} from './store.ts'
import {authorized,receiptWindow,preview,projection,recover,scope,transition} from './outbox.ts'
const id=z.uuid(),rev=z.number().int().positive()
const message=z.string().trim().min(4).max(300).refine(t=>!sensitive(t)&&redact(t)===t&&!/[<>]/.test(t))
const receiptCommand=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('approve'),id,rev,confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('check'),id,rev,resume:z.literal(true).optional()}),
  z.strictObject({op:z.literal('cancel'),id,rev})
])
const command=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('issue'),job:id,rev,target:identifier,confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('revoke'),id}),
  z.strictObject({op:z.literal('preview'),job:id.optional(),caseId:id.optional(),rev:rev.optional(),report:reportRef.optional(),target:identifier,kind,message}),
  ...receiptCommand.options
])

// A chat opens exactly one authorized action. Load source flags and the
// entry in one snapshot; a late result cannot reuse a newer service's name.
async function actions(c:Client,allowed:Connector|undefined,only?:string){
  type Row=ActionView&{currentService:boolean;source_rev:number;fresh:boolean;autoCheck:boolean;checking:boolean;
    originId:string|null;paused:boolean|null;sameJob:boolean|null}
  const params=[allowed?.endpoint??'',allowed?.kinds??[],allowed?.worker,...only?[only]:[]]
  const {rows}=await c.query<Row>(`SELECT a.*,j.id AS "originId",j.body->>'status'='paused' AS paused,
      (j.body->>'status'='active' AND (j.body->>'rev')::int=a.source_rev
        AND jsonb_array_length(j.body->'runs')>0) AS "sameJob"
    FROM (SELECT ${projection},source_rev,expires>statement_timestamp() AS fresh,
        (endpoint=$1 AND kind=ANY($2::text[])) AS "currentService",
        (check_rev IS NOT NULL AND next_at IS NOT NULL) AS "autoCheck",
        COALESCE(claimed_by=$3 AND next_at>statement_timestamp(),false) AS checking
      FROM bridge_out WHERE ${only?"id=$4 AND message<>''":receiptWindow}) a
    LEFT JOIN live_jobs j ON j.id=a.job AND j.body->>'status'<>'revoked'
    ORDER BY a.updated DESC,a.id`,params)
  return rows.map(({source_rev,fresh,originId,paused,sameJob,...item})=>{
    const validSource=item.job?!!sameJob:source_rev===0&&!!item.report
    const previewReady=item.status==='preview'&&fresh&&item.currentService&&validSource&&(!item.report||localBrowserMode)
    return {entry:{...item,previewReady},origin:originId?{id:originId,paused:!!paused}:undefined}
  })
}

async function receipt(c:Client,s:Context,service:Connector|undefined,actionId:string):Promise<ReceiptView>{
  const allowed=service&&authorized(service,s)?service:undefined
  const [row]=await actions(c,allowed,actionId)
  if(!row||row.entry.job&&!row.origin)fail(404,'当前岗位已无法查看这项办理。')
  const {digest:_,...entry}=row.entry
  return {entry,origin:row.origin,service:entry.currentService?allowed?.name:undefined}
}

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
  const outbox=(await actions(c,allowed)).map(row=>row.entry)
  const {rows:audit}=await c.query('SELECT ref,detail,at FROM bridge_audit ORDER BY at DESC LIMIT 60')
  return {jobs,keys,inbox,outbox,audit,reports:localBrowserMode,
    service:allowed?{name:allowed.name,kinds:allowed.kinds}:undefined}
}

export async function registerBridge(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,health?:RuntimeHealth){
  await initBridge(pool)
  const service=await readConfig()
  if(process.env.NEXUS_BRIDGE_CONFIG)health?.bridge(!!service)
  if(service){
    let stop:ReturnType<typeof recover>|undefined
    app.addHook('onReady',async()=>{stop=recover(pool,service,health)})
    app.addHook('preClose',async()=>stop?.())
  }
  async function session(req:FastifyRequest){
    const s=await auth(req)
    if(s.actor==='guest'||s.actor==='status')fail(404)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'身份已变化，请刷新。')
    return s
  }
  const receiptQuery=z.strictObject({id})
  const readReceipt=(s:Context,actionId:string)=>scoped(pool,s,scope(s),c=>receipt(c,s,service,actionId))
  app.get('/v1/bridge/receipt',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const s=await session(req)
    return readReceipt(s,receiptQuery.parse(req.query).id)
  })
  app.post('/v1/bridge/receipt',{bodyLimit:512},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const s=await session(req)
    const cmd=receiptCommand.parse(req.body)
    await transition(pool,s,service,cmd)
    return readReceipt(s,cmd.id)
  })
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
  return receiptProgress(service)
}
