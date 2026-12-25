import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {z} from 'zod'
import type {Observation,StudioWatch,WatchCommand} from '../../shared/studio-watch.ts'
import {fail,setScope,tx,type Client,type Context} from '../store.ts'
import {WorkFiles} from '../agent/files.ts'
import {cleanResponse,hash} from './catalog.ts'
import {safeReason} from './agent.ts'
import {sourceData,trialCode} from './sandbox.ts'
import {now,owned,scope,checkSkill,checkSource} from './store.ts'

const revision=z.number().int().positive()
const command=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('track'),key:z.uuid(),name:z.string().min(1).max(140),version:z.uuid(),
    skill:z.uuid(),skillRev:revision,interval:z.number().int().min(1).max(10080),due:z.iso.datetime().optional(),confirmed:z.literal(true)}),
  z.strictObject({op:z.enum(['stopWatch','forgetWatch','readWatch']),id:z.uuid(),rev:revision})
])
type Row={id:string;body:StudioWatch;identity:Context;version:string;lease?:string}
const active=(w:StudioWatch)=>w.status==='running'||w.status==='waiting'
function scheduled(w:StudioWatch){
  const t=Date.now()+w.interval*60_000
  return new Date(w.due&&!w.dueChecked?Math.min(t,Date.parse(w.due)):t).toISOString()
}
function stamp(w:StudioWatch){
  w.rev++
  w.updated=now()
}
async function persist(c:Client,w:StudioWatch,version:string,lease:string|null=null){
  stamp(w)
  await c.query('UPDATE studio_watches SET body=$2,version=$3,lease=$4,next_at=$5 WHERE id=$1',
    [w.id,w,version,lease,lease?new Date(Date.now()+45000):w.next??null])
}
const intent=(w:StudioWatch,version:string)=>({goal:w.skillName,model:'rules',mode:'skill' as const,
  skill:{id:w.skill,rev:w.skillRev},source:{kind:'file' as const,name:w.name,version}})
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
    const key=hash(input)
    const {rows:[existing]}=await c.query<{id:string;digest:string}>('SELECT id,digest FROM studio_watches WHERE request=$1',[input.key])
    if(existing){
      if(existing.digest!==key)fail(409,'同一操作号已经用于另一项委托。')
      return {id:existing.id}
    }
    const {rows}=await c.query<{body:StudioWatch}>('SELECT body FROM studio_watches')
    if(rows.length>=20)fail(409,'最多保留 20 项自动复算，请先清理旧记录。')
    if(rows.some(({body:w})=>active(w)&&w.name===input.name&&w.skill===input.skill))fail(409,'这项文件与工具组合已在跟踪。')
    if(input.due&&(!Number.isFinite(Date.parse(input.due))||Date.parse(input.due)<=Date.now()||Date.parse(input.due)>Date.now()+366*86400_000))
      fail(422,'请选择未来一年内的复核时间。')
    const w:StudioWatch={id:randomUUID(),rev:1,status:'waiting',name:input.name,skill:input.skill,skillRev:input.skillRev,
      interval:input.interval,skillName:'',updated:now(),history:[],unread:false,checked:0,changed:0,quiet:0,due:input.due,next:now()}
    const config=intent(w,input.version)
    const sk=await checkSkill(c,config)
    if(!sk)fail(404)
    w.skillName=sk.title
    await checkSource(c,s,config.source)
    const context={tenant:s.tenant,actor:s.actor,rev:s.rev,device:s.device}
    await c.query('INSERT INTO studio_watches(id,tenant,scope,identity,body,request,digest,version,next_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [w.id,s.tenant,scope(s),context,w,input.key,key,input.version,w.next])
    return {id:w.id}
  })
}
async function claimWatch(pool:Pool){
  return tx(pool,async c=>{
    // Owner scheduler reads only scheduling metadata. Files remain in their
    // separate RLS scope. A lease guards retries after a crash or a second host.
    const {rows:[row]}=await c.query<Row&{current?:string}>(`
      SELECT w.*,f.version AS current FROM studio_watches w
      LEFT JOIN work_files f ON f.tenant=w.tenant AND f.scope='computer-'||(w.identity->>'actor') AND f.name=w.body->>'name'
      WHERE w.next_at IS NOT NULL AND (w.next_at<=clock_timestamp() OR
        (w.lease IS NULL AND f.version IS DISTINCT FROM w.version))
      ORDER BY w.next_at,w.id LIMIT 1 FOR UPDATE OF w SKIP LOCKED`)
    if(!row)return
    await setScope(c,row.identity.tenant,scope(row.identity))
    const w=row.body
    w.status='running'
    row.lease=randomUUID()
    await persist(c,w,row.version,row.lease)
    return row
  })
}
async function pause(pool:Pool,row:Row,message:string){
  await tx(pool,async c=>{
    await setScope(c,row.identity.tenant,scope(row.identity))
    const {rows:[current]}=await c.query<Row>('SELECT * FROM studio_watches WHERE id=$1 AND lease=$2 FOR UPDATE',[row.id,row.lease])
    if(!current)return
    const w=current.body
    w.status='paused'
    w.unread=true
    w.issue=message
    delete w.next;delete w.output
    await persist(c,w,row.version)
  })
}
export async function checkNextWatch(pool:Pool,signal:AbortSignal){
  const row=await claimWatch(pool)
  if(!row)return false
  const {identity:s,body:w,current}=row
  try{
    if(!current)fail(409,'文件已移除，请重新选取文件。')
    const config=intent(w,current)
    const sk=await owned(pool,s,c=>checkSkill(c,config))
    if(!sk)fail(409,'原工具不可用，请重新授权。')
    const bytes=await new WorkFiles(pool,s).get(w.name,current)
    const text=cleanResponse(bytes.toString('utf8'))
    const headers=sourceData(text).headers
    if(sk.columns.some(h=>!headers.includes(h)))fail(422,'文件缺少已使用的字段，自动复算已暂停。')
    const {output}=await trialCode(sk.body,text,sk.examples??[],signal)
    const value=JSON.stringify(output)
    const digest=hash(output)
    signal.throwIfAborted()
    await owned(pool,s,async c=>{
      await checkSkill(c,config)
      await checkSource(c,s,config.source)
      const {rows:[ownedRow]}=await c.query<Row>('SELECT * FROM studio_watches WHERE id=$1 AND lease=$2 AND next_at>clock_timestamp() FOR UPDATE',[row.id,row.lease])
      if(!ownedRow)return
      const next=ownedRow.body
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
      await persist(c,next,current)
    })
  }catch(e){
    if(signal.aborted){
      await tx(pool,async c=>{
        await setScope(c,s.tenant,scope(s))
        await c.query('UPDATE studio_watches SET next_at=clock_timestamp(),lease=NULL WHERE id=$1 AND lease=$2',[row.id,row.lease])
      })
    }else{
      // A write racing a read must not disable a healthy continuously updated
      // source. Release the lease and process the newer version on the next tick.
      const file=(await new WorkFiles(pool,s).list().catch(()=>[])).find(f=>f.name===w.name)
      if(current&&file&&file.version!==current){
        await owned(pool,s,async c=>{await c.query('UPDATE studio_watches SET next_at=clock_timestamp(),lease=NULL WHERE id=$1 AND lease=$2',[row.id,row.lease])})
      }else await pause(pool,row,safeReason(e))
    }
  }
  return true
}
export function startWatches(pool:Pool){
  const controller=new AbortController()
  let polling:Promise<void>|undefined
  const kick=()=>{
    if(polling||controller.signal.aborted)return
    polling=(async()=>{
      for(let n=0;n<5&&!controller.signal.aborted;n++)if(!await checkNextWatch(pool,controller.signal))break
    })().catch(()=>console.warn('[studio] 自动复算将在下次检查时重试。')).finally(()=>{polling=undefined})
  }
  const timer=setInterval(kick,2500)
  timer.unref();kick()
  return {kick,async close(){clearInterval(timer);controller.abort();await polling}}
}
