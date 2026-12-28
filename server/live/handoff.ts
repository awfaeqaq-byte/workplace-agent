import {randomUUID} from 'node:crypto'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {correspondents,type HandoffState,type HandoffTopic,type QuestionSelection,type Ticket} from '../../shared/handoff.ts'
import type {LiveJob} from '../../shared/live.ts'
import type {Actor} from '../../shared/flows.ts'
import {type Client,type Context,fail,scoped,setScope,tx} from '../store.ts'
import {otherTeamRoles,withTeamRoster,type MemberDevice} from '../team/roster.ts'
import {listOffers,manageOffer,relaySchema,shareableProgress} from './handoff-relay.ts'
import {sensitive} from '../chat/content.ts'

const stamp={id:z.uuid(),rev:z.number().int().positive()}
const text=(n:number,min=0)=>z.string().trim().min(min).max(n).refine(s=>!sensitive(s)&&!s.includes('\0')&&s.isWellFormed())
const schema=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('preview'),job:z.uuid(),revision:stamp.rev,recipient:z.enum(correspondents),
    question:text(260,2),excerpt:text(160),hours:z.number().int().min(1).max(168),offer:z.uuid().optional()}),
  z.strictObject({op:z.literal('offer'),asker:z.enum(correspondents),question:text(260,2),
    reply:text(500,2).optional(),progress:z.strictObject(stamp).optional(),confirmed:z.literal(true)})
    .refine(o=>!!o.reply!==!!o.progress),
  z.strictObject({op:z.literal('unlist'),id:z.uuid()}),
  z.strictObject({op:z.literal('send'),...stamp,confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('reply'),...stamp,confirmed:z.literal(true),reply:text(500,2)}),
  z.strictObject({op:z.literal('draft'),...stamp,personalJob:z.uuid().optional()}),
  z.strictObject({op:z.enum(['accept','release','decline','withdraw','retract']),...stamp})
])
type Command=z.infer<typeof schema>

// The shared item is a deliberately narrow projection. No notes, source URLs,
// files, actor permissions or other job fields are copied into it. Revocation
// runs in the same transaction as the original job change, even after restart.
async function init(pool:Pool){
  await tx(pool,c=>c.query(`
    CREATE TABLE IF NOT EXISTS live_handoffs (
      id uuid PRIMARY KEY, tenant text NOT NULL,
      job uuid NOT NULL REFERENCES live_jobs(id) ON DELETE CASCADE,
      source_rev int NOT NULL, sender text NOT NULL, recipient text NOT NULL CHECK(sender<>recipient),
      question text NOT NULL, excerpt text NOT NULL, reply text NOT NULL DEFAULT '',
      rev int NOT NULL DEFAULT 1, status text NOT NULL DEFAULT 'preview',
      expires timestamptz NOT NULL, updated timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX IF NOT EXISTS handoff_job ON live_handoffs(job);
    CREATE INDEX IF NOT EXISTS handoff_tenant ON live_handoffs(tenant,expires);
    -- Old or restored tickets have no review marker. They must never be
    -- interpreted as new replies after an upgrade or backup restore.
    ALTER TABLE live_handoffs ADD COLUMN IF NOT EXISTS agency_preview uuid,
      ADD COLUMN IF NOT EXISTS review jsonb,
      ADD COLUMN IF NOT EXISTS review_token uuid, ADD COLUMN IF NOT EXISTS review_until timestamptz;
    CREATE INDEX IF NOT EXISTS handoff_review_queue ON live_handoffs(updated,job)
      WHERE status='answered' AND review->>'state' IN ('pending','checking','failed');
    ALTER TABLE live_handoffs ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS handoff_parties ON live_handoffs;
    CREATE POLICY handoff_parties ON live_handoffs TO nexus_desk
      USING (tenant=current_setting('nexus.tenant',true) AND (
        'live-'||sender=current_setting('nexus.scope',true) OR (
          'live-'||recipient=current_setting('nexus.scope',true) AND expires>clock_timestamp()
          AND status NOT IN ('preview','withdrawn')
        )
      ))
      WITH CHECK (tenant=current_setting('nexus.tenant',true) AND (
        'live-'||sender=current_setting('nexus.scope',true) OR (
          'live-'||recipient=current_setting('nexus.scope',true)
          AND status IN ('pending','accepted','declined','answered','sealed')
        )
      ));
    GRANT SELECT,INSERT,UPDATE,DELETE ON live_handoffs TO nexus_desk;
    CREATE OR REPLACE FUNCTION nexus_end_handoffs() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM live_handoffs WHERE job=NEW.id AND tenant=NEW.tenant;
        RETURN NEW;
      END $$;
    DROP TRIGGER IF EXISTS end_handoffs ON live_jobs;
    CREATE TRIGGER end_handoffs AFTER UPDATE OF body ON live_jobs FOR EACH ROW
      WHEN (NEW.body->>'status'='revoked') EXECUTE FUNCTION nexus_end_handoffs();
    ${relaySchema}
  `))
}
const columns='id,rev,status,sender,recipient,question,excerpt,reply,expires,updated,offer IS NOT NULL AS automatic'
// Only the sender can see whether or how the private job was rechecked.
// A worker lease is never returned, even to the sender. Expose a linkable
// timestamp only while that exact report is available to its owning role.
// Pause and retention are read-time facts, not edits to a finished check.
export const handoffReviewProjection=`
  CASE WHEN 'live-'||sender=current_setting('nexus.scope',true) AND status='answered'
    THEN (SELECT CASE
      WHEN review->>'state' IN ('pending','checking','failed') AND j.body->>'status'='paused'
        THEN '{"state":"paused"}'::jsonb
      WHEN review->>'state'='done' AND review ? 'runAt' THEN CASE
        WHEN j.body->>'status'='paused' THEN (review-'runAt') || '{"basisUnavailable":"paused"}'::jsonb
        WHEN (j.body->'runs') @> jsonb_build_array(jsonb_build_object('at',review->>'runAt')) THEN review
        ELSE (review-'runAt') || '{"basisUnavailable":"missing"}'::jsonb END
      ELSE review END
    FROM live_jobs j WHERE j.id=live_handoffs.job AND j.body->>'status'<>'revoked') END AS review`
