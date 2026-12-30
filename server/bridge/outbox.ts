import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {startPolling} from '../runtime/polling.ts'
import type {RuntimeHealth} from '../runtime/health.ts'
import type {ActionView,Kind} from '../../shared/bridge.ts'
import type {ReportRef} from '../../shared/computer.ts'
import {guardReport} from '../agent/files.ts'
import {fail,scoped,setScope,tx,type Context,type Client} from '../store.ts'
import {audit,lock} from './store.ts'
import {digest,request,type Connector} from './connector.ts'
type Preview={job?:string;rev?:number;target:string;kind:Kind;message:string;caseId?:string;report?:ReportRef}
type Command={id:string;rev:number;op:'approve'|'check'|'cancel';resume?:true}
type Action=ActionView&{tenant:string;scope:string;endpoint:string;source_rev:number}
export const projection='id,job,case_id AS "caseId",kind,target,message,digest,status,receipt,note,rev,expires,updated,report'
export const scope=(s:Context)=>'live-'+s.actor
// RLS is in force for the owner in both queries. Unresolved actions stay
// addressable independently of recent history. A scrubbed action may still
// have a receipt in the detail view but must not displace a readable row.
export const outboxWindow=`(message<>'' AND (
    status IN ('sending','pending','unknown')
    OR (status='preview' AND expires>statement_timestamp())
    OR id IN (SELECT id FROM bridge_out WHERE message<>'' ORDER BY updated DESC,id LIMIT 60)
  ))`
export const receiptWindow=`(${outboxWindow} OR (message='' AND
  id IN (SELECT id FROM bridge_out ORDER BY updated DESC,id LIMIT 60)))`
async function verifyReport(c:Client,s:Context,ref:ReportRef){
  await setScope(c,s.tenant,'computer-'+s.actor)
  try{await guardReport(c,ref)}
  finally{await setScope(c,s.tenant,scope(s))}
}
export const authorized=(service:Connector,s:Context)=>service.actors.includes(s.actor)&&
  (!service.tenant||service.tenant===s.tenant)&&(!service.root.startsWith('https:')||!!s.device)
