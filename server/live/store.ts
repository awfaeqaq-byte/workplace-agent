import {isDeepStrictEqual} from 'node:util'
import {finishBridgeEvents} from '../bridge/events.ts'
import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {LiveCommand, LiveJob, LiveRun, LiveState} from '../../shared/live.ts'
import {nextPeriodAt} from '../../shared/live-calendar.ts'
import {decideCase,refreshPending,rememberFailure,rememberRun,setMemory,watchDeadline} from './notebook.ts'
import {type Client, type Context, fail, scoped, setScope, tx} from '../store.ts'
import {applyProof,retireProofs,reviseReview,type Captured} from './policy-proof.ts'
import {bidScope} from './bid.ts'
import {meetingClaim} from '../../shared/meeting-minutes.ts'
import {markConfirmedMeeting} from '../meetings/followup.ts'
import {bindWorkFile,pendingWorkFiles,saveGrant,sourceAuthority,workSnapshot,workVersion,type WorkGrant,type WorkSnapshot} from './work-files.ts'

// Live jobs use wall time. They never enter the sales simulator's clock or worker queue.
// ready_at is the next check for an idle job, the lease deadline for a running job,
// or NULL for a paused/revoked job. rev fences both user commands and late workers.
const scopeOf=(s:Context)=>'live-'+s.actor
export type Claim={tenant:string; scope:string; job:LiveJob; startedAt:number; fileChange?:boolean; work?:WorkSnapshot; grant?:WorkGrant}
export type Outcome={result:LiveRun}|{error:string}|{interrupted:true}

export async function initLiveStore(pool:Pool) {
  await tx(pool,async c=>{
    await c.query(`
      CREATE TABLE IF NOT EXISTS live_jobs (
        id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        scope text NOT NULL, ready_at timestamptz, body jsonb NOT NULL
      );
      CREATE INDEX IF NOT EXISTS live_owner ON live_jobs(tenant,scope);
      ALTER TABLE live_jobs ADD COLUMN IF NOT EXISTS work_binding jsonb;
      CREATE INDEX IF NOT EXISTS live_grants ON live_jobs(ready_at,id) WHERE work_binding IS NOT NULL;
      CREATE INDEX IF NOT EXISTS live_due ON live_jobs(ready_at) WHERE ready_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS live_files ON live_jobs(id)
        WHERE ready_at IS NOT NULL AND body @> '{"feed":true,"onFileChange":true}';
      ALTER TABLE live_jobs ENABLE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS live_owner ON live_jobs;
      CREATE POLICY live_owner ON live_jobs FOR ALL TO nexus_desk
        USING(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true))
        WITH CHECK(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true));
      GRANT SELECT,INSERT,UPDATE,DELETE ON live_jobs TO nexus_desk;
      CREATE TABLE IF NOT EXISTS live_creates (
        tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        scope text NOT NULL, request_id uuid NOT NULL, job uuid NOT NULL,
        fingerprint bytea, PRIMARY KEY(tenant,scope,request_id)
      );
      CREATE INDEX IF NOT EXISTS live_create_job ON live_creates(job);
      ALTER TABLE live_creates ENABLE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS live_create_owner ON live_creates;
      CREATE POLICY live_create_owner ON live_creates FOR ALL TO nexus_desk
        USING(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true))
        WITH CHECK(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true));
      GRANT SELECT,INSERT,UPDATE(fingerprint) ON live_creates TO nexus_desk;
    `)
  })
}

async function list(c:Client):Promise<LiveState> {
  const {rows}=await c.query<{body:LiveJob}>("SELECT body FROM live_jobs ORDER BY body->>'createdAt' DESC,id")
  return {jobs:rows.map(row=>row.body)}
}
// Query a receipt only within the authenticated role. A lookup cannot create a
// job, authorize a read, or bring a paused, revoked or removed job back to life.
export const readLive=(pool:Pool,s:Context,key?:string):Promise<LiveState>=>scoped(pool,s,scopeOf(s),async c=>{
  const state=await list(c)
  if(!key)return state
  const {rows}=await c.query<{job:string}>('SELECT job FROM live_creates WHERE request_id=$1 AND fingerprint IS NOT NULL',[key])
  const id=rows[0]?.job
  return id&&state.jobs.some(j=>j.id===id)?{...state,createdId:id,replayed:true}:state
})

