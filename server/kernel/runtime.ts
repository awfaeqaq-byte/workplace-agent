import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {Intent,Run} from '../../shared/kernel.ts'
import {fail,setScope,tx,type Client} from '../store.ts'
import {catalog,requireService} from './catalog.ts'
import {selectModel} from './models.ts'
import {invokeRemote} from './mcp.ts'
import {checkSkill,checkSource,enterprise,event,now,owned,readMaterial,scope,writeRow,type Row} from './store.ts'
import {runAgent,safeReason,type Step} from './agent.ts'

const leaseMs=30000
const extend=()=>new Date(Date.now()+leaseMs).toISOString()
export type Claim=Row&{lease:string;input:Intent}
const unknown='请求可能已送达，未取得可靠回执。请到原服务核对，系统不会自动重发。'
function end(row:Row,status:Run['status'],issue?:string){
  row.lease=null
  row.body.status=status
  row.body.issue=issue
  if(issue)event(row.body,{title:status==='unknown'?'结果待核实':'任务已停止',detail:issue,tool:'stop',status:'error'})
}
export async function claimOne(pool:Pool):Promise<Claim|undefined>{
  return tx(pool,async c=>{
    const {rows:[row]}=await c.query<Row>('SELECT * FROM studio_runs WHERE due<=clock_timestamp() ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED')
    if(!row)return
    await setScope(c,row.identity.tenant,scope(row.identity))
    const r=row.body
    const expired=r.approval&&Date.parse(r.approval.expires)<=Date.now()
    const resuming=r.status==='running'
    if(row.attempted||r.status==='approval'||expired||!row.input||resuming&&(!!row.input.external||!!row.input.public)){
      end(row,row.attempted?'unknown':'failed',row.attempted?unknown:resuming?'外部读取中断。为避免重复外发，请核对后重新授权。':'确认已过期，未执行。')
      await writeRow(c,row)
      return
    }
    if(resuming){
      if(r.trace.some(e=>e.tool==='recover')){
        end(row,'failed','第二次执行仍被中断，请检查服务状态。')
        await writeRow(c,row)
        return
      }
      delete r.computed;delete r.code;delete r.answer;delete r.checks;delete r.hint
      event(r,{tool:'recover',title:'恢复处理',detail:'上一轮中断，重新读取同一版资料。',status:'wait'})
    }
    r.status='running'
    row.lease=randomUUID()
    await writeRow(c,row,extend())
    return row as Claim
  })
}
async function locked(c:Client,job:Claim){
  const {rows:[row]}=await c.query<Row>('SELECT * FROM studio_runs WHERE id=$1 AND lease=$2 AND due>clock_timestamp() FOR UPDATE',[job.id,job.lease])
  if(!row?.input||row.body.status!=='running')fail(409,'任务已停止或已被其他进程接管。')
  return row
}
export async function checkpoint(pool:Pool,job:Claim,change?:(row:Row)=>void,finish=false){
  const s=job.identity
  return owned(pool,s,async c=>{
    const row=await locked(c,job)
    await checkSource(c,s,job.ref)
    const skill=await checkSkill(c,job.input)
    if(!change){
      await c.query('UPDATE studio_runs SET due=$1 WHERE id=$2',[extend(),job.id])
    }else{
      change(row)
      await writeRow(c,row,finish?null:extend())
    }
    return skill
  })
}
// Only a failure marker may be stored after a device has been revoked. Never
// copy model text or a remote receipt into a revoked session in this path.
async function abandon(pool:Pool,job:Claim,reason:string,interrupted:boolean){
  await tx(pool,async c=>{
    await setScope(c,job.identity.tenant,scope(job.identity))
    const {rows:[row]}=await c.query<Row>('SELECT * FROM studio_runs WHERE id=$1 AND lease=$2 FOR UPDATE',[job.id,job.lease])
    if(!row)return
    if(interrupted&&!row.attempted&&!row.input?.external&&!row.input?.public){
      await writeRow(c,row,now())
    }else{
      end(row,row.attempted?'unknown':'failed',row.attempted?unknown:reason)
      await writeRow(c,row)
    }
  })
}
export async function executeClaim(pool:Pool,job:Claim,stop:AbortSignal,closing:()=>boolean=()=>false){
  const timeout=AbortSignal.timeout(7*60_000)
  const invalid=new AbortController()
  const signal=AbortSignal.any([stop,invalid.signal,timeout])
  const {input,identity:s}=job
  let checking=false
  const keepAlive=setInterval(()=>{
    if(checking||signal.aborted)return
    checking=true
    void checkpoint(pool,job).catch(()=>invalid.abort()).finally(()=>{checking=false})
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
    await abandon(pool,job,message,closing())
  }finally{clearInterval(keepAlive)}
}

export function startStudio(pool:Pool){
  const active=new Map<string,{controller:AbortController;done:Promise<void>}>()
  let polling:Promise<void>|undefined,closed=false
  const report=()=>console.warn('[studio] 工作进程暂时无法连接，稍后复查。')
  const kick=()=>{
    if(closed||polling)return
    polling=(async()=>{
      while(!closed&&active.size<2){
        const job=await claimOne(pool)
        if(!job)break
        const controller=new AbortController()
        if(closed)controller.abort()
        const done=executeClaim(pool,job,controller.signal,()=>closed).catch(report).finally(()=>{
          active.delete(job.id);kick()
        })
        active.set(job.id,{controller,done})
      }
    })().catch(report).finally(()=>{polling=undefined})
  }
  const poll=setInterval(kick,1200)
  poll.unref();kick()
  return {kick,cancel:(id:string)=>active.get(id)?.controller.abort(),close:async()=>{
    closed=true;clearInterval(poll);await polling
    for(const v of active.values())v.controller.abort()
    await Promise.all([...active.values()].map(v=>v.done))
  }}
}