const projection=columns+`,
  CASE WHEN 'live-'||sender=current_setting('nexus.scope',true) THEN job END AS job,`+handoffReviewProjection
function visible(tickets:Ticket[]){
  for(const ticket of tickets){
    if(!ticket.automatic)delete ticket.automatic
    if(!ticket.job)delete ticket.job
    if(!ticket.review)delete ticket.review
  }
  return tickets
}
type Clues={
  missing?:string[];signals?:{state:string;field:string;dimension:string}[]
  summary?:string;findings?:string[]
}
const themes:[HandoffTopic,RegExp][]=[
  ['crm',/CRM 询盘核查|询盘明细|询盘来源/],
  ['policy',/政策与制度核查|法规|监管政策|内部制度|生效条款|政策原文/],
  ['replacement',/新设备报价|新机报价|换新|设备购置|设备更新|旧机|残值|安装调试|维护费|replacement|resale/i],
  ['downtime',/停机|停工|宕机|故障|可用性|停产|downtime|outage/i],
  ['margin',/毛利|利润率|margin/i],
  ['inventory',/库存|补货|缺货|存货|仓储|inventory|stock/i],
  ['meeting',/会议|例会|会后|会上|纪要|meeting/i],
  ['credit',/账期|授信|回款|应收|客户申请.{0,12}天|credit terms/i],
  ['quality',/质量|良品|合格率|返工|报废|缺陷|quality|defect/i]
]
// Only category keys cross the API boundary. Prioritize explicitly missing
// inputs and unresolved changes over a general description of the assignment.
export function handoffTopics(goal:string,latest?:Clues|null):HandoffTopic[]{
  const topics=new Set<HandoffTopic>()
  const match=(text:string)=>{
    for(const [topic,pattern] of themes)if(pattern.test(text))topics.add(topic)
  }
  for(const label of latest?.missing??[])match(label)
  const signals=latest?.signals??[]
  for(const signal of signals)if(signal.state!=='recovered')match(signal.field+' '+signal.dimension)
  if(!topics.size){
    match(goal)
    if(!signals.length){
      match(latest?.summary??'')
      for(const finding of latest?.findings??[])match(finding)
    }
  }
  return [...topics]
}
type Board=Omit<HandoffState,'recipients'|'team'>
async function state(c:Client):Promise<Board>{
  const {rows:tickets}=await c.query<Ticket>('SELECT '+projection+
    " FROM live_handoffs WHERE status<>'preview' AND expires>clock_timestamp() ORDER BY updated DESC")
  const {rows}=await c.query<Omit<HandoffState['jobs'][number],'topics'>&{latest:Clues|null;ready:boolean}>(`
    SELECT id,(body->>'rev')::int AS rev,body->>'goal' AS goal,length(body->>'notes')>0 AS "hasNotes",
      (${shareableProgress}) AS ready,
      CASE WHEN body#>>'{runs,0,goal}'=body->>'goal' THEN jsonb_build_object(
        'missing',body#>'{runs,0,discovery,economics,missing}',
        'signals',body#>'{runs,0,discovery,signals}',
        'summary',body#>>'{runs,0,summary}','findings',body#>'{runs,0,findings}') END AS latest
    FROM live_jobs WHERE body->>'status'<>'revoked' ORDER BY body->>'createdAt' DESC`)
  const jobs=rows.map(({id,rev,goal,hasNotes,latest})=>({id,rev,goal,hasNotes,topics:handoffTopics(goal,latest)}))
  return {tickets:visible(tickets),jobs,progressJobs:rows.filter(j=>j.ready).map(j=>j.id)}
}
async function own(c:Client,id:string){
  // live_jobs RLS only admits the current actor, including for draft creation.
  const {rows:[row]}=await c.query<{body:LiveJob}>("SELECT body FROM live_jobs WHERE id=$1 AND body->>'status'<>'revoked' FOR SHARE",[id])
  if(!row)fail(404)
  return row.body
}
async function act(c:Client,s:Context,cmd:Command,recipients:()=>Actor[],agencyPreview?:string):Promise<Board>{
  if(cmd.op==='offer'||cmd.op==='unlist'){
    await manageOffer(c,s,cmd,recipients())
    return state(c)
  }
  if(cmd.op==='preview'){
    if(!recipients().includes(cmd.recipient))fail(422,'请选择当前工作区内可接收核查的其他岗位。')
    const job=await own(c,cmd.job)
    if(job.rev!==cmd.revision)fail(409,'职责已更新，请核对后重新预览。')
    if(cmd.offer){
      const card=await c.query(`SELECT 1 FROM live_handoff_offers WHERE id=$1 AND owner=$2 AND asker=$3
        AND question=$4 AND expires>clock_timestamp()`,[cmd.offer,cmd.recipient,s.actor,cmd.question])
      if(cmd.excerpt||!card.rowCount)fail(409,'自动答复授权或问题已变化，请重新选择。')
    }
    if(cmd.excerpt&&![job.notes,...(job.runs[0]?.evidence??[]).map(e=>e.excerpt)].some(v=>v.includes(cmd.excerpt)))
      fail(422,'摘录须来自这项职责当前的本机资料或最近一轮原文。')
    await c.query("DELETE FROM live_handoffs WHERE sender=$1 AND (expires<=clock_timestamp() OR (status='preview' AND updated<clock_timestamp()-interval '10 min'))",[s.actor])
    const {rows:[preview]}=await c.query<Ticket>(
      'INSERT INTO live_handoffs(id,tenant,job,source_rev,sender,recipient,question,excerpt,expires,review,offer,agency_preview) '+
      `VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+$9::int*interval '1 hour','{"state":"ready"}',$10,$11) RETURNING `+columns,
      [randomUUID(),s.tenant,job.id,job.rev,s.actor,cmd.recipient,cmd.question,cmd.excerpt,cmd.hours,cmd.offer,agencyPreview])
    if(!preview.automatic)delete preview.automatic
    return {...await state(c),preview}
  }
  // Lock a source before its ticket to match the revoke/delete lock order.
  if(cmd.op==='send'){
    const {rows:[source]}=await c.query<{job:string;source_rev:number}>(
      "SELECT job,source_rev FROM live_handoffs WHERE id=$1 AND sender=$2 AND status='preview' "+
      "AND updated>clock_timestamp()-interval '10 min' AND agency_preview IS NOT DISTINCT FROM $3::uuid",[cmd.id,s.actor,agencyPreview])
    if(!source)fail(404)
    if((await own(c,source.job)).rev!==source.source_rev)fail(409,'职责已更新，请重新预览。')
  }
  let notes=''
  if(cmd.op==='draft'&&cmd.personalJob)notes=(await own(c,cmd.personalJob)).notes
  // A locking scan can check expiry before waiting for an unchanged tuple.
  // Even a draft (which has no final UPDATE) needs a post-lock deadline.
  const {rows:[ticket]}=await c.query<Ticket>(`WITH held AS MATERIALIZED (
    SELECT ${columns} FROM live_handoffs WHERE id=$1 FOR UPDATE
  ) SELECT * FROM held WHERE expires>clock_timestamp()`,[cmd.id])
  if(!ticket)fail(404)
  const sender=ticket.sender===s.actor
  if(sender!==(cmd.op==='send'||cmd.op==='withdraw'))fail(404)
  if(ticket.rev!==cmd.rev)fail(409,'协作状态已改变，请刷新后再操作。')
  if(cmd.op==='send'&&!recipients().includes(ticket.recipient))
    fail(409,'接收岗位已没有有效设备，本次没有发送。请重新选择岗位。')
  if(cmd.op==='reply'&&!recipients().includes(ticket.sender))
    fail(409,'发起岗位已没有有效设备，本次没有回传答复。')
  const requireState=(...allowed:Ticket['status'][])=>{
    if(!allowed.includes(ticket.status))fail(409,'当前状态无法执行此操作。')
  }
  let next:Ticket['status'],reply=''
  switch(cmd.op){
    case 'send':requireState('preview');next='pending';break
    case 'accept':requireState('pending');next='accepted';break
    case 'release':requireState('accepted');next='pending';break
    case 'decline':requireState('pending','accepted');next='declined';break
    case 'withdraw':requireState('pending','accepted','declined','answered','sealed');next='withdrawn';break
    case 'reply':requireState('accepted');next='answered';reply=cmd.reply;break
    case 'retract':requireState('answered');next='sealed';break
    case 'draft':
      requireState('accepted')
      return {...await state(c),draft:{goal:ticket.question,notes}}
  }
  const result=await c.query("UPDATE live_handoffs SET status=$1,reply=$2,rev=rev+1,updated=clock_timestamp(),"+
    "offer=CASE WHEN $1='pending' AND status='preview' THEN offer END,asked_by=$4,"+
    `review=CASE WHEN $1 IN ('withdrawn','sealed','declined') THEN NULL
      WHEN $1='answered' AND review->>'state'='ready' THEN '{"state":"pending"}'::jsonb ELSE review END,
     review_token=NULL,review_until=NULL,`+
    "question=CASE WHEN $1='withdrawn' THEN '' ELSE question END,excerpt=CASE WHEN $1='withdrawn' THEN '' ELSE excerpt END "+
    "WHERE id=$3 AND expires>clock_timestamp() AND (status<>'preview' OR updated>clock_timestamp()-interval '10 minutes')",
    [next,reply,cmd.id,cmd.op==='send'&&ticket.automatic?s.device:null])
  if(!result.rowCount)fail(404)
  return state(c)
}