// Clients may repeat a request after the server commits but before a reply
// arrives. The unique insert and the job creation share one transaction. Use
// PostgreSQL's JSONB text so object key order does not change the request.
async function claimCreate(c:Client,s:Context,cmd:Extract<LiveCommand,{op:'create'}>,id:string){
  const args=[s.tenant,scopeOf(s),cmd.key,cmd.input]
  const inserted=await c.query(
    'INSERT INTO live_creates(tenant,scope,request_id,fingerprint,job) VALUES($1,$2,$3,sha256(convert_to($4::jsonb::text,\'UTF8\')),$5) ON CONFLICT DO NOTHING',
    [...args,id])
  if(inserted.rowCount)return
  // This statement gets a fresh snapshot after waiting for a concurrent insert.
  const {rows}=await c.query<{job:string;matches:boolean|null}>(
    'SELECT job,fingerprint=sha256(convert_to($4::jsonb::text,\'UTF8\')) AS matches FROM live_creates WHERE tenant=$1 AND scope=$2 AND request_id=$3',args)
  const receipt=rows[0]
  if(!receipt||receipt.matches===null)fail(409,'原职责已删除，不会重复登记。')
  if(!receipt.matches)fail(409,'本次材料和原操作不一致，请核对已登记的职责。')
  const state=await list(c)
  if(!state.jobs.some(j=>j.id===receipt.job))fail(409,'原职责已删除，不会重复登记。')
  return {...state,createdId:receipt.job,replayed:true}
}

async function lockJob(c:Client,id:string):Promise<LiveJob|undefined> {
  const {rows}=await c.query<{body:LiveJob}>('SELECT body FROM live_jobs WHERE id=$1 FOR UPDATE',[id])
  return rows[0]?.body
}
async function write(c:Client,job:LiveJob,readyAt=job.nextAt) {
  job.rev++
  // JSONB rejects isolated surrogates and NUL, including those originating
  // from a malformed remote document or a truncated model response.
  const body=JSON.stringify(job,(_,v)=>typeof v==='string'?v.toWellFormed().replaceAll('\0',''):v)
  await c.query('UPDATE live_jobs SET body=$1,ready_at=$2 WHERE id=$3',[body,readyAt,job.id])
}
function queue(job:LiveJob) {
  delete job.fileCheckAt
  job.status='queued'
  job.nextAt=new Date().toISOString()
  delete job.error
}

// The source revision advances on every scheduled check. Editing its actual
// scope, in contrast, must fence even an answer that has not yet been sent.
async function invalidateReplies(c:Client,id:string){
  if(!(await c.query("SELECT to_regclass('public.live_handoffs') AS table_id")).rows[0].table_id)return
  await c.query(`UPDATE live_handoffs SET review='{"state":"stale"}',review_token=NULL,review_until=NULL
    WHERE job=$1 AND 'live-'||sender=current_setting('nexus.scope') AND review IS NOT NULL
    AND status IN ('preview','pending','accepted','answered') AND expires>clock_timestamp()`,[id])
}

// The review worker has already locked the current source and its still-valid
// replies. Never copy a reply to a run or reschedule a regular check here.
export async function saveReplyRun(c:Client,job:LiveJob,run:LiveRun,scheduled:Date){
  if(job.sourceEpoch)run.sourceEpoch=job.sourceEpoch
  run.trace.unshift('收到岗位答复，已复算本岗资料。核查意见仅在有效工单内展示，未联网、未调用模型。')
  if(job.approved!==run.tool?.version)delete job.approved
  rememberRun(job,run)
  job.runs=[run,...job.runs.slice(0,9)]
  job.status='active'
  delete job.error
  await write(c,job,scheduled.toISOString())
}

