import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {ActionView,Kind} from '../../shared/bridge.ts'
import type {ReportRef} from '../../shared/computer.ts'
import {guardReport} from '../agent/files.ts'
import {fail,scoped,setScope,tx,type Context,type Client} from '../store.ts'
import {audit,lock} from './store.ts'
import {digest,request,type Connector} from './connector.ts'
type Preview={job?:string;rev?:number;target:string;kind:Kind;message:string;caseId?:string;report?:ReportRef}
type Command={id:string;rev:number;op:'approve'|'check'|'cancel'}
type Action=ActionView&{tenant:string;scope:string;endpoint:string;source_rev:number}
export const projection='id,job,case_id AS "caseId",kind,target,message,digest,status,receipt,note,rev,expires,updated,report'
export const scope=(s:Context)=>'live-'+s.actor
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
async function deliver(pool:Pool,service:Connector,action:Action,method:'POST'|'GET'){
  // Only an explicit preview -> sending transition can reach POST. The
  // transaction is committed before I/O. A crash leaves a GET-only record.
  const result=await request(service,action,method)
  await tx(pool,async c=>{
    await setScope(c,action.tenant,action.scope)
    const pending=result.status==='unknown'||result.status==='pending'
    const saved=await c.query(`UPDATE bridge_out SET status=$1,receipt=$2,note=$3,
        next_at=CASE WHEN $4 THEN clock_timestamp()+interval '2 minutes' ELSE NULL END,
        updated=clock_timestamp(),rev=rev+1
      WHERE id=$5 AND rev=$6 AND status IN ('sending','unknown','pending')`,
      [result.status,result.receipt,result.note,pending,action.id,action.rev])
    if(saved.rowCount)await audit(c,action.id,(method==='GET'?'原号对账 · ':'提交 · ')+result.note)
  })
}
export async function transition(pool:Pool,s:Context,service:Connector|undefined,cmd:Command){
  const action=await scoped(pool,s,scope(s),async c=>{
    const {rows:[prior]}=await c.query<{job:string}>('SELECT job FROM bridge_out WHERE id=$1',[cmd.id])
    if(!prior)fail(404)
    const job=prior.job?await lock(c,prior.job):undefined
    const {rows:[item]}=await c.query<Action>('SELECT '+projection+',tenant,scope,endpoint,source_rev FROM bridge_out WHERE id=$1 FOR UPDATE',[cmd.id])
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
        next_at=clock_timestamp()+interval '30 seconds' WHERE id=$1 AND expires>clock_timestamp()`,[item.id])
      if(!updated.rowCount)fail(409,'预览已过期，请重新核对。')
      await audit(c,item.id,'本人已确认，登记唯一一次写请求')
    }else{
      if(!['unknown','pending'].includes(item.status)||job?.status==='paused')fail(409,'当前无需对账或职责已暂停。')
      await c.query("UPDATE bridge_out SET rev=rev+1,next_at=clock_timestamp()+interval '30 seconds' WHERE id=$1",[item.id])
      await audit(c,item.id,'本人要求按原动作号核对')
    }
    return {...item,rev:item.rev+1}
  })
  if(action==='expired-report')fail(409,'报告已修改、移除或不可用，请重新选取并预览。')
  if(action&&service)await deliver(pool,service,action,cmd.op==='approve'?'POST':'GET')
}
export function recover(pool:Pool,service:Connector){
  let closed=false,active:Promise<void>|undefined
  const reconcile=async(startup:boolean)=>{
    for(let i=0;!closed&&i<12;i++){
      const item=await tx(pool,async c=>{
        const {rows:[owner]}=await c.query<{id:string;tenant:string;scope:string}>(`
          SELECT b.id,b.tenant,b.scope FROM bridge_out b LEFT JOIN live_jobs j ON j.id=b.job
          WHERE b.next_at IS NOT NULL AND b.endpoint=$1 AND ($2 OR b.next_at<=clock_timestamp())
            AND b.scope=ANY($3::text[]) AND b.kind=ANY($4::text[])
            AND (j.body->>'status' NOT IN ('revoked','paused') OR (b.job IS NULL AND b.source_rev=0 AND b.report IS NOT NULL))
            AND b.status IN ('sending','unknown','pending') AND NOT b.id=ANY($5::uuid[])
            AND ($6::text IS NULL OR b.tenant=$6)
          ORDER BY b.next_at FOR UPDATE OF b SKIP LOCKED LIMIT 1`,
          [service.endpoint,startup,service.actors.map(a=>'live-'+a),service.kinds,seen,service.tenant??null])
        if(!owner)return
        await setScope(c,owner.tenant,owner.scope)
        const {rows:[item]}=await c.query<Action>(`UPDATE bridge_out SET rev=rev+1,next_at=clock_timestamp()+interval '30 seconds'
          WHERE id=$1 RETURNING `+projection+',tenant,scope,endpoint,source_rev',[owner.id])
        if(item)await audit(c,item.id,'后台按原动作号查询，不重新提交')
        return item
      })
      if(!item)return
      seen.push(item.id)
      await deliver(pool,service,item,'GET')
    }
  }
  const seen:string[]=[]
  const tick=(startup=false)=>{
    if(active||closed)return
    seen.length=0
    active=reconcile(startup).catch(()=>console.warn('[bridge] 本轮对账中断，稍后只读核对。')).finally(()=>{active=undefined})
  }
  tick(true)
  const timer=setInterval(tick,15000).unref()
  return async()=>{closed=true;clearInterval(timer);await active}
}
