import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {z} from 'zod'
import type {Pool} from 'pg'
import type {FastifyRequest} from 'fastify'
import type {LiveJob,LiveRun} from '../../shared/live.ts'
import {eventLabels,objectName,redact,type Incoming} from '../../shared/bridge.ts'
import {fail,setScope,tx,type Client} from '../store.ts'
import {audit,lock} from './store.ts'
import {sensitive} from '../chat/content.ts'
export const identifier=z.string().regex(objectName).refine(v=>redact(v)===v&&!sensitive(v))
const event=z.strictObject({target:identifier,event:z.string().regex(objectName),
  version:z.number().int().min(1).max(2147483647),state:z.enum(Object.keys(eventLabels) as (keyof typeof eventLabels)[])})
const hash=(secret:string)=>createHash('sha256').update(secret).digest('hex')
export async function issue(c:Client,id:string,rev:number,target:string){
  const job=await lock(c,id)
  if(job.rev!==rev||job.status==='paused')fail(409,'请核对最新职责及授权。')
  const secret=randomBytes(32).toString('base64url')
  const key=randomUUID()
  await c.query('UPDATE bridge_keys SET revoked=true WHERE job=$1 AND NOT revoked',[id])
  await c.query("INSERT INTO bridge_keys(id,tenant,scope,job,target,token,expires) VALUES($1,current_setting('nexus.tenant'),"+
    "current_setting('nexus.scope'),$2,$3,$4,clock_timestamp()+interval '7 days')",[key,id,target,hash(secret)])
  await audit(c,key,'签发七天回调令牌，原令牌失效')
  return {secret,id:key}
}
export async function revoke(c:Client,id:string){
  const {rows:[key]}=await c.query<{job:string}>('SELECT job FROM bridge_keys WHERE id=$1 AND NOT revoked',[id])
  if(!key)fail(404)
  await lock(c,key.job)
  await c.query('UPDATE bridge_keys SET revoked=true WHERE id=$1',[id])
  await audit(c,id,'已撤销回调令牌')
}
export async function acceptEvent(pool:Pool,req:FastifyRequest){
  if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip)||!['127.0.0.1','localhost'].includes(req.hostname)||
    req.headers.origin||req.headers.forwarded||req.headers['x-forwarded-for']||req.headers['x-forwarded-host'])fail(403)
  const secret=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
  if(!secret)fail(401,'需要有效的回调令牌。')
  const item=event.parse(req.body)
  const token=hash(secret)
  const outcome=await tx(pool,async c=>{
    const {rows:[owner]}=await c.query<{tenant:string;scope:string;job:string}>(
      'SELECT tenant,scope,job FROM bridge_keys WHERE token=$1 AND NOT revoked AND expires>clock_timestamp()',[token])
    if(!owner)fail(401,'回调令牌无效。')
    await setScope(c,owner.tenant,owner.scope)
    const job=await lock(c,owner.job)
    const {rows:[key]}=await c.query<{target:string}>(
      'SELECT target FROM bridge_keys WHERE token=$1 AND NOT revoked AND expires>clock_timestamp() FOR UPDATE',[token])
    if(!key||key.target!==item.target)fail(403,'回调对象未获授权。')
    if(job.status==='paused')fail(409,'接收已暂停。')
    const {target,version,state,event}=item
    const {rows}=await c.query<Incoming>(
      'SELECT event,version,state FROM bridge_events WHERE job=$1 AND target=$2 AND (event=$3 OR version=$4)',
      [job.id,target,event,version])
    if(rows.length){
      const same=rows.length===1&&rows[0].version===version&&rows[0].state===state&&rows[0].event===event
      await audit(c,event,same?'重复通知，未重复唤醒':'事件号或版本冲突，拒绝入队')
      return same?'duplicate':'conflict'
    }
    const stale=await c.query('SELECT 1 FROM bridge_events WHERE job=$1 AND target=$2 AND version>$3 LIMIT 1',[job.id,target,version])
    if(stale.rowCount){await audit(c,event,'忽略乱序旧版本');return 'stale'}
    await c.query('INSERT INTO bridge_events(tenant,scope,job,target,event,version,state,claimed_rev) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [owner.tenant,owner.scope,job.id,target,event,version,state,job.rev])
    if(job.status!=='running'&&job.status!=='queued'){
      job.status='queued'
      job.nextAt=new Date().toISOString()
      delete job.error
      job.rev++
      await c.query('UPDATE live_jobs SET body=$1,ready_at=$2 WHERE id=$3',[job,job.nextAt,job.id])
    }
    await audit(c,event,'已收取版本 '+version+'，安排职责复查')
    return 'accepted'
  })
  if(outcome==='conflict')fail(409,'事件号或版本发生冲突。')
  return {status:outcome}
}

// A receipt is evidence, never a command. Attach the validated signal after
// the investigation so it cannot be copied to an external search provider.
export async function finishBridgeEvents(c:Client,job:LiveJob,run?:LiveRun){
  if(!(await c.query("SELECT to_regclass('public.bridge_events') AS events")).rows[0]?.events)return false
  // The job lock serializes acceptance and delivery. Its revision, not the
  // wall clock, tells us whether any callback arrived during this run.
  // A token can be reissued for another target before the queue drains.
  const {rows}=await c.query<Incoming&{last_rev:number}>(`
    SELECT DISTINCT ON (target) event,version,target,state,max(claimed_rev) OVER () AS last_rev
    FROM bridge_events WHERE job=$1 AND NOT processed ORDER BY target,version DESC`,[job.id])
  if(!rows.length)return false
  if(rows[0].last_rev>=job.rev)return true
  if(!run)return false
  const result=await c.query('UPDATE bridge_events SET processed=true WHERE job=$1 AND NOT processed',[job.id])
  const findings=rows.map(item=>'企业系统报告 '+item.target+' '+eventLabels[item.state]+'（版本 '+item.version+'），请核对实际凭证。')
  run.trace.unshift('因企业回调提前复查，合并 '+result.rowCount+' 条通知，按业务编号分别取最新版本。')
  run.findings=findings.concat(run.findings)
  if(!run.signal&&!run.attention){
    const text=rows.length===1?findings[0]:'企业系统报告 '+rows.length+' 个业务对象有更新，请逐项核对实际凭证。'
    run.signal='bridge:'+hash(rows.map(item=>item.target+'|'+item.event).join(','))
    run.attention={at:run.at,text}
  }
  await audit(c,rows.map(item=>item.event),'调查已复查，业务结果仍需核实')
  return false
}