export async function applyLive(pool:Pool,s:Context,cmd:LiveCommand,capture?:Captured):Promise<LiveState>{
  return scoped(pool,s,scopeOf(s),async c=>{
    if(cmd.op==='create'){
      const now=new Date().toISOString()
      const job:LiveJob={...cmd.input,id:randomUUID(),rev:1,status:'queued',createdAt:now,nextAt:now,runs:[]}
      if(!job.reviewAt)delete job.reviewAt
      if(cmd.key){
        const existing=await claimCreate(c,s,cmd,job.id)
        if(existing)return existing
      }
      // Two reviewers can independently confirm the same private draft in
      // different tabs. Check after idempotent retries, under the owner RLS.
      const claim=meetingClaim(job.notes)
      if(claim){
        const {room,anchor,evidence}=claim
        await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[JSON.stringify([s.tenant,scopeOf(s),room])])
        const {rows}=await c.query<{id:string;notes:string;status:string}>(`
          SELECT id,body->>'notes' notes,body->>'status' status FROM live_jobs
          WHERE body->>'status'<>'revoked' AND (body->>'notes' LIKE $1 OR body->>'notes' LIKE $2)
        `,['会议跟进 '+room+'/%','会议核查 '+room+'/%'])
        for(const old of rows){
          const found=meetingClaim(old.notes,old.id)
          // A paused older promise can be replaced after a real correction.
          if(found?.room===room&&found.anchor===anchor&&(old.status!=='paused'||found.evidence===evidence))
            fail(409,'这条会议原话已有跟进。请回到会议纪要核对原职责和最新状态。')
        }
      }
      markConfirmedMeeting(s,job,cmd.key)
      await c.query('INSERT INTO live_jobs(id,tenant,scope,ready_at,body) VALUES($1,$2,$3,$4,$5)',
        [job.id,s.tenant,scopeOf(s),now,job])
      if(job.workFile)await saveGrant(c,job.id,await bindWorkFile(c,s,job.workFile))
      const state=await list(c)
      return cmd.key?{...state,createdId:job.id,replayed:false}:state
    }
    const job=await lockJob(c,cmd.id)
    if(!job)fail(404)
    if(job.rev!==cmd.rev)fail(409,'任务状态已更新，请查看最新记录后再操作。')
    if(cmd.op==='delete'){
      // Keep only the spent operation number. An old retry cannot reauthorize
      // this deleted job and the request fingerprint is no longer retained.
      await c.query('UPDATE live_creates SET fingerprint=NULL WHERE job=$1',[job.id])
      await c.query('DELETE FROM live_jobs WHERE id=$1',[job.id])
      return list(c)
    }
    if(job.status==='revoked')fail(409,'已撤销的任务不能恢复，请重新创建。')
    switch(cmd.op){
      case 'policyProof':
        applyProof(job,cmd.entry,s.actor,capture)
        break
      case 'policyReview': {
        const p=job.runs[0]?.policy
        if(job.status!=='active'||!job.policy||!p||p.version!==cmd.entry.version||!p.clauses.some(c=>c.id===cmd.entry.clause))
          fail(409,'当前核查版本或条款已变化，请刷新后重新核对。')
        const at=new Date().toISOString()
        reviseReview(job,cmd.entry.clause,at)
        job.policyReviews=[{...cmd.entry,at},...(job.policyReviews??[]).slice(0,119)]
        break
      }
      case 'remember':
        if(job.status==='running'||job.status==='queued')fail(409,'请等待本轮检查结束。')
        if((job.book?.pinned??'')!==cmd.note)await invalidateReplies(c,job.id)
        setMemory(job,cmd.note)
        if(job.status!=='paused')queue(job)
        break
      case 'case':
        if(job.status==='running'||job.status==='queued')fail(409,'请等待本轮检查结束。')
        decideCase(job,cmd)
        if(job.nextAt){
          // nextAt may already be shortened by the deadline being changed.
          // Older jobs predate periodAt; recover the cycle from their last run.
          const cycle=job.periodAt?Date.parse(job.periodAt):job.runs[0]?
            nextPeriodAt(job,Date.parse(job.runs[0].at)):Date.parse(job.nextAt)
          job.nextAt=new Date(watchDeadline(job,cycle)).toISOString()
        }
        break
      case 'update': {
        const input=cmd.input
        let changedFile=false
        if(input.workFile||job.workFile){
          const before=job.workFile?(await c.query<{work_binding:WorkGrant|null}>('SELECT work_binding FROM live_jobs WHERE id=$1',[job.id])).rows[0].work_binding:null
          const after=input.workFile?await bindWorkFile(c,s,input.workFile):null
          // A new version of the same file is comparable. A new file, even
          // with an identical name, starts a new baseline and keeps history.
          changedFile=!before||!after||before.bindingId!==after.bindingId
          if(changedFile)job.sourceEpoch=randomUUID()
          await saveGrant(c,job.id,after)
        }
        if(job.bid&&(!input.bid||bidScope(input.bid)!==bidScope(job.bid)))fail(409,'投标核查绑定原项目、标段和主体。其他对象请单独建立职责。')
        const changedResearch=!isDeepStrictEqual(job.research,input.research)||!isDeepStrictEqual(job.policy,input.policy)||!isDeepStrictEqual(job.crm,input.crm)||!isDeepStrictEqual(job.bid,input.bid)
        const changedSource=changedResearch||changedFile||!!job.feed!==!!input.feed||!!job.notes!==!!input.notes||JSON.stringify(job.urls)!==JSON.stringify(input.urls)
        if(changedSource||job.goal!==input.goal||job.notes!==input.notes||job.query!==input.query||!!job.onSignal!==!!input.onSignal)
          await invalidateReplies(c,job.id)
        if(changedSource||job.goal!==input.goal||job.notes!==input.notes)retireProofs(job,new Date().toISOString(),'职责、资料或来源已调整，需重新验收。')
        if(job.book&&(job.goal!==input.goal||changedSource)){
          delete job.book.samples
          delete job.book.lastSignal
        }
        if(changedResearch||changedFile||job.goal!==input.goal||!!job.onSignal!==!!input.onSignal||job.query!==input.query||!!job.notes!==!!input.notes||!!job.feed!==!!input.feed||
          JSON.stringify(job.urls)!==JSON.stringify(input.urls))
          delete job.approved
        // The editor submits the whole input. Omission must not leave an
        // earlier file permission or a one-time reminder active.
        if(input.reviewAt!==job.reviewAt){
          delete job.reviewedAt
          refreshPending(job)
        }
        if(!isDeepStrictEqual(job.calendar,input.calendar)||job.everyMinutes!==input.everyMinutes)delete job.periodAt
        Object.assign(job,input)
        if(!input.calendar)delete job.calendar
        if(!input.workFile)delete job.workFile
        if(job.bindingLost){delete job.bindingLost;delete job.bindingLostAt;delete job.error}
        if(!input.crm)delete job.crm
        if(!input.policy)delete job.policy
        if(!input.reviewAt)delete job.reviewAt
        if(input.feed===undefined)delete job.feed
        if(input.onFileChange===undefined)delete job.onFileChange
        delete job.fileCheckAt
        if(input.onSignal===undefined)delete job.onSignal
        if(!input.research)delete job.research
        if(job.status!=='paused')queue(job)
        break
      }
      case 'pause':
      case 'revoke':
        delete job.fileCheckAt
        job.status=cmd.op==='pause'?'paused':'revoked'
        job.nextAt=null
        delete job.error
        if(cmd.op==='revoke'){
          if(job.workFile)await saveGrant(c,job.id,null)
          delete job.bindingLost
          delete job.bindingLostAt
          retireProofs(job,new Date().toISOString(),'本职责已撤销。')
          delete job.approved
          delete job.research
          delete job.pendingDue
          delete job.periodAt
        }
        break
      case 'resume':
        if(job.status!=='paused')fail(409,'只能恢复暂停中的任务。')
        if(job.workFile){
          const grant=(await c.query<{work_binding:WorkGrant|null}>('SELECT work_binding FROM live_jobs WHERE id=$1',[job.id])).rows[0].work_binding
          if(!grant||grant.owner.rev!==s.rev||grant.owner.device!==s.device||grant.owner.tenant!==s.tenant||
              grant.owner.actor!==s.actor||!await workVersion(c,job.workFile,grant))
            fail(409,'原文件或授权已失效，请编辑职责，重新选择工作文件并确认授权。')
        }
        queue(job)
        break
      case 'run':
        if(job.status!=='active'&&job.status!=='failed')fail(409,'正在调查或已暂停，请核对当前状态。')
        queue(job)
        break
      case 'approve': {
        const version=job.runs[0]?.tool?.version
        if(job.status!=='active'||!version)fail(409,'请先检查最新一轮的工具。')
        if(job.approved===version)fail(409,'该版本已获准复用。')
        job.approved=version
        queue(job)
        break
      }
    }
    await write(c,job)
    return list(c)
  })
}