// Assistant previews still pass through the same validation, TTL, approval,
// ownership and roster checks. Only the live host can bind its extra fence.
export async function agencyQuestion(c:Client,s:Context,task:string,recipients:()=>Actor[],
  command:Extract<Command,{op:'preview'|'send'}>){
  const checked=schema.parse(command)
  if(checked.op==='preview'&&(checked.excerpt||checked.offer))fail(422,'本次只允许预览核查问题。')
  if(checked.op!=='preview'&&checked.op!=='send')fail(422)
  return (await act(c,s,checked,recipients,task)).preview
}

const selection=z.strictObject({job:z.uuid(),revision:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine(n=>n<=2_147_483_647)})
type Selection=z.infer<typeof selection>
async function board(pool:Pool,s:Context,cmd?:Command,source?:Selection):Promise<HandoffState>{
  const work=async(c:Client,recipients:()=>Actor[],devices?:MemberDevice[])=>{
    if(source){
      // Keep the source lock through preview/send. The narrow form does not
      // accept an excerpt-bearing preview produced by a different surface.
      const j=await own(c,source.job)
      if(j.rev!==source.revision||j.status!=='active'||!j.runs[0]||j.bindingLost)
        fail(409,'原调查已变化、暂停或撤回。请回到主动调查看最新结果。')
      if(cmd?.op==='preview'){
        if(cmd.excerpt||cmd.offer)fail(422,'本入口只允许发送普通核查问题。')
        if(cmd.job!==j.id||cmd.revision!==j.rev)fail(409,'请核对原调查版本。')
      }else if(cmd?.op==='send'){
        const match=await c.query("SELECT 1 FROM live_handoffs WHERE id=$1 AND sender=$2 AND job=$3 AND source_rev=$4 AND excerpt='' AND offer IS NULL AND status='preview'",
          [cmd.id,s.actor,j.id,j.rev])
        if(!match.rowCount)fail(404)
      }else if(cmd)fail(422,'本入口仅供预览或确认核查问题。')
    }
    const result=cmd?await act(c,s,cmd,recipients):await state(c)
    if(source){
      const selection:QuestionSelection={
        team:!!s.device,recipients:recipients(),tickets:[],
        jobs:result.jobs.filter(j=>j.id===source.job&&j.rev===source.revision),
        links:result.tickets.filter(t=>t.job===source.job&&t.sender===s.actor&&t.status!=='withdrawn')
          .map(({id,recipient,status,expires})=>({id,recipient,status,expires})),
        preview:result.preview
      }
      return selection
    }
    return {...result,recipients:recipients(),team:!!s.device,offers:await listOffers(c,s,devices)}
  }
  if(!s.device)return scoped(pool,s,'live-'+s.actor,c=>work(c,()=>correspondents.filter(a=>a!==s.actor)))
  return withTeamRoster(pool,s,async(c,devices)=>{
    // Only the deduplicated role names leave the service. Business data and
    // mutations still run under the authenticated user's PostgreSQL policy.
    await setScope(c,s.tenant,'live-'+s.actor)
    return work(c,()=>otherTeamRoles(devices,s),devices)
  })
}