export async function preview(c:Client,s:Context,service:Connector|undefined,p:Preview){
  if(!service||!authorized(service,s)||!service.kinds.includes(p.kind))fail(403,'本岗位没有获准的目标服务。')
  const job=p.job?await lock(c,p.job):undefined
  if(!job&&!p.report)fail(400,'请选择办理依据。')
  if(job&&(job.rev!==p.rev||job.status!=='active'||!job.runs.length))fail(409,'职责正在变化，请核对最新调查后再预览。')
  if(p.caseId&&!job?.book?.cases.some(it=>it.key===p.caseId&&it.state==='tracking'))fail(409,'该跟进事项已变化。')
  if(p.report)await verifyReport(c,s,p.report)
  const hash=digest(p.kind,p.target,p.message)
  const id=randomUUID()
  await c.query(`UPDATE bridge_out SET status='cancelled',rev=rev+1,note='预览已过期、报告或调查已变化。'
    WHERE status='preview' AND (expires<=clock_timestamp() OR (job=$1 AND source_rev<>$2)
      OR (report->>'name'=$3 AND report->>'version'<>$4))`,[p.job,p.rev,p.report?.name,p.report?.version])
  const result=await c.query(`INSERT INTO bridge_out(id,tenant,scope,job,case_id,source_rev,kind,target,message,digest,endpoint,report)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
    [id,s.tenant,scope(s),p.job,p.caseId||null,p.rev??0,p.kind,p.target,p.message,hash,service.endpoint,p.report])
  if(!result.rowCount)fail(409,'相同对象和内容已有记录，请查看发件箱，避免重复办理。')
  await audit(c,id,'已生成预览，未发送')
  return id
}
async function deliver(pool:Pool,service:Connector,action:Action,method:'POST'|'GET',stop?:AbortSignal){
  // Only an explicit preview -> sending transition can reach POST. The
  // transaction is committed before I/O. A crash leaves a GET-only record.
  const result=await request(service,action,method,stop)
  // A failed poll says nothing about a previous acknowledgement of receipt.
  // Only a matched terminal response can replace that evidence.
  const retained=action.status==='pending'&&result.status==='unknown'
  const status=retained?'pending':result.status
  const note=retained?'此前已受理，仍待最终凭证。'+result.note:result.note
  await tx(pool,async c=>{
    await setScope(c,action.tenant,action.scope)
    const pending=result.status==='unknown'||result.status==='pending'
    const saved=await c.query(`UPDATE bridge_out SET status=$1,receipt=$2,note=$3,
        next_at=CASE WHEN $4 AND check_rev IS NOT NULL THEN clock_timestamp()+interval '2 minutes' END,
        check_device=CASE WHEN $4 THEN check_device END,check_rev=CASE WHEN $4 THEN check_rev END,
        claimed_by=NULL,updated=clock_timestamp(),rev=rev+1
      WHERE id=$5 AND rev=$6 AND status IN ('sending','unknown','pending')`,
      [status,result.receipt||action.receipt,note,pending,action.id,action.rev])
    if(saved.rowCount)await audit(c,action.id,(method==='GET'?'原号对账 · ':'提交 · ')+note)
  })
}
export async function transition(pool:Pool,s:Context,service:Connector|undefined,cmd:Command){
  const action=await scoped(pool,s,scope(s),async c=>{
    const {rows:[prior]}=await c.query<{job:string}>('SELECT job FROM bridge_out WHERE id=$1',[cmd.id])
    if(!prior)fail(404)
    const job=prior.job?await lock(c,prior.job):undefined
    const {rows:[item]}=await c.query<Action&{busy:boolean;automatic:boolean}>('SELECT '+projection+`,
      tenant,scope,endpoint,source_rev,claimed_by=$2 AND next_at>clock_timestamp() AS busy,
      (check_rev IS NOT NULL AND next_at IS NOT NULL) AS automatic FROM bridge_out WHERE id=$1 FOR UPDATE`,[cmd.id,service?.worker])
    if(!item||item.rev!==cmd.rev)fail(409,'操作已处理或版本已变，请按最新状态核对。')
    if(!job&&(!item.report||item.source_rev!==0))fail(404)
    if(cmd.op==='cancel'){
      if(item.status!=='preview')fail(409,'提交后无法撤销，请在企业系统核实。')
      await c.query("UPDATE bridge_out SET status='cancelled',rev=rev+1,updated=clock_timestamp() WHERE id=$1",[cmd.id])
      await audit(c,item.id,'已撤销未提交的预览')
      return
    }
    if(!service||!authorized(service,s)||!service.kinds.includes(item.kind)||service.endpoint!==item.endpoint)fail(403,'授权或目的服务已发生变化。')
    if(cmd.op==='approve'){
      if(item.status!=='preview'||job&&(job.status!=='active'||job.rev!==item.source_rev)||
        digest(item.kind,item.target,item.message)!==item.digest)fail(409,'职责或预览已变化，请作废后重新核对。')
      if(item.report){
        try{await verifyReport(c,s,item.report)}
        catch(e){
          if((e as {statusCode?:number}).statusCode!==409)throw e
          await c.query("UPDATE bridge_out SET status='cancelled',note='原报告已变更或移除，请重新选取。',rev=rev+1,updated=clock_timestamp() WHERE id=$1",[item.id])
          await audit(c,item.id,'报告变更，作废旧预览')
          return 'expired-report' as const
        }
      }
      const updated=await c.query(`UPDATE bridge_out SET status='sending',updated=clock_timestamp(),rev=rev+1,
        claimed_by=$2,check_device=$3,check_rev=$4,next_at=clock_timestamp()+interval '30 seconds'
        WHERE id=$1 AND expires>clock_timestamp()`,[item.id,service.worker,s.device,s.rev])
      if(!updated.rowCount)fail(409,'预览已过期，请重新核对。')
      await audit(c,item.id,'本人已确认，登记唯一一次写请求')
    }else{
      if(!['unknown','pending'].includes(item.status)||job?.status==='paused')fail(409,'当前无需对账或职责已暂停。')
      if(item.busy)fail(409,'正在按原动作号核对，请稍后刷新。')
      if(cmd.resume&&item.automatic)fail(409,'后台核对已开启。')
      await c.query(`UPDATE bridge_out SET rev=rev+1,claimed_by=$2,next_at=clock_timestamp()+interval '30 seconds',
        check_device=CASE WHEN $3 THEN $4 ELSE check_device END,
        check_rev=CASE WHEN $3 THEN $5 ELSE check_rev END WHERE id=$1`,
        [item.id,service.worker,!!cmd.resume,s.device,s.rev])
      await audit(c,item.id,cmd.resume?'本人重新授权后台按原动作号核对':'本人要求按原动作号核对')
    }
    return {...item,rev:item.rev+1}
  })
  if(action==='expired-report')fail(409,'报告已修改、移除或不可用，请重新选取并预览。')
  if(action&&service)await deliver(pool,service,action,cmd.op==='approve'?'POST':'GET')
}
type Owner={id:string;tenant:string;scope:string;job:string|null;rev:number;check_device:string|null;check_rev:number|null}

// The grant belongs to the device that approved or explicitly resumed polling.
// A matching job, role or another signed-in device is insufficient on its own.
async function claimPoll(pool:Pool,service:Connector,owner:Owner){
  const actor=service.actors.find(a=>'live-'+a===owner.scope)
  const s=actor&&owner.check_rev?{tenant:owner.tenant,actor,rev:owner.check_rev,device:owner.check_device??undefined}:undefined
  if(s&&authorized(service,s)){
    try{
      // Use the same identity lock and final device deadline as approval.
      // Recheck each source and revision after the initial batch lookup.
      return await scoped(pool,s,owner.scope,async c=>{
        if(owner.job&&!(await c.query(`SELECT id FROM live_jobs WHERE id=$1
          AND body->>'status' NOT IN ('revoked','paused') FOR SHARE SKIP LOCKED`,[owner.job])).rowCount)return
        if(!(await c.query('SELECT id FROM bridge_out WHERE id=$1 AND rev=$2 FOR UPDATE SKIP LOCKED',
          [owner.id,owner.rev])).rowCount)return
        const {rows:[item]}=await c.query<Action>(`UPDATE bridge_out SET rev=rev+1,claimed_by=$2,
          next_at=clock_timestamp()+interval '30 seconds'
          WHERE id=$1 RETURNING `+projection+',tenant,scope,endpoint,source_rev',[owner.id,service.worker])
        if(item)await audit(c,item.id,'已登记后台按原动作号查询，不重新提交')
        return item
      })
    }catch(error){
      const code=(error as {statusCode?:number}).statusCode
      if(code!==401&&code!==409)throw error
    }
  }
  // Missing or expired authority. A newer manual check or an explicit
  // reauthorization must not be cleared by this stale batch.
  await tx(pool,async c=>{
    await setScope(c,owner.tenant,owner.scope)
    const note='后台核对授权已失效，仍可按原动作号手动核对。'
    const result=await c.query(`UPDATE bridge_out SET next_at=NULL,claimed_by=NULL,check_rev=NULL,check_device=NULL,
      status=CASE WHEN status='sending' THEN 'unknown' ELSE status END,
      rev=rev+1,note=$2,updated=clock_timestamp() WHERE id=$1 AND rev=$3`,[owner.id,note,owner.rev])
    if(result.rowCount)await audit(c,owner.id,note)
  })
}

// The plan is a bounded snapshot. Claim one action at a time per role,
// immediately before I/O. Grants can expire while a previous GET is slow.
async function processReceipts(rows:Owner[],signal:AbortSignal,progress:()=>void,
  check:(owner:Owner)=>Promise<void>){
  const groups=new Map<string,Owner[]>()
  for(const row of rows){
    const key=JSON.stringify([row.tenant,row.scope])
    const list=groups.get(key)
    if(list)list.push(row)
    else groups.set(key,[row])
  }
  const queue=[...groups.values()]
  let failed=false
  async function run(){
    while(!signal.aborted){
      const group=queue.shift()
      if(!group)return
      const owner=group.shift()!
      try{
        await check(owner)
        progress()
      }catch{failed=true}
      if(group.length)queue.push(group)
    }
  }
  await Promise.all(Array.from({length:Math.min(3,queue.length)},run))
  if(failed)throw Error('部分回执未完成核对。')
}

export function recover(pool:Pool,service:Connector,health?:RuntimeHealth){
  let startup=true
  const {close}=startPolling({id:'bridge',interval:15_000,health,
    warn:()=>console.warn('[bridge] 本轮对账中断，稍后只读核对。'),
    async scan(signal,progress){
      // Never let a busy tenant fill every slot while another role waits.
      // A startup may also reconcile stale owners ahead of their deadline.
      const early=startup
      startup=false
      const {rows}=await pool.query<Owner>(`
        WITH due AS (
          SELECT b.id,b.tenant,b.scope,b.job,b.rev,b.check_device,b.check_rev,b.next_at,
            row_number() OVER (PARTITION BY b.tenant,b.scope ORDER BY b.next_at,b.id) position
          FROM bridge_out b LEFT JOIN live_jobs j ON j.id=b.job
          WHERE b.next_at IS NOT NULL AND b.endpoint=$1 AND b.message<>''
            AND (($2 AND b.claimed_by IS DISTINCT FROM $6) OR b.next_at<=statement_timestamp())
            AND b.scope=ANY($3::text[]) AND b.kind=ANY($4::text[])
            AND (j.body->>'status' NOT IN ('revoked','paused') OR (b.job IS NULL AND b.source_rev=0 AND b.report IS NOT NULL))
            AND b.status IN ('sending','unknown','pending')
            AND ($5::text IS NULL OR b.tenant=$5)
        ) SELECT * FROM due ORDER BY position,next_at,id LIMIT 12`,
        [service.endpoint,early,service.actors.map(a=>'live-'+a),service.kinds,service.tenant??null,service.worker])
      await processReceipts(rows,signal,progress,async owner=>{
        const item=await claimPoll(pool,service,owner)
        // Shutdown may have started during the claim. Only background
        // reads are cancellable. Keep the receipt and the original grant.
        if(item)await deliver(pool,service,item,'GET',signal)
      })
    }
  })
  return close
}
