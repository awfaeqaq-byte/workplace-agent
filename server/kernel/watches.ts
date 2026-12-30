import type {RuntimeHealth} from '../runtime/health.ts'
import {startPolling} from '../runtime/polling.ts'
import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {z} from 'zod'
import type {Observation,StudioWatch,WatchCommand,WatchDetail} from '../../shared/studio-watch.ts'
import {fail,setScope,tx,type Client,type Context} from '../store.ts'
import {readWorkFile} from '../agent/files.ts'
import {cleanResponse,hash} from './catalog.ts'
import {safeReason} from './agent.ts'
import {missingColumns,sourceData,trialCode} from './sandbox.ts'
import {now,owned,scope,checkSkill,checkSource,currentWatchOutput} from './store.ts'
import {priorRequest,registerRequest} from './request-keys.ts'

const revision=z.number().int().positive()
const command=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('track'),key:z.uuid(),name:z.string().min(1).max(140),version:z.uuid(),
    skill:z.uuid(),skillRev:revision,interval:z.number().int().min(1).max(10080),due:z.iso.datetime().optional(),confirmed:z.literal(true)}),
  z.strictObject({op:z.enum(['stopWatch','forgetWatch','readWatch']),id:z.uuid(),rev:revision})
])
type Row={id:string;body:StudioWatch;identity:Context;version:string;lease?:string}
type Claim=Row&{lease:string;current?:string}
const active=(w:StudioWatch)=>w.status==='running'||w.status==='waiting'
function scheduled(w:StudioWatch){
  const t=Date.now()+w.interval*60_000
  return new Date(w.due&&!w.dueChecked?Math.min(t,Date.parse(w.due)):t).toISOString()
}
function stamp(w:StudioWatch){
  w.rev++
  w.updated=now()
}
async function persist(c:Client,w:StudioWatch,version:string,token?:{start:string}|{finish:string}){
  stamp(w)
  const lease=token&&'start' in token?token.start:null
  const held=token&&'finish' in token?token.finish:null
  await c.query(`UPDATE studio_watches SET body=$2,version=$3,lease=$4,next_at=$5 WHERE id=$1
    AND ($6::uuid IS NULL OR (lease=$6 AND next_at>clock_timestamp() AND body->>'status'='running'))`,
    [w.id,w,version,lease,lease?new Date(Date.now()+45000):w.next??null,held])
}
const intent=(w:StudioWatch,version:string)=>({goal:w.skillName,model:'rules',mode:'skill' as const,
  skill:{id:w.skill,rev:w.skillRev},source:{kind:'file' as const,name:w.name,version}})
// No catalog/model calls, no file bytes and no unrelated calculations.
// The original file may have changed before the scheduler gets its turn.
export async function watchDetail(pool:Pool,s:Context,id:string):Promise<WatchDetail>{
  return owned(pool,s,async c=>{
    const {rows:[record]}=await c.query<{body:StudioWatch;enabled:boolean}>(`
      SELECT w.body,EXISTS(SELECT 1 FROM studio_skills sk WHERE sk.id::text=lower(w.body->>'skill')
        AND sk.body->>'rev'=w.body->>'skillRev' AND sk.body->>'enabled'='true') AS enabled
      FROM studio_watches w WHERE w.id=$1`,[id])
    if(!record)fail(404)
    const {body:w,enabled}=record
    const latest=w.history[0]
    let current=false
    if(latest&&enabled&&active(w)){
      await setScope(c,s.tenant,'computer-'+s.actor)
      current=!!(await c.query('SELECT 1 FROM work_files WHERE name=$1 AND version=$2',[w.name,latest.version])).rowCount
    }
    const {rev,name,skillName,status,next,due,dueChecked,checked,quiet,changed,unread,issue,updated}=w
    const history=w.history.map(({at,trigger,changed})=>({at,trigger,changed}))
    return {id:w.id,rev,name,skillName,status,next,due,dueChecked,checked,quiet,changed,unread,issue,updated,
      awaitingSource:!!latest&&active(w)&&!current,history,output:currentWatchOutput(w,current,enabled)}
  })
}