// The sampler never enumerates directories or receives job contents.
export async function monitoredFiles(pool:Pool){
  const {rows}=await pool.query<{id:string}>(`SELECT id FROM live_jobs
    WHERE ready_at IS NOT NULL AND body @> '{"feed":true,"onFileChange":true}'`)
  return rows.map(r=>r.id)
}

async function stopLostSource(c:Client,job:LiveJob){
  job.status='paused'
  job.bindingLost=true
  job.bindingLostAt=new Date().toISOString()
  job.nextAt=null
  job.error='工作文件已移除、内容不可用或原授权已失效。请编辑职责并重新选择文件。'
  delete job.fileCheckAt
  delete job.approved
  retireProofs(job,new Date().toISOString(),'文件来源已失效，需重新核对。')
  await invalidateReplies(c,job.id)
  await saveGrant(c,job.id,null)
  await write(c,job)
}
type WorkKey={tenant:string;scope:string;work_binding:WorkGrant|null}
// Unlike an OS file, the workbench file has a stable row identity. Recheck
// the binding under lock so a late sampler cannot resume a cancelled duty.
export async function refreshWorkFiles(pool:Pool){
  let changed=0
  for(const {id} of await pendingWorkFiles(pool)){
    const woke=await tx(pool,async c=>{
      const {rows:[key]}=await c.query<WorkKey>(
        'SELECT tenant,scope,work_binding FROM live_jobs WHERE id=$1 AND work_binding IS NOT NULL FOR UPDATE SKIP LOCKED',[id])
      if(!key?.work_binding)return false
      const grant=key.work_binding
      const authority=await sourceAuthority(c,key.tenant,key.scope,grant)
      await setScope(c,key.tenant,key.scope)
      const job=await lockJob(c,id)
      if(!job?.workFile||job.status==='revoked')return false
      const version=authority&&await workVersion(c,job.workFile,grant)
      if(!version){await stopLostSource(c,job);return true}
      if(version===grant.seen||!job.onFileChange||job.fileCheckAt||!['active','failed'].includes(job.status))return false
      const cooldown=job.lastFileCheckAt?Date.parse(job.lastFileCheckAt)+10_000:0
      job.fileCheckAt=new Date(Math.max(Date.now(),cooldown)).toISOString()
      if(!job.nextAt||job.fileCheckAt<job.nextAt)job.nextAt=job.fileCheckAt
      await write(c,job)
      return true
    })
    if(woke)changed++
  }
  return changed
}

