import type {LiveJob} from '../../shared/live.ts'
import {reportText} from '../../shared/report-references.ts'
import {policyLabels,policyStages} from '../../shared/policy.ts'
import type {StudioWatch} from '../../shared/studio-watch.ts'
import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {Intent,Material,Run,Skill,SkillExample,StudioCommand,StudioState,TraceEntry} from '../../shared/kernel.ts'
import {WorkFiles} from '../agent/files.ts'
import {readLive} from '../live/store.ts'
import {fail,scoped,setScope,tx,type Client,type Context} from '../store.ts'
import {canRun,catalog,cleanResponse,hash,publicModels,publicServices,requireService} from './catalog.ts'
import {listRemote,matchRemote} from './mcp.ts'
import {previousTrial,reusableMethods} from './reuse.ts'
import {equipmentRecap} from './report-recap.ts'
import {priorRequest,registerRequest} from './request-keys.ts'

export const scope=(s:Context)=>'studio-'+s.actor
export const enterprise=(s:Context)=>s.device?s.tenant:undefined
const ref=(s:Context):Context=>({tenant:s.tenant,rev:s.rev,actor:s.actor,...(s.device?{device:s.device}:{})})
export const owned=<T>(pool:Pool,s:Context,fn:(c:Client)=>Promise<T>)=>{
  if(!canRun(s.actor))fail(403,'当前身份不能执行任务。')
  return scoped(pool,s,scope(s),fn)
}
export const now=()=>new Date().toISOString()
export type Row={id:string;body:Run;input:Intent|null;identity:Context;attempted:boolean;key:string;digest:string;lease:string|null;examples:SkillExample[];ref:Intent['source']|null}
export const event=(run:Run,v:Omit<TraceEntry,'at'>)=>{
  run.trace.push({...v,at:now()})
  // Preserve the original commission and the single crash recovery marker.
  if(run.trace.length>64)run.trace.splice(run.trace[1].tool==='recover'?2:1,run.trace.length-64)
}
export async function initStudio(pool:Pool){
  await tx(pool,async c=>{
    await c.query(`
      CREATE TABLE IF NOT EXISTS studio_runs(
        id uuid PRIMARY KEY,tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        scope text NOT NULL,key uuid NOT NULL,digest text NOT NULL,identity jsonb NOT NULL,
        body jsonb NOT NULL,input jsonb,ref jsonb,examples jsonb NOT NULL DEFAULT '[]'::jsonb,
        attempted boolean NOT NULL DEFAULT false,lease uuid,due timestamptz,
        UNIQUE(tenant,scope,key)
      );
      CREATE INDEX IF NOT EXISTS studio_due ON studio_runs(due) WHERE due IS NOT NULL;
      CREATE TABLE IF NOT EXISTS studio_skills(
        id uuid PRIMARY KEY,tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        scope text NOT NULL,body jsonb NOT NULL
      );
      CREATE TABLE IF NOT EXISTS studio_watches(
        id uuid PRIMARY KEY,tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,scope text NOT NULL,
        identity jsonb NOT NULL,body jsonb NOT NULL,request text NOT NULL,digest text NOT NULL,
        version uuid NOT NULL,lease uuid,next_at timestamptz,UNIQUE(tenant,scope,request)
      );
      CREATE INDEX IF NOT EXISTS studio_watch_due ON studio_watches(next_at) WHERE next_at IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS studio_name ON studio_skills(tenant,scope,lower(body->>'title'));
      CREATE TABLE IF NOT EXISTS studio_request_keys(
        tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,scope text NOT NULL,
        kind text NOT NULL CHECK(kind IN ('create','track')),request uuid NOT NULL,
        PRIMARY KEY(tenant,scope,kind,request)
      );
      INSERT INTO studio_request_keys(tenant,scope,kind,request)
        SELECT tenant,scope,'create',key FROM studio_runs
        UNION ALL
        SELECT tenant,scope,'track',request::uuid FROM studio_watches WHERE pg_input_is_valid(request,'uuid')
        ON CONFLICT DO NOTHING;
    `)
    for(const table of ['studio_runs','studio_skills','studio_watches','studio_request_keys']){
      const grants=table==='studio_request_keys'?'SELECT,INSERT':'SELECT,INSERT,DELETE,UPDATE'
      await c.query(`ALTER TABLE `+table+` ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS studio_owner ON `+table+`;
        CREATE POLICY studio_owner ON `+table+` TO nexus_desk
          USING(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true))
          WITH CHECK(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true));
        GRANT `+grants+` ON `+table+` TO nexus_desk;`)
    }
  })
}
const skillById=async(c:Client,id:string,rev:number,change=false)=>{
  const {rows:[data]}=await c.query<{body:Skill}>('SELECT body FROM studio_skills WHERE id=$1 '+(change?'FOR UPDATE':'FOR SHARE'),[id])
  if(!data)fail(404)
  if(data.body.rev!==rev)fail(409,'工具版本已变化，请重新选择。')
  return data.body
}
export async function checkSkill(c:Client,input:Intent){
  if(!input.skill)return
  const skill=await skillById(c,input.skill.id,input.skill.rev)
  if(!skill.enabled)fail(409,'工具已停用。')
  return skill
}
export function reportInput(job:LiveJob,review=false){
  const report=job.runs[0]
  // The ability to read a departmental report is not a grant to process
  // every row of the underlying roster or confidential internal instrument.
  if(job.bid||report.bid){
    const bid=report.bid
    const labels:Record<string,string>={quiet:'暂无对应结果',candidate:'候选公示',review:'需要复核',withdrawn:'公告撤回',result:'正式结果待核实'}
    if(!bid||!Object.hasOwn(labels,bid.state)||!Number.isSafeInteger(bid.checked)||!Number.isSafeInteger(bid.matched))
      fail(409,'当前投标职责没有可供分析的汇总。')
    return JSON.stringify([{阶段:labels[bid.state],读取条数:bid.checked,匹配条数:bid.matched}])
  }
  if(job.crm||report.discovery?.crm){
    const crm=report.discovery?.crm
    if(!crm?.current||!crm.previous)fail(409,'这项客户调查尚无可比较的整体数据。')
    return JSON.stringify([crm.previous,crm.current].map((p,i)=>({
      时段:i?'本期':'上期',起始:p.from,截至:p.through,确认询盘:p.total,集中主题询盘:p.count,非展会询盘:p.organic,客户数:p.clients
    })))
  }
  if(job.policy||report.policy){
    const policy=report.policy
    if(!policy?.clauses.length)fail(409,'这项制度调查尚无可复核的统计结果。')
    return JSON.stringify(Object.entries(policyLabels).map(([key,label])=>({
      阶段:policyStages[policy.stage],核查情况:label,条数:policy.clauses.filter(v=>v.state===key).length
    })))
  }
  const recap=review?equipmentRecap(report.discovery):''
  return [report.summary,...recap?[recap]:[],...report.findings,...report.warnings].join('\n')
}
export async function readMaterial(pool:Pool,s:Context,input:Intent):Promise<Material>{
  const src=input.source
  if(src.kind==='note')return {title:src.text?'本次提供的资料':'公开资料',value:src.text,version:hash(src.text)}
  if(src.kind==='file'){
    const bytes=await new WorkFiles(pool,s).get(src.name,src.version)
    if(bytes.length>400000)fail(422,'所选资料超过 400 KB。')
    const value=cleanResponse(bytes.toString('utf8'))
    if(value.length>100000)fail(422,'请先精简到十万字以内。')
    return {title:src.name,value,version:src.version}
  }
  return (await readJobMaterial(pool,s,src,input.mode==='summarize')).material
}
export async function readJobMaterial(pool:Pool,s:Context,src:{id:string;rev:number},review:boolean){
  if(!canRun(s.actor))fail(403,'当前身份不能执行任务。')
  const job=(await readLive(pool,s)).jobs.find(j=>j.id===src.id)
  if(!job||job.rev!==src.rev||job.status!=='active'||!job.runs[0])fail(409,'这项调查已更新、暂停或撤回，请重新选择。')
  const text=reportInput(job,review)
  const material={title:job.bid?'投标核验统计':job.crm?'两期询盘汇总':job.policy?'制度核查统计':job.goal,value:cleanResponse(text),version:job.id+'@'+job.rev}
  return {material,at:job.runs[0].at}
}
export async function checkSource(c:Client,s:Context,src:Intent['source']|null){
  if(!src||src.kind==='note')return
  const job=src.kind==='job'
  await setScope(c,s.tenant,(job?'live-':'computer-')+s.actor)
  const result=job?await c.query("SELECT 1 FROM live_jobs WHERE id=$1 AND body->>'rev'=$2 AND body->>'status'='active' FOR SHARE",[src.id,String(src.rev)]):
    await c.query('SELECT 1 FROM work_files WHERE name=$1 AND version=$2 FOR SHARE',[src.name,src.version])
  await setScope(c,s.tenant,scope(s))
  if(!result.rowCount)fail(409,'资料版本有变化，已停止本次计算。请重新选择。')
}
export type Projection={view:'list';run?:string;tools?:'1'}
export function currentWatchOutput(w:StudioWatch,currentFile:boolean,currentSkill:boolean){
  return currentFile&&currentSkill&&(w.status==='running'||w.status==='waiting')?w.output:undefined
}

