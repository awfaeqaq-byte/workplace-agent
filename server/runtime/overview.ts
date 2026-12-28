import type {RuntimeHealth} from './health.ts'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {actionLabels} from '../../shared/bridge.ts'
import {modes,type Run} from '../../shared/kernel.ts'
import {recoveryLabel} from '../../shared/recovery-label.ts'
import {handoffTasks} from '../peers/overview.ts'
import type {LiveJob} from '../../shared/live.ts'
import {topicNames,type ResearchGrant} from '../../shared/research.ts'
import type {StudioWatch} from '../../shared/studio-watch.ts'
import type {RuntimeItem,RuntimeOverview} from '../../shared/runtime-overview.ts'
import {receiptProgress,receiptStatus,type ReceiptProgress} from '../bridge/progress.ts'
import {scope as liveScope} from '../bridge/outbox.ts'
import {canRun} from '../kernel/catalog.ts'
import {scope as studioScope} from '../kernel/store.ts'
import {meetingProgressItem} from '../meetings/progress.ts'
import {fail,scoped,setScope,type Client,type Context} from '../store.ts'

type State=RuntimeItem['state']
type Summary=Pick<RuntimeItem,'state'|'detail'|'nextAt'|'expiresAt'>
function status(state:State,detail:string,next?:string|null):Summary{
  return {state,detail,...next&&{nextAt:Date.parse(next)}}
}
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium',hour12:false})
function approval(detail:string,expiresAt:number):Summary{
  return {state:'review',expiresAt,detail:detail+'，有效期至北京时间 '+clock.format(expiresAt)}
}

type JobRow=Pick<LiveJob,'reviewAt'|'reviewRecovery'>&{
  id:string;status:LiveJob['status'];updated:string;next:string|null;title:string
  topic:ResearchGrant['topic']|null
  lost:boolean;attention:boolean;due:boolean;suggested:boolean;meeting:LiveJob|null
}
function jobStatus(job:JobRow){
  if(job.status==='running')return status('running','正在核对来源')
  if(job.status==='queued')return status('running','已排队，等待检查')
  const recovery=recoveryLabel(job)
  if(recovery&&job.reviewRecovery?.state!=='recovered'){
    const retry=job.reviewRecovery?.retryAt
    const next=retry&&(!job.next||Date.parse(retry)<Date.parse(job.next))?retry:job.next
    return status(job.reviewRecovery?.state==='exhausted'?'failed':'review',recovery,next)
  }
  if(job.status==='failed')return status('failed','本轮未完成，请检查来源',job.next)
  if(job.status==='paused')return job.lost?status('review','授权或文件已失效，跟进已暂停'):status('stopped','已暂停跟进')
  if(job.due)return status('review',recovery||'已到约定时间，请核实进度',job.next)
  if(job.suggested)return status('review','有后续建议待确认',job.next)
  if(job.attention)return status('review','有新发现，请核对依据',job.next)
  return status('waiting',recovery||'等待下次检查',job.next)
}

async function jobs(c:Client,now:number):Promise<RuntimeItem[]>{
  // Only server-marked candidates need the original job, so the meeting
  // module can check the proof, source, appointment and closure receipt.
  const {rows}=await c.query<JobRow>(`SELECT id,body->>'status' status,body->>'nextAt' AS next,
    body->>'reviewAt' AS "reviewAt",body->'reviewRecovery' AS "reviewRecovery",
    greatest(body->>'bindingLostAt',body#>>'{pendingDue,at}',body#>>'{runs,0,at}',body->>'createdAt') updated,
    body->>'bindingLost'='true' lost, body#>'{runs,0,attention}' IS NOT NULL AS attention,
    (body ? 'pendingDue' OR EXISTS(SELECT 1 FROM jsonb_array_elements(body#>'{book,cases}') v
      WHERE v->>'state'='tracking' AND v->>'followAt'<=$1)) AS due,
    EXISTS(SELECT 1 FROM jsonb_array_elements(body#>'{book,cases}') v
      WHERE v->>'state'='suggested' AND v->>'expiresAt'>$1) AS suggested,
    CASE WHEN body ? 'meetingProof' THEN body END AS meeting,body#>>'{research,topic}' AS topic,
    CASE WHEN body ? 'policy' THEN '制度核查' WHEN body ? 'crm' THEN '客户询盘分析'
      WHEN body ? 'bid' THEN '投标核查' WHEN body ? 'workFile' THEN '工作文件跟进'
      WHEN body->>'feed'='true' THEN '数据源跟进'
      WHEN jsonb_array_length(body->'urls')>0 THEN '公开网页跟进'
      WHEN body->>'query'<>'' THEN '公开信息搜索' ELSE '持续调查' END AS title
    FROM live_jobs WHERE body->>'status'<>'revoked'`,[new Date(now).toISOString()])
  return rows.map(job=>{
    const entry={id:'job:'+job.id,href:'#/live?job='+job.id,updatedAt:Date.parse(job.updated)}
    const progress=job.meeting&&meetingProgressItem(job.meeting,now)
    if(!progress){
      const title=job.topic&&job.topic!=='public'&&Object.hasOwn(topicNames,job.topic)?topicNames[job.topic]+'调查':job.title
      return {...entry,source:'live',title,...jobStatus(job)}
    }
    const meeting={...entry,source:'meeting' as const,title:'会后跟进'}
    if(progress.state==='closed')return {...meeting,...status('done','已登记办结凭证'),updatedAt:Date.parse(progress.closedAt!)}
    if(progress.state==='reviewed')return {...meeting,...status('review',recoveryLabel(job)||'已到点复查，请核实完成凭证',job.next)}
    if(recoveryLabel(job)&&job.reviewRecovery?.state!=='recovered')return {...meeting,...jobStatus(job)}
    if(progress.state==='due')return {...meeting,...status('review','约定时间已到，请核实进度',job.next)}
    if(progress.state==='scheduled'&&progress.reviewAt)
      return {...meeting,...status('waiting','约定核查时间为北京时间 '+clock.format(Date.parse(progress.reviewAt)),job.next)}
    return {...meeting,...jobStatus(job)}
  })
}