export async function manageWatch(pool:Pool,s:Context,data:unknown){
  const result=command.safeParse(data)
  if(!result.success)fail(422,'请确认文件、工具、复算时间和授权范围。')
  const input:WatchCommand=result.data
  return owned(pool,s,async c=>{
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[s.tenant,scope(s)])
    if(input.op!=='track'){
      const {rows:[row]}=await c.query<Row>('SELECT * FROM studio_watches WHERE id=$1 FOR UPDATE',[input.id])
      if(!row)fail(404)
      const w=row.body
      if(w.rev!==input.rev)fail(409,'跟踪状态有变化，请重新核对。')
      if(input.op==='forgetWatch'){
        if(active(w))fail(409,'请先停止自动复算。')
        await c.query('DELETE FROM studio_watches WHERE id=$1',[input.id])
      }else if(input.op==='stopWatch'){
        w.status='stopped';w.unread=false;delete w.output;delete w.next
        await persist(c,w,row.version)
      }else{
        w.unread=false;stamp(w)
        await c.query('UPDATE studio_watches SET body=$2 WHERE id=$1',[w.id,w])
      }
      return {id:w.id}
    }
    // PostgreSQL UUID comparisons ignore case. Keep the exact original
    // spelling for a legacy receipt, but never substitute a different tool.
    const skill=input.skill.toLowerCase()
    const digest=(key:string,stored?:string)=>hash({...input,key,skill:stored?.toLowerCase()===skill?stored:skill})
    const existing=await priorRequest(c,'track',input.key,digest)
    if(existing)return {id:existing}
    const {rows}=await c.query<{body:StudioWatch}>('SELECT body FROM studio_watches')
    if(rows.length>=20)fail(409,'最多保留 20 项自动复算，请先清理旧记录。')
    if(rows.some(({body:w})=>active(w)&&w.name===input.name&&w.skill.toLowerCase()===skill))fail(409,'这项文件与工具组合已在跟踪。')
    if(input.due&&(!Number.isFinite(Date.parse(input.due))||Date.parse(input.due)<=Date.now()||Date.parse(input.due)>Date.now()+366*86400_000))
      fail(422,'请选择未来一年内的复核时间。')
    const w:StudioWatch={id:randomUUID(),rev:1,status:'waiting',name:input.name,skill,skillRev:input.skillRev,
      interval:input.interval,skillName:'',updated:now(),history:[],unread:false,checked:0,changed:0,quiet:0,due:input.due,next:now()}
    const config=intent(w,input.version)
    const sk=await checkSkill(c,config)
    if(!sk)fail(404)
    w.skillName=sk.title
    await checkSource(c,s,config.source)
    const context={tenant:s.tenant,actor:s.actor,rev:s.rev,device:s.device}
    await registerRequest(c,s.tenant,scope(s),'track',input.key)
    await c.query('INSERT INTO studio_watches(id,tenant,scope,identity,body,request,digest,version,next_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [w.id,s.tenant,scope(s),context,w,input.key,digest(input.key),input.version,w.next])
    return {id:w.id}
  })
}
async function claimWatch(pool:Pool,tried:string[]):Promise<Claim|undefined>{
  return tx(pool,async c=>{
    // Owner scheduler reads only scheduling metadata. Files remain in their
    // separate RLS scope. A lease guards retries after a crash or a second host.
    // Local-only installations need not have a team directory. A stale
    // identity wakes a dormant watch even if its file won't change for days.
    // This is only a wake-up hint: owned() still validates the original grant.
    const {rows:[directory]}=await c.query("SELECT to_regclass('public.team_devices') AS devices")
    const expired=directory.devices?`NOT EXISTS (
      SELECT 1 FROM team_devices d WHERE d.id=(w.identity->>'device')::uuid AND d.tenant=w.tenant
        AND d.actor=w.identity->>'actor' AND d.rev::text=w.identity->>'rev'
        AND d.ended_at IS NULL AND d.expires_at>statement_timestamp()
    )`:'true'
    const {rows:[row]}=await c.query<Row&{current?:string}>(`
      SELECT w.*,f.version AS current FROM studio_watches w
      LEFT JOIN work_files f ON f.tenant=w.tenant AND f.scope='computer-'||(w.identity->>'actor') AND f.name=w.body->>'name'
      WHERE w.next_at IS NOT NULL AND w.id<>ALL($1::uuid[]) AND (w.next_at<=statement_timestamp() OR
        (w.lease IS NULL AND (f.version IS DISTINCT FROM w.version OR
          CASE WHEN w.identity ? 'device' THEN ${expired} ELSE NOT EXISTS (
            SELECT 1 FROM sessions s WHERE s.id=w.tenant
              AND s.actor=w.identity->>'actor' AND s.rev::text=w.identity->>'rev'
          ) END)))
      ORDER BY least(w.next_at,(w.body->>'updated')::timestamptz),w.id
      LIMIT 1 FOR UPDATE OF w SKIP LOCKED`,[tried])
    if(!row)return
    await setScope(c,row.identity.tenant,scope(row.identity))
    const w=row.body
    w.status='running'
    const lease=randomUUID()
    await persist(c,w,row.version,{start:lease})
    return {...row,lease}
  })
}
// Even failures and shutdowns must not change an expired watch. Read the
// latest body after locking so a concurrent acknowledgement stays effective.
async function lockedWatch(c:Client,row:Claim){
  const {rows:[current]}=await c.query<Pick<Row,'body'>>(`WITH held AS MATERIALIZED (
    SELECT body,next_at FROM studio_watches WHERE id=$1 AND lease=$2 AND body->>'status'='running' FOR UPDATE
  ) SELECT body FROM held WHERE next_at>clock_timestamp()`,[row.id,row.lease])
  return current?.body
}
async function interruptWatch(pool:Pool,row:Claim,message?:string){
  const s=row.identity
  const release=async(c:Client,checkVersion:boolean)=>{
    const w=await lockedWatch(c,row)
    if(!w)return
    let issue=message
    if(checkVersion){
      // A file updated during the run should get a fresh check. Only inspect
      // this one version and only while the original grant is still live.
      await setScope(c,s.tenant,'computer-'+s.actor)
      const {rows:[file]}=await c.query('SELECT version FROM work_files WHERE name=$1',[w.name])
      await setScope(c,s.tenant,scope(s))
      if(file&&file.version!==row.current)issue=undefined
    }
    if(issue){
      w.status='paused';w.unread=true;w.issue=issue
      delete w.next;delete w.output
    }else{
      w.status='waiting';w.next=now()
    }
    await persist(c,w,row.version,{finish:row.lease})
  }
  if(message&&row.current){
    try{return await owned(pool,s,c=>release(c,true))}
    catch(e){
      if(!(e instanceof Error&&'statusCode' in e&&[401,403,409].includes(Number(e.statusCode))))throw e
    }
  }
  // No source access on shutdown or when the original session has expired.
  await tx(pool,async c=>{await setScope(c,s.tenant,scope(s));await release(c,false)})
}
async function inspect<T>(pool:Pool,s:Context,fn:(c:Client)=>Promise<T>){
  return owned(pool,s,async c=>{
    // Do not strand every other workspace behind one busy file or skill.
    await c.query("SET LOCAL lock_timeout='750ms'")
    return fn(c)
  })
}
export async function checkNextWatch(pool:Pool,signal:AbortSignal,tried:string[]=[]){
  const row=await claimWatch(pool,tried)
  if(!row)return false
  tried.push(row.id)
  const {identity:s,body:w,current}=row
  try{
    signal.throwIfAborted()
    if(!current)fail(409,'文件已移除，请重新选取文件。')
    const config=intent(w,current)
    const material=await inspect(pool,s,async c=>{
      const sk=await checkSkill(c,config)
      if(!sk)fail(409,'原工具不可用，请重新授权。')
      // A user can stop or forget a check while it waits for the skill.
      // Hold its grant through the file read, never through sandbox execution.
      if(!await lockedWatch(c,row))return
      signal.throwIfAborted()
      await setScope(c,s.tenant,'computer-'+s.actor)
      return {sk,bytes:await readWorkFile(c,w.name,current)}
    })
    if(!material)return true
    signal.throwIfAborted()
    const {sk,bytes}=material
    const text=cleanResponse(bytes.toString('utf8'))
    const missing=missingColumns(sk.columns,sourceData(text).headers)
    if(missing)fail(422,'自动复算已暂停。文件'+missing)
    const {output}=await trialCode(sk.body,text,sk.examples??[],signal)
    const value=JSON.stringify(output)
    const digest=hash(output)
    signal.throwIfAborted()
    await inspect(pool,s,async c=>{
      await checkSkill(c,config)
      await checkSource(c,s,config.source)
      const next=await lockedWatch(c,row)
      if(!next)return
      signal.throwIfAborted()
      const due=!!next.due&&!next.dueChecked&&Date.parse(next.due)<=Date.now()
      const changed=!!next.checked&&next.history[0]?.digest!==digest
      const trigger:Observation['trigger']=due?'due':!next.checked?'initial':current!==row.version?'file':'interval'
      if(changed)next.changed++
      if(due)next.dueChecked=now()
      next.output=value
      if(changed||due)next.unread=true
      else if(next.checked)next.quiet++
      next.checked++
      next.history=[{at:now(),trigger,changed,digest,version:current},...next.history].slice(0,12)
      next.status='waiting';next.next=scheduled(next)
      await persist(c,next,current,{finish:row.lease})
    })
  }catch(e){
    // A conflicting edit is transient. Keep the last committed observation
    // and its unread state. Re-read a fresh version on the next scan.
    const busy=e instanceof Error&&'code' in e&&e.code==='55P03'
    await interruptWatch(pool,row,signal.aborted||busy?undefined:safeReason(e))
  }
  return true
}
export function startWatches(pool:Pool,health?:RuntimeHealth){
  return startPolling({id:'watches',interval:2500,health,
    warn:()=>console.warn('[studio] 自动复算将在下次检查时重试。'),
    scan:async(signal,progress)=>{
      const tried:string[]=[]
      for(let n=0;n<5&&!signal.aborted;n++){
        if(!await checkNextWatch(pool,signal,tried))break
        progress()
      }
    }})
}
