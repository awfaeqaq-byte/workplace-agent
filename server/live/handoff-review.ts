import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {correspondents,type Ticket,type ReplyReview,type replyChecks} from '../../shared/handoff.ts'
import {teamRoles} from '../../shared/team.ts'
import type {LiveJob,LiveRun} from '../../shared/live.ts'
import {setScope,tx,type Client} from '../store.ts'
import {localReplySource,recheckLocalSource} from './investigate.ts'
import {saveReplyRun} from './store.ts'
import {feedIsCurrent} from './feed.ts'
import {saveGrant,sourceAuthority,workSnapshot,workVersion,type WorkGrant,type WorkSnapshot} from './work-files.ts'

type Key={tenant:string;scope:string;id:string}
type Participant=Pick<Ticket,'sender'|'recipient'>
type Pending=Participant&{id:string}
type Batch=Key&{job:LiveJob;token:string;mode:'local'|'snapshot'|'merged';grant?:WorkGrant;work?:WorkSnapshot}
type Reply=Participant&Pick<Ticket,'id'|'rev'|'question'|'excerpt'|'reply'>&{deadline:string}

// Scope the qualification to the same clause as the approval or signature.
// “无需另签” is not a missing signature, nor is it evidence of an approval.
const approval=/书面(?:确认|同意|许可)|签字|签章|签署|补签|签批|盖章|批准|审批|授权|批复|获批|批下来|(?:没|未|待)(?:批|签)/
const required=/需(?!求)|仍要|还得|还要|还差|必须|待(?:签|批|双|书)|有待|等待|等(?:对方|客户|双方|法务|主管|领导|签|批)/
const unconfirmed=/未|还没|没有|没(?:签|批)|还在走|不(?:代表|意味|构成|等于|算)|(?:不能|不得)视为/
const waived=/(?:无[需须]|不(?:再)?(?:需|必|用|要求))|(?:并非|不是)(?:尚|还|暂|仍)?(?:未|没)/

// Rules select a verification question, not an action. Return a bounded code
// tied to the ticket, never an extracted sentence, amount, identity or URL.
export function replyCheck(source:string,question:string,reply:string):keyof typeof replyChecks{
  const context=source+'\n'+question
  const discussion=context+'\n'+reply
  if(/分批|分次/.test(discussion)&&/交期|交货|交付|延期|延至|改期/.test(discussion))return 'delivery'
  if(/账期|授信|付款期限|应收/.test(context)){
    const days=(s:string)=>new Set([...s.matchAll(/(?<![\d.])(\d{1,4})\s*天/g)].map(m=>Number(m[1])))
    const before=days(source),after=days(reply)
    if(before.size===1&&after.size===1&&![...after].some(n=>before.has(n)))return 'credit'
  }
  const clauses=reply.split(/[。！？；，,;\n]|但(?:是)?|不过|然而/).filter(part=>!waived.test(part))
  if(clauses.some(part=>approval.test(part)&&(required.test(part)||unconfirmed.test(part))))return 'authorization'
  if(clauses.some(part=>/暂不|尚未|未确认|待核|待补|缺少|无法确认|不能确认|需补/.test(part)))return 'missing'
  const price=/报价|有效期|(?:维保|安装)(?:费|成本|价)|含.{0,6}(?:安装|维保)/
  if(/换新|新机|设备|机械臂/.test(context)&&price.test(question+reply))return 'quote'
  return 'verify'
}