type RunRow=Pick<Run,'id'|'updated'|'status'|'mode'>&{expires:string|null;sameDevice:boolean}
function runStatus(run:RunRow,now:number):Summary{
  switch(run.status){
    case 'approval':
      if(!run.expires||Date.parse(run.expires)<=now)return status('stopped','确认已过期，未授权执行')
      return approval(run.sameDevice?'请先核对工具参数':'请回到原设备核对授权',Date.parse(run.expires))
    case 'unknown':return status('review','未收到可靠回执，先核查原服务，避免重复执行')
    case 'failed':return status('failed','执行中断，请查看原因')
    case 'cancelled':return status('stopped','已取消委托')
    case 'queued':return status('running','已排队，等待执行')
    case 'running':return status('running','正在执行委托')
    case 'reviewed':return status('done','已保存人工核实记录')
    case 'done':return status('done','执行完成，可查看结果')
  }
}

type WatchRow=Pick<StudioWatch,'id'|'updated'|'status'|'next'|'unread'>
function watchStatus(w:WatchRow){
  if(w.status==='running')return status('running','正在复算已授权的文件')
  if(w.status==='stopped')return status('stopped','已停止复算')
  if(w.status==='paused')return status('review','复算已暂停，请检查文件和授权')
  return w.unread?status('review','复算结果待核对',w.next):status('waiting','等待下次复算',w.next)
}

async function studio(c:Client,s:Context,now:number):Promise<RuntimeItem[]>{
  const runs=await c.query<RunRow>(`SELECT id,body->>'status' status,body->>'mode' AS mode,body->>'updated' updated,
    body#>>'{approval,expires}' AS expires,
    (identity->>'device' IS NOT DISTINCT FROM $1 AND identity->>'rev'=$2) AS "sameDevice"
    FROM studio_runs`,[s.device??null,String(s.rev)])
  const watches=await c.query<WatchRow>(`SELECT id,body->>'status' status,body->>'updated' updated,
    body->>'next' AS next,(body->>'unread')::boolean unread FROM studio_watches`)
  return [
    ...runs.rows.map(r=>({id:'run:'+r.id,source:'studio' as const,title:modes[r.mode]??'执行委托',href:'#/studio?run='+r.id,
      updatedAt:Date.parse(r.updated),...runStatus(r,now)})),
    ...watches.rows.map(w=>({id:'watch:'+w.id,source:'studio' as const,title:'自动复算',href:'#/studio?watch='+w.id,
      updatedAt:Date.parse(w.updated),...watchStatus(w)}))
  ]
}

async function bridge(c:Client,s:Context,now:number,read:ReceiptProgress):Promise<RuntimeOverview>{
  const rows=await read(c,s)
  const items:RuntimeItem[]=[]
  for(const r of rows){
    if(!r.shown)continue
    const progress=receiptStatus(r,now)
    const summary=progress.expiresAt?approval(progress.detail,progress.expiresAt):progress
    items.push({id:'action:'+r.id,href:'#/bridge?action='+r.id,source:'bridge',title:actionLabels[r.kind],
      updatedAt:r.updated.getTime(),...summary})
  }
  return {items,truncated:rows.length>items.length}
}

const priority:Record<State,number>={running:0,review:1,failed:3,waiting:4,done:5,stopped:5}
// An accepted submission can still need an operator if automatic checks stop.
const rank=(item:RuntimeItem)=>item.source==='bridge'&&item.state==='waiting'?2:priority[item.state]
const recentLimit=200
async function overview(pool:Pool,s:Context,receipts:ReceiptProgress):Promise<RuntimeOverview>{
  if(!canRun(s.actor))fail(403,'当前身份无权查看任务。')
  return scoped(pool,s,liveScope(s),async c=>{
    const now=Date.now()
    const actions=await bridge(c,s,now,receipts)
    const items=[...await jobs(c,now),...actions.items,...await handoffTasks(c,s)]
    await setScope(c,s.tenant,studioScope(s))
    items.push(...await studio(c,s,now))
    items.sort((a,b)=>rank(a)-rank(b)||b.updatedAt-a.updatedAt||a.id.localeCompare(b.id))
    const limit=Math.max(recentLimit,items.filter(item=>rank(item)<priority.failed).length)
    const truncated=actions.truncated||items.length>limit
    if(items.length>limit)items.length=limit
    const names=new Set<string>(),repeated=new Set<string>()
    for(const item of items){
      if(names.has(item.title))repeated.add(item.title)
      names.add(item.title)
    }
    for(const item of items)if(repeated.has(item.title))item.title+=' · '+item.id.split(':')[1].slice(0,6)
    return {items,...truncated&&{truncated:true}}
  })
}

export function registerRuntimeOverview(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,health?:RuntimeHealth,receipts=receiptProgress()){
  app.get('/v1/runtime/tasks',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'身份已变化，请刷新。')
    const tasks=await overview(pool,s,receipts)
    return health?{...tasks,runtime:health.snapshot()}:tasks
  })
}
