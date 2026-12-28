import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {Actor} from '../../shared/flows.ts'
import type {HandoffCommand,HandoffOffer} from '../../shared/handoff.ts'
import {fail,setScope,tx,type Client,type Context} from '../store.ts'
import type {MemberDevice} from '../team/roster.ts'

// Imbo's addressed inbox and acknowledgement, scoped to a Nexus ticket.
// A public question and its private, pre-approved answer have different readers.
export const relaySchema=`
  ALTER TABLE live_handoffs ADD COLUMN IF NOT EXISTS offer uuid, ADD COLUMN IF NOT EXISTS asked_by uuid;
  CREATE INDEX IF NOT EXISTS handoff_awaiting_relay ON live_handoffs(updated,id)
    WHERE status='pending' AND offer IS NOT NULL;
  CREATE TABLE IF NOT EXISTS live_handoff_offers(
    id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    owner text NOT NULL, asker text NOT NULL CHECK(owner<>asker), device uuid,
    question text NOT NULL, expires timestamptz NOT NULL DEFAULT clock_timestamp()+interval '8 hours',
    UNIQUE(tenant,owner,asker)
  );
  CREATE TABLE IF NOT EXISTS live_handoff_answers(
    id uuid PRIMARY KEY REFERENCES live_handoff_offers(id) ON DELETE CASCADE, reply text NOT NULL
  );
  ALTER TABLE live_handoff_answers ADD COLUMN IF NOT EXISTS progress_job uuid;
  CREATE INDEX IF NOT EXISTS handoff_progress_job ON live_handoff_answers(progress_job) WHERE progress_job IS NOT NULL;
  ALTER TABLE live_handoff_offers ENABLE ROW LEVEL SECURITY;
  ALTER TABLE live_handoff_answers ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS offer_owner ON live_handoff_offers;
  DROP POLICY IF EXISTS offer_asker ON live_handoff_offers;
  DROP POLICY IF EXISTS answer_owner ON live_handoff_answers;
  CREATE POLICY offer_owner ON live_handoff_offers TO nexus_desk USING
    (tenant=current_setting('nexus.tenant',true) AND 'live-'||owner=current_setting('nexus.scope',true));
  CREATE POLICY offer_asker ON live_handoff_offers FOR SELECT TO nexus_desk USING
    (tenant=current_setting('nexus.tenant',true) AND 'live-'||asker=current_setting('nexus.scope',true)
      AND expires>clock_timestamp());
  CREATE POLICY answer_owner ON live_handoff_answers TO nexus_desk USING
    (EXISTS (SELECT 1 FROM live_handoff_offers o WHERE o.id=live_handoff_answers.id
      AND 'live-'||o.owner=current_setting('nexus.scope',true)));
  GRANT SELECT,INSERT,DELETE ON live_handoff_offers,live_handoff_answers TO nexus_desk;
  GRANT UPDATE(id) ON live_handoff_offers TO nexus_desk;
  CREATE OR REPLACE FUNCTION nexus_end_progress_offer() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      DELETE FROM live_handoff_offers WHERE id IN
        (SELECT id FROM live_handoff_answers WHERE progress_job=OLD.id);
      RETURN NULL;
    END $$;
  DROP TRIGGER IF EXISTS end_progress_offer ON live_jobs;
  CREATE TRIGGER end_progress_offer AFTER DELETE ON live_jobs
    FOR EACH ROW EXECUTE FUNCTION nexus_end_progress_offer();
  DROP TRIGGER IF EXISTS stop_progress_offer ON live_jobs;
  CREATE TRIGGER stop_progress_offer AFTER UPDATE OF body ON live_jobs
    FOR EACH ROW WHEN (NEW.body->>'status' IN ('paused','revoked') OR
      NEW.body->>'goal' IS DISTINCT FROM OLD.body->>'goal' OR NEW.body ? 'bindingLost')
    EXECUTE FUNCTION nexus_end_progress_offer();
`

// The recipient's private title, run summary and evidence never leave its scope.
// Use a closed set of receipts, not arbitrary text supplied by the investigation.
export const shareableProgress=`body->>'status'='active' AND NOT (body ? 'bindingLost' OR body ? 'workFile')
  AND body#>>'{runs,0,goal}'=body->>'goal' AND body#>>'{runs,0,receipt}' IN ('initial','quiet','notice')`
async function progressReply(c:Client,id:string,rev?:number){
  // A user configuring a card can retry a busy selection. During delivery a
  // lock must leave the original ticket and permission intact for the next poll.
  const lock=rev===undefined?'NOWAIT':'SKIP LOCKED'
  const {rows:[r]}=await c.query<{at:string;receipt:string}>(`SELECT body#>>'{runs,0,at}' AS at,
      body#>>'{runs,0,receipt}' AS receipt FROM live_jobs
    WHERE id=$1 AND ${shareableProgress} AND ($2::int IS NULL OR (body->>'rev')::int=$2)
    FOR SHARE ${lock}`,[id,rev])
  if(!r||!Number.isFinite(Date.parse(r.at)))return
  const label=r.receipt==='notice'?'本轮有新提醒':r.receipt==='quiet'?'本轮未新增提醒':
    r.receipt==='initial'?'已完成首次检查':undefined
  if(label)return '最近检查时间（UTC）为 '+new Date(r.at).toISOString()+'。'+label+'。'
}