export async function readStudio(pool:Pool,s:Context,view?:Projection):Promise<StudioState>{
  const state=await owned(pool,s,async c=>{
    // The history list never needs old worksheets, approval parameters,
    // examples, programs or transcripts. Only the opened item needs detail.
    const {rows}=await c.query<Pick<Row,'body'|'ref'>>(`SELECT
      CASE WHEN $1 OR id=$2::uuid THEN body ELSE jsonb_build_object(
        'id',id,'rev',body->'rev','status',body->'status','mode',body->'mode','model',body->'model',
        'goal',body->'goal','updated',body->'updated','started',body->'started','source','',
        'trace','[]'::jsonb,'summaryOnly',true) END AS body,ref
      FROM studio_runs ORDER BY studio_runs.body->>'started' DESC,id`,[!view,view?.run??null])
    const skills=await c.query<{body:Skill}>(`SELECT CASE WHEN $1 THEN body
      ELSE (body-'examples'-'body')||jsonb_build_object('body','') END AS body
      FROM studio_skills ORDER BY studio_skills.body->>'created' DESC,id`,[!view||!!view.tools])
    const tracking=await c.query<{body:StudioWatch}>("SELECT body FROM studio_watches ORDER BY body->>'updated' DESC,id")
    const now=new Date()
    const reuse=view&&!view.run?[]:await reusableMethods(c,now)
    const previous=view?.run?await previousTrial(c,now,view.run):undefined
    await setScope(c,s.tenant,'computer-'+s.actor)
    const work=await c.query<StudioState['files'][number]>('SELECT name,version,octet_length(data) AS size FROM work_files ORDER BY key')
    await setScope(c,s.tenant,'live-'+s.actor)
    const active=await c.query<StudioState['jobs'][number]>(`SELECT id,(body->>'rev')::int AS rev,body->>'goal' AS goal,
      CASE WHEN body ? 'bid' THEN '仅含投标阶段、读取和匹配条数'
        WHEN body ? 'crm' THEN '仅含两期汇总，不含客户和项目明细'
        WHEN body ? 'policy' THEN '仅含政策阶段和核查条数'
        ELSE '仅含摘要、发现及提示' END AS summary
      FROM live_jobs WHERE body->>'status'='active' AND body#>'{runs,0}' IS NOT NULL
      ORDER BY body->>'updated' DESC,id`)
    return {rows,reuse,previous,files:work.rows,jobs:active.rows,skills:skills.rows.map(v=>v.body),tracking:tracking.rows.map(v=>v.body)}
  })
  const {files,jobs}=state
  const config=await catalog(s.actor,enterprise(s))
  const runs=state.rows.map(({body:r,ref})=>{
    if(ref&&((ref.kind==='file'&&!files.some(f=>f.version===ref.version&&f.name===ref.name))||
      (ref.kind==='job'&&!jobs.some(j=>j.id===ref.id&&j.rev===ref.rev)))){
      // Never resurface withdrawn source excerpts or derived outputs as current.
      return {id:r.id,rev:r.rev,started:r.started,updated:r.updated,mode:r.mode,model:r.model,status:r.status,
        source:'原始资料已变化',goal:'历史记录',trace:[],issue:'来源已更改、暂停或撤销，已隐藏旧内容。'}
    }
    const method=state.reuse.find(item=>item.id===r.id)
    if(r.summaryOnly||r.status!=='done'||!r.code||r.mode==='skill')return r
    const prior=view?.run===r.id?state.previous:undefined
    return {...r,...(method?{repeatedVersions:method.versions}:{}),...(prior?{previousTrial:prior}:{})}
  })
  const watches=state.tracking.map(row=>{
    const w={...row,skill:row.skill.toLowerCase()}
    const head=w.history[0]
    const output=currentWatchOutput(w,files.some(f=>f.name===w.name&&f.version===head?.version),
      state.skills.some(sk=>sk.id===w.skill&&sk.rev===w.skillRev&&sk.enabled))
    return {...w,output}
  })
  return {actor:s.actor,runs,watches,skills:state.skills,files,jobs,servers:publicServices(config),models:publicModels(config),setupIssue:config.issue}
}

