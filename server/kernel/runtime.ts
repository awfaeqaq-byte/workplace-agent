import {pickDue} from '../runtime/dispatch.ts'
import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {Intent,Run} from '../../shared/kernel.ts'
import {fail,setScope,tx,type Client} from '../store.ts'
import type {RuntimeHealth} from '../runtime/health.ts'
import {startPolling} from '../runtime/polling.ts'
import {catalog,requireService} from './catalog.ts'
import {selectModel} from './models.ts'
import {invokeRemote} from './mcp.ts'
import {checkSkill,checkSource,enterprise,event,now,owned,readMaterial,scope,writeRow,type Row} from './store.ts'
import {runAgent,safeReason,type Step} from './agent.ts'

const leaseMs=30000
const extend=()=>new Date(Date.now()+leaseMs).toISOString()
export type Claim=Row&{lease:string;input:Intent}
const unknown='请求可能已送达，未取得可靠回执。请到原服务核对，系统不会自动重发。'
const interruptedRead='外部读取中断。为避免重复外发，请核对后重新授权。'
function resetProgress(r:Run){
  delete r.computed;delete r.code;delete r.answer;delete r.checks;delete r.hint;delete r.columns;delete r.skill
}
function end(row:Row,status:Run['status'],issue?:string){
  row.lease=null
  row.body.status=status
  row.body.issue=issue
  if(issue)event(row.body,{title:status==='unknown'?'结果待核实':'任务已停止',detail:issue,tool:'stop',status:'error'})
}
async function claimDue(pool:Pool):Promise<Claim|'settled'|undefined>{
  return tx(pool,async c=>{
    const row=await pickDue<Row>(c,'studio')
    if(!row)return
    await setScope(c,row.identity.tenant,scope(row.identity))
    const r=row.body
    const expired=r.approval&&Date.parse(r.approval.expires)<=Date.now()
    const resuming=r.status==='running'
    if(row.attempted||r.status==='approval'||expired||!row.input||resuming&&(!!row.input.external||!!row.input.public)){
      end(row,row.attempted?'unknown':'failed',row.attempted?unknown:resuming?interruptedRead:'确认已过期，未执行。')
      await writeRow(c,row)
      return 'settled' as const
    }
    if(resuming){
      if(r.trace.some(e=>e.tool==='recover')){
        end(row,'failed','第二次执行仍被中断，请检查服务状态。')
        await writeRow(c,row)
        return 'settled' as const
      }
      resetProgress(r)
      event(r,{tool:'recover',title:'恢复处理',detail:'上一轮中断，重新读取同一版资料。',status:'wait'})
    }
    r.status='running'
    row.lease=randomUUID()
    await writeRow(c,row,extend())
    return row as Claim
  })
}
export async function claimOne(pool:Pool):Promise<Claim|undefined>{
  // A settled approval is not an empty queue. Drain a bounded backlog per
  // pass without holding locks or a tenant's RLS scope across different runs.
  for(let n=0;n<16;n++){
    const result=await claimDue(pool)
    if(result!=='settled')return result
  }
}
const leaseLost='任务已停止、租约已过期或已被其他进程接管。'
async function locked(c:Client,job:Claim){
  // A locking scan may evaluate its predicate before another session releases
  // the row. Check the deadline after the lock is actually held.
  const {rows:[row]}=await c.query<Row>(`WITH held AS MATERIALIZED (
    SELECT * FROM studio_runs WHERE id=$1 AND lease=$2 AND body->>'status'='running' FOR UPDATE
  ) SELECT * FROM held WHERE due>clock_timestamp()`,[job.id,job.lease])
  return row
}
export async function checkpoint(pool:Pool,job:Claim,change?:(row:Row)=>void,finish=false){
  const s=job.identity
  return owned(pool,s,async c=>{
    const row=await locked(c,job)
    if(!row?.input)fail(409,leaseLost)
    await checkSource(c,s,job.ref)
    const skill=await checkSkill(c,job.input)
    if(!change){
      const saved=await c.query(`UPDATE studio_runs SET due=clock_timestamp()+$1::int*interval '1 millisecond'
        WHERE id=$2 AND lease=$3 AND due>clock_timestamp()`,[leaseMs,job.id,job.lease])
      if(!saved.rowCount)fail(409,leaseLost)
    }else{
      change(row)
      if(!await writeRow(c,row,finish?null:extend(),job.lease))fail(409,leaseLost)
    }
    return skill
  })
}
// Never copy model text or a remote receipt into a revoked session here.
// The next owner must revalidate the device, source and any approval.
async function abandon(pool:Pool,job:Claim,reason:string,interrupted:boolean){
  await tx(pool,async c=>{
    await setScope(c,job.identity.tenant,scope(job.identity))
    const row=await locked(c,job)
    if(!row)return
    if(interrupted&&!row.attempted&&!row.input?.external&&!row.input?.public){
      // Voluntary shutdown is not a crash. Hand the lease back without
      // consuming the single crash recovery or retaining partial results.
      row.lease=null
      row.body.status='queued'
      resetProgress(row.body)
      event(row.body,{tool:'queue',title:'已交回队列',detail:'本机服务关闭，恢复后将重新核对资料与授权。',status:'wait'})
      await writeRow(c,row,now(),job.lease)
    }else{
      end(row,row.attempted?'unknown':'failed',row.attempted?unknown:interrupted?interruptedRead:reason)
      await writeRow(c,row,null,job.lease)
    }
  })
}
export async function executeClaim(pool:Pool,job:Claim,stop:AbortSignal,closing:()=>boolean=()=>false){
  const timeout=AbortSignal.timeout(7*60_000)
  const invalid=new AbortController()
  const signal=AbortSignal.any([stop,invalid.signal,timeout])
  const {input,identity:s}=job
  let checking:Promise<void>|undefined
  const keepAlive=setInterval(()=>{
    if(checking||signal.aborted)return
    checking=checkpoint(pool,job).then(()=>{},()=>invalid.abort()).finally(()=>{checking=undefined})
  },5000)
  keepAlive.unref()
  const step:Step=async(e,patch)=>{
    signal.throwIfAborted()
    await checkpoint(pool,job,row=>{Object.assign(row.body,patch);event(row.body,e)})
    signal.throwIfAborted()
  }
  try{
    const skill=await checkpoint(pool,job)
    signal.throwIfAborted()
    if(input.remote){
      const remote=input.remote
      const def=requireService(await catalog(s.actor,enterprise(s)),remote.service)
      const response=await invokeRemote(def,remote,signal,async()=>{
        signal.throwIfAborted()
        const latest=requireService(await catalog(s.actor,enterprise(s)),remote.service)
        if(JSON.stringify(latest)!==JSON.stringify(def))fail(409,'服务配置在核对时发生变化。')
        // Commit a durable point-of-no-retry *before* the sole HTTP call.
        await checkpoint(pool,job,row=>{
          if(!row.body.approval||Date.parse(row.body.approval.expires)<=Date.now()||row.attempted)fail(409,'确认无效，请重新核对。')
          row.attempted=true
          event(row.body,{tool:'mcp',title:'参数复核通过，开始请求',detail:'此后不会自动重发。',status:'wait'})
        })
      })
      await checkpoint(pool,job,row=>{
        row.body.computed=response.output
        row.body.answer=response.error?'远端工具报告错误。':'收到远端工具返回。请按原服务的业务凭证核对办理状态。'
        event(row.body,{tool:'mcp',title:'已收到服务回执',detail:def.title+' · '+remote.tool,status:response.error?'error':'ok'})
        end(row,response.error?'failed':'done',response.error?'服务方未确认成功，请核对回执。':undefined)
      },true)
    }else{
      const material=await readMaterial(pool,s,input)
      const patch=await runAgent({input,material,signal,skill,step,ask:selectModel(s.actor,input,enterprise(s))})
      signal.throwIfAborted()
      await checkpoint(pool,job,row=>{Object.assign(row.body,patch);end(row,'done')},true)
    }
  }catch(e){
    const message=timeout.aborted?'已达到 7 分钟运行上限，任务已停止。':invalid.signal.aborted?'设备、来源或程序已失效。':safeReason(e)
    await abandon(pool,job,message,closing()&&stop.aborted&&!timeout.aborted&&!invalid.signal.aborted)
  }finally{
    clearInterval(keepAlive)
    await checking
  }
}

export function startStudio(pool:Pool,health?:RuntimeHealth){
  // Two leases for the same run can briefly coexist while an old worker
  // unwinds. Keep both accounted for until each individual promise settles.
  const active=new Map<string,{id:string;controller:AbortController;done:Promise<void>}>()
  const cancel=(id:string)=>{
    for(const v of active.values())if(v.id===id)v.controller.abort()
  }
  let closed=false
  const report=()=>console.warn('[studio] 工作进程暂时无法连接，稍后复查。')
  const worker=startPolling({id:'studio',interval:1200,health,warn:report,
    scan:async()=>{
      while(!closed&&active.size<2){
        const job=await claimOne(pool)
        if(!job)break
        cancel(job.id)
        const controller=new AbortController()
        if(closed)controller.abort()
        const done=executeClaim(pool,job,controller.signal,()=>closed).catch(report).finally(()=>{
          active.delete(job.lease);worker.kick()
        })
        active.set(job.lease,{id:job.id,controller,done})
      }
    }})
  return {kick:worker.kick,cancel,close:async()=>{
    closed=true
    for(const v of active.values())v.controller.abort()
    await worker.close()
    await Promise.all([...active.values()].map(v=>v.done))
  }}
}