export async function manageOffer(c:Client,s:Context,cmd:Extract<HandoffCommand,{op:'offer'|'unlist'}>,roles:Actor[]){
  if(cmd.op==='unlist'){
    const removed=await c.query('DELETE FROM live_handoff_offers WHERE id=$1 AND owner=$2',[cmd.id,s.actor])
    if(!removed.rowCount)fail(404)
    return
  }
  if(!roles.includes(cmd.asker))fail(422,'请选择另一个有权核查的岗位。')
  if(cmd.progress&&!await progressReply(c,cmd.progress.id,cmd.progress.rev))
    fail(409,'请选择已完成检查的本岗职责。工作区文件暂不支持共享进度。')
  await c.query('DELETE FROM live_handoff_offers WHERE owner=$1 AND expires<=clock_timestamp()',[s.actor])
  const id=randomUUID()
  const created=await c.query(`INSERT INTO live_handoff_offers(id,tenant,owner,asker,question,device)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[id,s.tenant,s.actor,cmd.asker,cmd.question,s.device])
  if(!created.rowCount)fail(409,'该岗位已有一条授权，撤销后才能重新授权。')
  await c.query('INSERT INTO live_handoff_answers(id,reply,progress_job) VALUES($1,$2,$3)',[id,cmd.reply??'',cmd.progress?.id])
}

export async function listOffers(c:Client,s:Context,devices?:MemberDevice[]){
  const current=devices?.filter(d=>d.expires.getTime()>Date.now()).map(d=>d.id)??[]
  const {rows}=await c.query<HandoffOffer>(`SELECT o.id,o.owner,o.asker,o.question,o.expires,a.reply,a.progress_job AS "progressJob"
    FROM live_handoff_offers o LEFT JOIN live_handoff_answers a ON a.id=o.id
    WHERE o.expires>clock_timestamp() AND (o.owner=$1 OR o.device IS NULL OR o.device=ANY($2::uuid[]))
    ORDER BY o.expires`,[s.actor,current])
  return rows.map(row=>{
    if(row.owner!==s.actor||!row.reply)delete row.reply
    if(row.owner!==s.actor||!row.progressJob)delete row.progressJob
    return row
  })
}

type Candidate={id:string;tenant:string;recipient:Actor}

// Only routing keys cross the queue scan. Use a fresh scope per attempt and
// let another inbox progress while the first device, grant or source is busy.
export async function relayNext(pool:Pool,signal:AbortSignal){
  if(signal.aborted)return false
  const {rows}=await pool.query<Candidate>(`
    SELECT id,tenant,recipient FROM live_handoffs
    WHERE status='pending' AND offer IS NOT NULL AND expires>clock_timestamp()
    ORDER BY updated,id LIMIT 8`)
  for(const key of rows){
    if(signal.aborted)return false
    try{
      if(await relayOne(pool,key,signal))return true
    }catch(e){
      if((e as {code?:string})?.code!=='55P03')throw e // lock_not_available
    }
  }
  return false
}

// Claim, consume and reply in one short transaction. No network, model, or
// access to underlying materials. A crash before commit leaves the inbox pending.
function relayOne(pool:Pool,key:Candidate,signal:AbortSignal){
  return tx(pool,async c=>{
    const team=key.tenant.startsWith('team-')
    if(team)await c.query('SELECT tenant FROM team_spaces WHERE tenant=$1 FOR SHARE NOWAIT',[key.tenant])
    // Device metadata only, before switching to recipient RLS. Never substitute
    // a different device on the same role for the one that gave permission.
    const devices=team?(await c.query<{id:string;actor:string;expires:Date}>(`
      SELECT id,actor,expires_at AS expires FROM team_devices
      WHERE tenant=$1 AND ended_at IS NULL AND expires_at>clock_timestamp() FOR SHARE NOWAIT`,[key.tenant])).rows:[]
    await setScope(c,key.tenant,'live-'+key.recipient)
    const {rows:[ticket]}=await c.query<{offer:string;asked_by:string|null;sender:string;question:string}>(`
      SELECT offer,asked_by,sender,question FROM live_handoffs
      WHERE id=$1 AND recipient=$2 AND status='pending' AND offer IS NOT NULL AND excerpt=''
      AND expires>clock_timestamp() FOR UPDATE SKIP LOCKED`,[key.id,key.recipient])
    if(!ticket)return false
    const {rows:[offer]}=await c.query<{device:string|null;expires:Date;reply:string;progress_job:string|null}>(`
      SELECT o.device,o.expires,a.reply,a.progress_job FROM live_handoff_offers o
      JOIN live_handoff_answers a ON a.id=o.id WHERE o.id=$1 AND o.owner=$2 AND o.asker=$3
      AND o.question=$4 AND o.expires>clock_timestamp() FOR UPDATE OF o NOWAIT`,
      [ticket.offer,key.recipient,ticket.sender,ticket.question])
    const expires=(id:string|null,actor:string)=>devices.find(d=>d.id===id&&d.actor===actor)?.expires.getTime()??0
    signal.throwIfAborted()
    const until=offer&&team?Math.min(offer.expires.getTime(),expires(offer.device,key.recipient),
      expires(ticket.asked_by,ticket.sender)):offer?.expires.getTime()??0
    const reply=until>Date.now()&&(offer.progress_job?await progressReply(c,offer.progress_job):offer.reply)
    if(!reply){
      await c.query('UPDATE live_handoffs SET offer=NULL,asked_by=NULL WHERE id=$1',[key.id])
      return true
    }
    const done=await c.query(`UPDATE live_handoffs SET status='answered',reply=$2,rev=rev+1,
      updated=clock_timestamp(),review='{"state":"pending"}',asked_by=NULL
      WHERE id=$1 AND expires>clock_timestamp() AND $3::timestamptz>clock_timestamp()`,[key.id,reply,new Date(until)])
    if(done.rowCount)await c.query('DELETE FROM live_handoff_offers WHERE id=$1',[ticket.offer])
    return true
  })
}