const lock=async(c:Client,s:Context)=>{await c.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[s.tenant,scope(s)])}
type Create=Extract<StudioCommand,{op:'create'}>
export async function enqueue(pool:Pool,s:Context,cmd:Create){
  const {input:i}=cmd
  const digest=hash(i)
  const existing=await owned(pool,s,c=>priorRequest(c,'create',cmd.key,digest))
  if(existing)return existing
  const cfg=await catalog(s.actor,enterprise(s))
  const selected=publicModels(cfg).find(m=>m.id===i.model)
  if(!selected||!selected.available||selected.location==='operator'&&i.external?.profile!==selected.profile)
    fail(409,'所选引擎不可用，或授权范围已变化。请重新选择。')
  const time=now(),id=randomUUID()
  const r:Run={id,rev:1,started:time,updated:time,status:'queued',goal:i.goal,mode:i.mode,model:i.model,source:'等待读取',trace:[]}
  let due=time
  if(i.remote){
    const svc=requireService(cfg,i.remote.service)
    const tools=await listRemote(svc,AbortSignal.timeout(25000))
    const args=matchRemote(tools,i.remote)
    r.status='approval'
    due=new Date(Date.now()+5*60_000).toISOString()
    r.source=svc.title
    r.approval={target:svc.endpoint,tool:i.remote.tool,args:JSON.stringify(args,null,2),expires:due}
    event(r,{tool:'preview',title:'已核对服务与输入格式',detail:'仅查询了工具目录。请在五分钟内核对下方目标和参数。',status:'wait'})
  }else{
    r.source=i.source.kind==='file'?i.source.name:i.source.kind==='job'?'主动调查':'本次输入'
    event(r,{tool:'queue',title:'委托已保存',detail:'关闭网页后，本机服务仍会继续运行。',status:'wait'})
  }
  return owned(pool,s,async c=>{
    await lock(c,s)
    const prior=await priorRequest(c,'create',cmd.key,digest)
    if(prior)return prior
    const quota=await c.query("SELECT count(*) AS n,count(due) AS open FROM studio_runs")
    if(+quota.rows[0].open>=6||+quota.rows[0].n>=60)fail(409,'最多同时保留 6 个未完成任务、60 条记录。请先整理历史记录。')
    await checkSkill(c,i)
    await checkSource(c,s,i.source)
    await registerRequest(c,s.tenant,scope(s),'create',cmd.key)
    await c.query(`INSERT INTO studio_runs(id,tenant,scope,key,digest,identity,body,input,ref,examples,due)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[id,s.tenant,scope(s),cmd.key,digest,ref(s),r,i,
        i.source.kind==='note'?null:i.source,JSON.stringify(i.examples??[]),due])
    return id
  })
}
export const active=(r:Run)=>['approval','queued','running'].includes(r.status)
async function getRun(c:Client,id:string,rev:number){
  const {rows:[row]}=await c.query<Row>('SELECT * FROM studio_runs WHERE id=$1 FOR UPDATE',[id])
  if(!row)fail(404)
  if(row.body.rev!==rev)fail(409,'任务已更新，请按最新状态操作。')
  return row
}
export async function writeRow(c:Client,row:Row,due:string|null=null,heldLease?:string){
  const {body:r}=row
  r.rev++;r.updated=now()
  // A worker may have waited on a file or skill after locking the run.
  // Guard the final write using the *original* lease, even when ending it.
  const saved=await c.query(`UPDATE studio_runs SET body=$2,due=$3,lease=$4,attempted=$5,
    input=CASE WHEN $3::timestamptz IS NULL THEN NULL ELSE input END WHERE id=$1
    AND ($6::uuid IS NULL OR (lease=$6 AND due>clock_timestamp() AND body->>'status'='running'))`,
    [r.id,r,due,row.lease,row.attempted,heldLease])
  return saved.rowCount===1
}
type Edit=Exclude<StudioCommand,{op:'create'|'inspect'}>
export async function change(pool:Pool,s:Context,cmd:Edit){
  await owned(pool,s,async c=>{
    await lock(c,s)
    if(cmd.op==='toggle'||cmd.op==='deleteSkill'){
      const skill=await skillById(c,cmd.id,cmd.rev,true)
      if(cmd.op==='deleteSkill'){
        if(skill.enabled)fail(409,'请先停用工具。')
        await c.query('DELETE FROM studio_skills WHERE id=$1',[cmd.id])
      }else{
        if(!cmd.enabled){
          const {rows}=await c.query<{body:StudioWatch}>("SELECT body FROM studio_watches WHERE lower(body->>'skill')=$1 AND next_at IS NOT NULL FOR UPDATE",[skill.id.toLowerCase()])
          for(const {body:w} of rows){
            w.status='stopped';w.rev++;w.issue='工具已停用，需要重新授权。';w.updated=now();w.unread=true
            delete w.output;delete w.next
            await c.query('UPDATE studio_watches SET lease=NULL,next_at=NULL,body=$2 WHERE id=$1',[w.id,w])
          }
        }
        skill.rev++;skill.enabled=cmd.enabled
        await c.query('UPDATE studio_skills SET body=$1 WHERE id=$2',[skill,skill.id])
      }
      return
    }
    const row=await getRun(c,cmd.id,cmd.rev)
    const r=row.body
    if(cmd.op==='approve'){
      if(r.status!=='approval'||!r.approval||row.attempted||!row.input?.remote)fail(409,'此请求已处理。')
      if(row.identity.device!==s.device||row.identity.rev!==s.rev||Date.parse(r.approval.expires)<=Date.now())fail(409,'授权已到期或设备已更换。')
      r.status='queued'
      event(r,{tool:'approval',title:'已确认本次参数',detail:'执行前会重新核对服务、工具和设备身份。',status:'ok'})
      await writeRow(c,row,now())
      return
    }
    if(cmd.op==='cancel'){
      if(!active(r)||row.attempted)fail(409,'已执行或已发出，不能撤销。请先核对服务回执。')
      r.status='cancelled';row.lease=null
      event(r,{tool:'cancel',title:'已停止',detail:'未执行后续步骤。',status:'skip'})
      await writeRow(c,row)
      return
    }
    if(active(r))fail(409,'请等待任务完成或手动停止。')
    if(cmd.op==='verify'){
      if(r.status!=='unknown'||r.mode!=='mcp'||!row.attempted)fail(409,'只有回执未明的外部调用允许手工核实。')
      r.status='reviewed'
      r.verification={at:now(),outcome:cmd.outcome,evidence:cmd.evidence}
      delete r.issue
      event(r,{tool:'manual',title:'已添加人工核对记录',detail:cmd.outcome==='recorded'?'本人确认在原服务查到记录。':'本人确认原服务没有办理记录。',status:'ok'})
      await writeRow(c,row)
      return
    }
    if(cmd.op==='delete'){
      if(r.status==='unknown')fail(409,'请先在原服务查证，保留核实结果后再删除。')
      await c.query('DELETE FROM studio_runs WHERE id=$1',[r.id])
      return
    }
    if(r.status!=='done')fail(409,'只能保存已完成的结果。')
    // Same lock order as file edits. Export and linking the artifact must
    // commit together, including on version changes and interrupted writes.
    if(cmd.op==='export')await c.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[s.tenant,'computer-'+s.actor])
    await checkSource(c,s,row.ref)
    if(cmd.op==='save'){
      if(!r.code||!r.computed||r.skill)fail(409,'没有可另存的新程序。')
      const total=await c.query('SELECT count(*) AS n, count(*) FILTER (WHERE lower(body->>\'title\')=lower($1)) AS matches FROM studio_skills',[cmd.title])
      if(+total.rows[0].n>=30||+total.rows[0].matches)fail(409,'工具名称已占用，或已达到 30 个工具的上限。')
      const skill:Skill={id:randomUUID(),title:cmd.title,description:cmd.description,rev:1,version:hash([r.code,row.examples]),
        enabled:true,body:r.code,from:r.id,columns:r.columns??[],checks:r.checks??0,created:now(),examples:row.examples}
      await c.query('INSERT INTO studio_skills(id,scope,tenant,body) VALUES($1,$2,$3,$4)',[skill.id,scope(s),s.tenant,skill])
      r.skill=cmd.title
      await writeRow(c,row)
    }else if(cmd.op==='export'){
      if(r.artifact)fail(409,'已经保存到工作区。')
      const exportBody=['# '+r.goal,'',r.updated,'资料 '+r.source,'引擎 '+r.model,'',reportText(r),r.hint??'',r.computed??'',
        '',...r.trace.map(x=>x.title+' · '+x.detail+(x.source?' '+x.source:''))].join('\n')
      const file=await new WorkFiles(pool,s).saveReport(c,'Nexus-'+cmd.id.slice(0,12)+'.md',Buffer.from(exportBody))
      await setScope(c,s.tenant,scope(s))
      r.artifact={name:file.name,version:file.version}
      await writeRow(c,row)
    }
  })
}