// A changed file stamp is only a hint. Resolve the owner, lock the visible row,
// then re-check the explicit opt-in. File data is read by the normal worker.
// Repeated events share one pending check. Never shorten a running lease.
export async function wakeForFile(pool:Pool,id:string,now=Date.now(),firstSeenChange?:number){
  return tx(pool,async c=>{
    const {rows:[key]}=await c.query<{tenant:string;scope:string}>(
      'SELECT tenant,scope FROM live_jobs WHERE id=$1 AND ready_at IS NOT NULL FOR UPDATE',[id])
    if(!key)return false
    await setScope(c,key.tenant,key.scope)
    const job=await lockJob(c,id)
    if(!job?.feed||!job.onFileChange||!['active','failed','running'].includes(job.status)||job.fileCheckAt)return false
    if(firstSeenChange&&job.lastFileCheckAt&&firstSeenChange<=Date.parse(job.lastFileCheckAt))return false
    const cooldown=job.lastFileCheckAt?Date.parse(job.lastFileCheckAt)+10000:0
    const at=new Date(Math.max(now,cooldown)).toISOString()
    if(job.status==='running'){
      // Keep a dirty flag without changing the fence for the ongoing run.
      await c.query("UPDATE live_jobs SET body=jsonb_set(body,'{fileCheckAt}',to_jsonb($1::text)) WHERE id=$2",[at,id])
    }else{
      // Keep a later file wake even when a nearer case is still open.
      // If that case closes early, watchDeadline must be able to restore it.
      job.fileCheckAt=at
      if(!job.nextAt||Date.parse(at)<Date.parse(job.nextAt))job.nextAt=at
      await write(c,job)
    }
    return true
  })
}