// Recognise explicit identifiers only. A day count or price is not a key.
// A positive match is never proof that a person approved or completed a task.
function documents(text:string){
  const refs=new Map<string,Set<string>>()
  const pattern=/(合同|订单|工单|项目|标段)\s*(编号|编码|号|ID)?\s*[:：#]?\s*([A-Z0-9][A-Z0-9_-]{1,31})(?![A-Z0-9_-])/gi
  for(const [,kind,label,code] of text.matchAll(pattern)){
    if(!/\d/.test(code)||!label&&!/[a-z]/i.test(code))continue
    const ids=refs.get(kind)??new Set<string>()
    ids.add(code.toUpperCase())
    refs.set(kind,ids)
  }
  return refs
}
function mismatched(source:string,t:Reply){
  const received=documents(t.reply),asked=documents(t.question)
  if(!received.size&&!asked.size)return false
  // A short approved excerpt may omit a contract ID still present in the
  // owner's records. Check it privately, never add it to the shared text.
  const excerpt=documents(t.excerpt),original=documents(source)
  const disjoint=(a?:Set<string>,b?:Set<string>)=>a&&b&&![...a].some(code=>b.has(code))
  for(const kind of new Set([...received.keys(),...asked.keys()])){
    const known=excerpt.get(kind)??original.get(kind)
    const question=asked.get(kind),reply=received.get(kind)
    if(disjoint(known,question)||disjoint(known,reply)||disjoint(question,reply))return true
  }
  return false
}

// A local session can change the actor while the original role keeps working.
// A real team needs a current device at both ends. Resolve only role validity
// under the identity service, then use RLS for every business read and write.
async function authorize(c:Client,key:Key){
  const expires=new Map<string,number>()
  const team=key.tenant.startsWith('team-')
  if(team){
    await c.query('SELECT tenant FROM team_spaces WHERE tenant=$1 FOR SHARE',[key.tenant])
    const {rows}=await c.query<{actor:string;expires_at:Date}>(`SELECT actor,expires_at FROM team_devices
      WHERE tenant=$1 AND ended_at IS NULL AND expires_at>clock_timestamp() FOR SHARE`,[key.tenant])
    for(const d of rows)expires.set(d.actor,Math.max(expires.get(d.actor)??0,d.expires_at.getTime()))
  }
  await setScope(c,key.tenant,key.scope)
  return ():string[]=>team?teamRoles.filter(a=>(expires.get(a)??0)>Date.now()):correspondents
}

// One reply and its pending marker commit together. The periodic worker only
// looks up owner keys before RLS. Failed reads wait for a fresh successful
// regular check, rather than retrying every second. An abandoned lease expires.
const due=`h.status='answered' AND h.expires>clock_timestamp()
  AND h.review->>'state' IN ('pending','checking','failed')
  AND (h.review->>'state'='pending'
    OR (h.review->>'state'='checking' AND h.review_until<=clock_timestamp())
    OR (h.review->>'state'='failed' AND j.body->>'status'='active'
      AND j.body#>>'{runs,0,at}'>h.review->>'at'))`
const free=`NOT EXISTS (SELECT 1 FROM live_handoffs b WHERE b.job=j.id AND b.tenant=j.tenant
  AND b.review_until>clock_timestamp() AND b.status='answered' AND b.expires>clock_timestamp())`

async function eligible(c:Client,rows:Pending[],valid:string[]){
  const active=rows.filter(t=>valid.includes(t.sender)&&valid.includes(t.recipient))
  if(active.length!==rows.length)await c.query(`UPDATE live_handoffs SET review='{"state":"blocked"}',
    review_token=NULL,review_until=NULL WHERE id=ANY($1::uuid[])`,[rows.filter(r=>!active.includes(r)).map(r=>r.id)])
  return active
}

// A busy source or ticket yields just its job ID. Another attempt can then
// select a different source in a fresh transaction and under its own RLS.
async function claim(c:Client,skip:string[]):Promise<Batch|string|undefined>{
  const {rows:[key]}=await c.query<Key&{rev:string;bound:boolean;grant:WorkGrant|null}>(`
    SELECT j.id,j.tenant,j.scope,j.body->>'rev' rev,j.body ? 'workFile' bound,j.work_binding AS grant
    FROM live_handoffs h JOIN live_jobs j
    ON h.job=j.id AND h.tenant=j.tenant AND 'live-'||h.sender=j.scope
    WHERE ${due} AND ${free} AND j.ready_at>clock_timestamp() AND j.body->>'status' IN ('active','failed')
    AND NOT (j.id=ANY($1::uuid[])) ORDER BY h.updated,h.id LIMIT 1`,[skip])
  if(!key)return
  const access=key.bound?await sourceAuthority(c,key.tenant,key.scope,key.grant):undefined
  const grant=access?.grant
  const roles=await authorize(c,key)
  // Lock source before ticket, the same order as scope edits and revocation.
  const locked=await c.query(`SELECT id FROM live_jobs WHERE id=$1
    AND ready_at>clock_timestamp() AND body->>'status' IN ('active','failed') AND body->>'rev'=$2 FOR UPDATE SKIP LOCKED`,[key.id,key.rev])
  if(!locked.rowCount)return key.id
  const {rows}=await c.query<Pending>(`SELECT h.id,h.sender,h.recipient
    FROM live_handoffs h JOIN live_jobs j ON h.job=j.id AND h.tenant=j.tenant AND 'live-'||h.sender=j.scope
    WHERE h.job=$1 AND ${due} AND ${free} ORDER BY h.updated,h.id LIMIT 64 FOR UPDATE OF h SKIP LOCKED`,[key.id])
  const active=await eligible(c,rows,key.bound&&!grant?[]:roles())
  if(!active.length)return key.id
  const {rows:[{body:job}]}=await c.query<{body:LiveJob}>('SELECT body FROM live_jobs WHERE id=$1',[key.id])
  const local=localReplySource(job)
  const work=local&&job.workFile&&access?await workSnapshot(c,job.workFile,access):undefined
  // A file writer may have delayed us. Start the lease only when the source
  // is ready and at least one live, authorized ticket still needs a check.
  const candidates=work?await eligible(c,active,roles()):active
  const token=randomUUID()
  const {rows:claimed}=await c.query<{updated:Date}>(`UPDATE live_handoffs SET review='{"state":"checking"}',review_token=$1,
    review_until=clock_timestamp()+interval '30 seconds' WHERE id=ANY($2::uuid[]) AND expires>clock_timestamp()
    AND EXISTS(SELECT 1 FROM live_jobs WHERE id=$3 AND ready_at>clock_timestamp()) RETURNING updated`,
    [token,candidates.map(t=>t.id),key.id])
  if(!claimed.length)return key.id
  // A scheduled/manual run started after every reply can serve both purposes.
  const checked=job.status==='active'&&Date.parse(job.runs[0]?.at)>Math.max(...claimed.map(t=>t.updated.getTime()))
    &&(!job.workFile||!!work&&job.runs[0].workVersion===work.version)
  return {...key,job,token,grant,work,mode:checked?'merged':local?'local':'snapshot'}
}

async function finish(c:Client,batch:Batch,run:LiveRun|undefined,signal:AbortSignal){
  const {id,token,mode}=batch
  const access=await sourceAuthority(c,batch.tenant,batch.scope,batch.grant)
  const roles=await authorize(c,batch)
  const {rows:[current]}=await c.query<{body:LiveJob;idle:boolean;scheduled:Date;deadline:string}>(`
    WITH held AS MATERIALIZED (SELECT body,ready_at FROM live_jobs WHERE id=$1 FOR UPDATE)
    SELECT body,ready_at>clock_timestamp() AS idle,ready_at AS scheduled,ready_at::text AS deadline FROM held`,[id])
  const job=current?.body
  const release=()=>c.query(`UPDATE live_handoffs SET review=CASE
    WHEN sender=ANY($3::text[]) AND recipient=ANY($3::text[]) AND $4::timestamptz>clock_timestamp()
    THEN '{"state":"pending"}'::jsonb ELSE '{"state":"blocked"}'::jsonb END,review_token=NULL,review_until=NULL
    WHERE job=$1 AND review_token=$2 AND status='answered'`,[id,token,roles(),access?.deadline??'infinity'])
  if(signal.aborted||!current?.idle||!job||job.rev!==batch.job.rev||!['active','failed'].includes(job.status)){
    // Never write through a pause, revision change or deadline collision.
    // A scope edit already removed the lease; a routine collision can merge.
    await release()
    return
  }
  if(job.workFile){
    const latest=access&&await workVersion(c,job.workFile,access)
    const checked=mode==='local'?batch.work?.version:job.runs[0]?.workVersion
    if(!latest||checked!==latest){
      await c.query(`UPDATE live_handoffs SET review=$3,review_token=NULL,review_until=NULL
        WHERE job=$1 AND review_token=$2 AND status='answered'`,[id,token,{state:latest?'stale':'blocked'}])
      return
    }
    if(run)run.workVersion=latest
  }
  // Drop a lapsed grant before selecting the reply body. A device can
  // disappear while a CSV is being read without locking the whole team.
  await c.query(`UPDATE live_handoffs SET review='{"state":"blocked"}',review_token=NULL,review_until=NULL
    WHERE job=$1 AND review_token=$2 AND NOT(sender=ANY($3::text[]) AND recipient=ANY($3::text[]))`,
    [id,token,roles()])
  const {rows}=await c.query<Reply>(`SELECT id,rev,sender,recipient,question,excerpt,reply,
      least(expires,review_until)::text AS deadline FROM live_handoffs
    WHERE job=$1 AND review_token=$2 AND 'live-'||sender=current_setting('nexus.scope')
      AND status='answered' AND expires>clock_timestamp() AND review_until>clock_timestamp()
    ORDER BY id FOR UPDATE`,[id,token])
  const evidence=run??(job.status==='active'&&mode!=='local'?job.runs[0]:undefined)
  const at=new Date().toISOString()
  const deadlines=[current.deadline,access?.deadline??'infinity']
  const parties=new Set<string>()
  let applied=false
  // A regular check can fall due during a ticket lock or even halfway through
  // this batch. Keep all its review links, file version and source run atomic.
  await c.query('SAVEPOINT review_batch')
  for(const t of rows){
    let review:ReplyReview
    const valid=roles()
    if(!valid.includes(t.sender)||!valid.includes(t.recipient))review={state:'blocked'}
    else if(!evidence)review={state:'failed',at}
    else{
      const source=[job.notes,...evidence.evidence.map(e=>e.excerpt)].find(s=>s&&s.includes(t.excerpt))??''
      if(t.excerpt&&!source)review={state:'stale'}
      else if(mismatched(job.goal+'\n'+source,t))review={state:'mismatch'}
      else review={state:'done',mode,at,runAt:evidence.at,check:replyCheck(job.goal+'\n'+(t.excerpt||source),t.question,t.reply)}
    }
    const saved=await c.query(`UPDATE live_handoffs SET review=$1,review_token=NULL,review_until=NULL
      WHERE id=$2 AND rev=$3 AND review_token=$4 AND status='answered'
        AND review_until>clock_timestamp() AND expires>clock_timestamp()`,[review,t.id,t.rev,token])
    if(saved.rowCount&&review.state!=='blocked'){
      deadlines.push(t.deadline)
      parties.add(t.sender).add(t.recipient)
      if(review.state==='done')applied=true
    }
  }
  if(applied&&run){
    if(run.workVersion&&batch.grant)await saveGrant(c,id,{...batch.grant,seen:run.workVersion})
    await saveReplyRun(c,job,run,current.scheduled)
  }
  const fileChanged=applied&&job.feed&&(!evidence?.feedVersion||!await feedIsCurrent(job.id,evidence.feedVersion))
  const valid=roles()
  const currentGrant=!signal.aborted&&[...parties].every(actor=>valid.includes(actor))&&
    !!(await c.query('SELECT 1 WHERE clock_timestamp()<ALL($1::timestamptz[])',[deadlines])).rowCount
  if(fileChanged||!currentGrant){
    await c.query('ROLLBACK TO SAVEPOINT review_batch')
    // A mixed duty has no extra public-read grant. Do not keep polling an
    // obsolete snapshot or record a successful answer against its old file.
    if(fileChanged&&mode==='snapshot'&&currentGrant){
      await c.query(`UPDATE live_handoffs SET review='{"state":"stale"}',review_token=NULL,review_until=NULL
        WHERE job=$1 AND review_token=$2 AND status='answered'`,[id,token])
      return
    }
    await release()
  }
}

async function nextBatch(pool:Pool,signal:AbortSignal){
  const skip:string[]=[]
  while(skip.length<8&&!signal.aborted){
    const result=await tx(pool,c=>claim(c,skip))
    if(typeof result!=='string')return result
    skip.push(result)
  }
}

export async function reviewNextHandoff(pool:Pool,signal:AbortSignal,recheck=recheckLocalSource){
  if(signal.aborted)return false
  const batch=await nextBatch(pool,signal)
  if(!batch)return false
  // No row lock or connection during source access. No response text in the
  // input to a tool, model, file path, browser, public query, run or notebook.
  let run:LiveRun|undefined
  if(batch.mode==='merged'&&batch.job.feed){
    const version=batch.job.runs[0]?.feedVersion
    if(!version||!await feedIsCurrent(batch.job.id,version))
      batch.mode=localReplySource(batch.job)?'local':'snapshot'
  }
  if(batch.mode==='local'&&!signal.aborted&&(!batch.job.workFile||batch.work)){
    const input=batch.work?{...batch.job,notes:batch.work.text}:batch.job
    try{run=await recheck(input,AbortSignal.any([signal,AbortSignal.timeout(15_000)]))}
    catch{/* Record only the fact of failure. Never persist the exception. */}
  }
  await tx(pool,c=>finish(c,batch,run,signal))
  return true
}