export async function registerHandoff(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>){
  await init(pool)
  const path='/v1/live/handoffs'
  async function session(req:FastifyRequest){
    const s=await auth(req)
    if(!correspondents.some(a=>a===s.actor))fail(404)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'当前身份已变化，请刷新。')
    return s
  }
  app.get(path,async req=>{
    const s=await session(req)
    return board(pool,s)
  })
  app.route({method:['GET','POST'],url:path+'/question',async handler(req,reply){
    const s=await session(req)
    reply.header('Cache-Control','private, no-store')
    const src=selection.safeParse(req.query)
    if(!src.success)fail(422,'请从相应的调查结果发起核查。')
    if(req.method==='GET'||req.method==='HEAD')return board(pool,s,undefined,src.data)
    const parsed=schema.safeParse(req.body)
    if(!parsed.success)fail(422,'请核对问题和有效期，勿包含凭据。')
    return board(pool,s,parsed.data,src.data)
  }})
  app.get(path+'/count',async req=>{
    const s=await session(req)
    return scoped(pool,s,'live-'+s.actor,async c=>{
      const {rows:[counter]}=await c.query<{count:number}>(
        "SELECT count(*)::int AS count FROM live_handoffs WHERE recipient=$1 "+
        "AND status IN ('pending','accepted') AND expires>clock_timestamp()",[s.actor])
      return counter
    })
  })
  app.get(path+'/replies',async req=>{
    const s=await session(req)
    const {job}=z.strictObject({job:z.uuid()}).parse(req.query)
    return scoped(pool,s,'live-'+s.actor,async c=>{
      const check=await c.query("SELECT 1 FROM live_jobs WHERE id=$1 AND body->>'status'<>'revoked' FOR SHARE",[job])
      if(!check.rowCount)fail(404)
      const {rows:tickets}=await c.query<Ticket>('SELECT '+projection+" FROM live_handoffs WHERE job=$1 AND sender=$2 "+
        "AND status IN ('answered','declined','sealed') AND expires>clock_timestamp() ORDER BY updated DESC",[job,s.actor])
      return {tickets:visible(tickets),team:!!s.device}
    })
  })
  app.post(path,async req=>{
    const s=await session(req)
    const parsed=schema.safeParse(req.body)
    if(!parsed.success)fail(422,'请核对问题、可披露文字和有效期，勿包含凭据。')
    return board(pool,s,parsed.data)
  })
}
export {init as initHandoffs}