// Unscoped lookups read only owner keys and due time, never business content.
// A slow investigation holds no connection or row lock while it reads its sources.
export async function claimLive(pool:Pool,leaseMs:number):Promise<Claim|null>{
  return tx(pool,async c=>{
    const {rows:[key]}=await c.query<WorkKey&{id:string}>(`
      SELECT id,tenant,scope,work_binding FROM live_jobs WHERE ready_at<=clock_timestamp()
      ORDER BY ready_at,id FOR UPDATE SKIP LOCKED LIMIT 1`)
    if(!key)return null
    const grant=key.work_binding
    const granted=grant&&await sourceAuthority(c,key.tenant,key.scope,grant)
    await setScope(c,key.tenant,key.scope)
    const job=await lockJob(c,key.id)
    if(!job||job.status==='paused'||job.status==='revoked')return null
    const work=job.workFile&&granted&&grant?await workSnapshot(c,job.workFile,grant):undefined
    if(job.workFile&&!work){await stopLostSource(c,job);return null}
    if(grant&&work&&grant.seen!==work.version){
      grant.seen=work.version
      await saveGrant(c,job.id,grant)
    }
    job.status='running'
    job.nextAt=null
    const startedAt=Date.now()
    const fileChange=!!job.fileCheckAt
    delete job.fileCheckAt
    if(job.onFileChange&&(job.feed||work))job.lastFileCheckAt=new Date(startedAt).toISOString()
    await write(c,job,new Date(startedAt+leaseMs).toISOString())
    return {tenant:key.tenant,scope:key.scope,job,startedAt,fileChange,...work&&grant?{work,grant}:{}}
  })
}

export async function renewLive(pool:Pool,claim:Claim,leaseMs:number):Promise<boolean>{
  return tx(pool,async c=>{
    if(claim.grant&&!await sourceAuthority(c,claim.tenant,claim.scope,claim.grant))return false
    await setScope(c,claim.tenant,claim.scope)
    const ack=await c.query(`UPDATE live_jobs SET ready_at=clock_timestamp()+$1::int*interval '1 millisecond'
      WHERE id=$2 AND body->>'rev'=$3 AND body->>'status'='running' AND ready_at>clock_timestamp()`,
      [leaseMs,claim.job.id,String(claim.job.rev)])
    return ack.rowCount===1
  })
}

export async function finishLive(pool:Pool,claim:Claim,outcome:Outcome):Promise<boolean>{
  return tx(pool,async c=>{
    const granted=claim.grant&&await sourceAuthority(c,claim.tenant,claim.scope,claim.grant)
    await setScope(c,claim.tenant,claim.scope)
    const {rows:[current]}=await c.query<{body:LiveJob}>(`
      SELECT body FROM live_jobs WHERE id=$1 AND ready_at>clock_timestamp() FOR UPDATE`,[claim.job.id])
    const job=current?.body
    if(!job||job.status!=='running'||job.rev!==claim.job.rev)return false
    if(job.workFile){
      const latest=granted&&claim.grant&&await workVersion(c,job.workFile,claim.grant)
      if(!latest||!claim.work){await stopLostSource(c,job);return false}
      if(latest!==claim.work.version){
        // A new version won the race. Never file or alert on a stale report.
        const now=Date.now()
        const at=job.onFileChange?Math.max(now,claim.startedAt+10000):nextPeriodAt(job,now)
        job.status=job.onFileChange?'queued':'failed'
        job.nextAt=new Date(watchDeadline(job,at)).toISOString()
        if(job.onFileChange)job.fileCheckAt=job.nextAt
        else job.error='核对期间文件有更新，本轮未保留。可立即复查最新版本。'
        await write(c,job)
        return false
      }
      if('result' in outcome)outcome.result.workVersion=latest
    }
    if('interrupted' in outcome){
      queue(job)
    }else{
      const bridgePending=await finishBridgeEvents(c,job,'result' in outcome?outcome.result:undefined)
      if('result' in outcome){
        const run=outcome.result
        if(job.sourceEpoch)run.sourceEpoch=job.sourceEpoch
        if(claim.fileChange)run.trace.unshift(job.workFile?'工作文件有更新，已合并变更并提前复查。':'发现专属 CSV 文件变更，已合并重复事件并提前复查。')
        if(job.approved!==run.tool?.version)delete job.approved
        rememberRun(job,run)
        job.runs=[run,...job.runs.slice(0,9)]
        job.status='active'
        delete job.error
      }else{
        job.status='failed'
        retireProofs(job,new Date().toISOString(),'资料读取失败，需重新验收。')
        job.error=outcome.error
        rememberFailure(job,claim.startedAt)
      }
      // Coalesce missed intervals after sleep. If the reminder became due
      // during this run, retry immediately once, including on read failure.
      const now=Date.now()
      // A calendar schedule keeps its local wall time, even after an early
      // file event or a late wake. Fixed intervals start at completion.
      const cycle=nextPeriodAt(job,now)
      job.periodAt=new Date(cycle).toISOString()
      const deadline=bridgePending?now:watchDeadline(job,cycle,claim.startedAt)
      job.nextAt=new Date(Math.max(now,deadline)).toISOString()
    }
    await write(c,job)
    return true
  })
}


// The other screens need change stamps only, never full evidence.
export const liveBadges=(pool:Pool,s:Context)=>scoped(pool,s,scopeOf(s),async c=>{
  const result=await c.query<{id:string;at:string}>(`
    SELECT id, CASE WHEN body->>'status'='paused' THEN coalesce(body->>'bindingLostAt',body->>'createdAt')
      ELSE coalesce(body #>> '{pendingDue,at}',body #>> '{runs,0,attention,at}') END AS at FROM live_jobs
    WHERE (body->>'status' IN ('active','running','queued','failed') AND body #>> '{pendingDue,at}' IS NOT NULL)
       OR (body->>'status'='paused' AND body->>'bindingLost'='true')
       OR (body->>'status' IN ('active','running','queued') AND body #>> '{runs,0,attention,at}' IS NOT NULL)`)
  return result.rows
})
