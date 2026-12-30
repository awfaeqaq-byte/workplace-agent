import type {Pool} from 'pg'
import {tx,type Client,fail} from '../store.ts'
import type {LiveJob} from '../../shared/live.ts'
export async function initBridge(pool:Pool){
  await tx(pool,async c=>{
    await c.query(`
      CREATE TABLE IF NOT EXISTS bridge_keys(
        id uuid PRIMARY KEY,tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,scope text NOT NULL,
        job uuid NOT NULL REFERENCES live_jobs(id) ON DELETE CASCADE,target text NOT NULL,
        token text UNIQUE NOT NULL,expires timestamptz NOT NULL,revoked boolean NOT NULL DEFAULT false);
      CREATE UNIQUE INDEX IF NOT EXISTS bridge_active ON bridge_keys(job) WHERE NOT revoked;
      CREATE TABLE IF NOT EXISTS bridge_events(
        tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,scope text NOT NULL,
        job uuid NOT NULL REFERENCES live_jobs(id) ON DELETE CASCADE,target text NOT NULL,
        event text NOT NULL,version int NOT NULL,state text NOT NULL,claimed_rev int NOT NULL,
        at timestamptz NOT NULL DEFAULT clock_timestamp(),processed boolean NOT NULL DEFAULT false,
        PRIMARY KEY(job,target,event),UNIQUE(job,target,version));
      CREATE INDEX IF NOT EXISTS bridge_pending ON bridge_events(job,target,version DESC) WHERE NOT processed;
      CREATE TABLE IF NOT EXISTS bridge_out(
        id uuid PRIMARY KEY,tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,scope text NOT NULL,
        job uuid REFERENCES live_jobs(id) ON DELETE SET NULL,case_id uuid,source_rev int NOT NULL,
        kind text NOT NULL,target text NOT NULL,message text NOT NULL,digest text NOT NULL,endpoint text NOT NULL,
        status text NOT NULL DEFAULT 'preview',rev int NOT NULL DEFAULT 1,receipt text NOT NULL DEFAULT '',
        note text NOT NULL DEFAULT '',expires timestamptz NOT NULL DEFAULT clock_timestamp()+interval '10 minutes',
        updated timestamptz NOT NULL DEFAULT clock_timestamp(),next_at timestamptz);
      CREATE INDEX IF NOT EXISTS bridge_recovery ON bridge_out(next_at) WHERE next_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS bridge_actions_recent ON bridge_out(tenant,scope,updated DESC,id);
      ALTER TABLE bridge_out ADD COLUMN IF NOT EXISTS report jsonb;
      ALTER TABLE bridge_out ADD COLUMN IF NOT EXISTS claimed_by uuid,
        ADD COLUMN IF NOT EXISTS check_device uuid,ADD COLUMN IF NOT EXISTS check_rev int;
      CREATE UNIQUE INDEX IF NOT EXISTS bridge_once ON bridge_out(tenant,scope,endpoint,digest)
        WHERE status NOT IN ('cancelled','rejected');
      CREATE TABLE IF NOT EXISTS bridge_audit(
        tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,scope text NOT NULL,
        ref text NOT NULL,detail text NOT NULL,at timestamptz NOT NULL DEFAULT clock_timestamp());
      CREATE INDEX IF NOT EXISTS bridge_recent ON bridge_audit(tenant,scope,at);
    `)
    // Only the owner lookup for a bearer token or a due reconciliation runs
    // before setScope. No raw event or action is projected by that lookup.
    for(const table of ['bridge_keys','bridge_events','bridge_out','bridge_audit']){
      await c.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS owned ON ${table};
        CREATE POLICY owned ON ${table} TO nexus_desk USING(
          tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true))
        WITH CHECK(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true));
        GRANT SELECT,INSERT ON ${table} TO nexus_desk;`)
      if(table!=='bridge_audit')await c.query(`GRANT UPDATE,DELETE ON ${table} TO nexus_desk`)
    }
    await c.query(`
      CREATE OR REPLACE FUNCTION nexus_bridge_end() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP='DELETE' OR NEW.body->>'status'='revoked' THEN
          DELETE FROM bridge_keys WHERE job=OLD.id;
          DELETE FROM bridge_events WHERE job=OLD.id;
          UPDATE bridge_out SET message='',report=NULL,note='原职责已撤权或删除，停止后续请求。',next_at=NULL,
            claimed_by=NULL,check_device=NULL,check_rev=NULL,
            status=CASE WHEN status='preview' THEN 'cancelled' WHEN status='sending' THEN 'unknown' ELSE status END,
            rev=rev+1,updated=clock_timestamp() WHERE job=OLD.id;
          RETURN OLD;
        END IF;
        IF OLD.body->>'goal' IS DISTINCT FROM NEW.body->>'goal' THEN
          UPDATE bridge_keys SET revoked=true WHERE job=OLD.id;
          UPDATE bridge_events SET processed=true WHERE job=OLD.id AND NOT processed;
        END IF;
        IF NEW.body->>'status'='paused' OR OLD.body->>'goal' IS DISTINCT FROM NEW.body->>'goal' THEN
          UPDATE bridge_out SET status='cancelled',note='职责或授权变化，重新预览后才能发送。',rev=rev+1,
            updated=clock_timestamp() WHERE job=OLD.id AND status='preview';
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS end_bridge ON live_jobs;
      CREATE TRIGGER end_bridge BEFORE DELETE ON live_jobs FOR EACH ROW EXECUTE FUNCTION nexus_bridge_end();
      DROP TRIGGER IF EXISTS refresh_bridge ON live_jobs;
      CREATE TRIGGER refresh_bridge AFTER UPDATE OF body ON live_jobs FOR EACH ROW
        WHEN (OLD.body->>'goal' IS DISTINCT FROM NEW.body->>'goal' OR NEW.body->>'status' IN ('paused','revoked'))
        EXECUTE FUNCTION nexus_bridge_end();
    `)
  })
}
export async function audit(c:Client,ref:string|string[],detail:string){
  await c.query(`INSERT INTO bridge_audit(tenant,scope,ref,detail)
    SELECT current_setting('nexus.tenant'),current_setting('nexus.scope'),id,$2 FROM unnest($1::text[]) AS refs(id)`,
    [Array.isArray(ref)?ref:[ref],detail])
}
export async function lock(c:Client,id:string){
  const {rows:[row]}=await c.query<{body:LiveJob}>('SELECT body FROM live_jobs WHERE id=$1 FOR UPDATE',[id])
  if(!row||row.body.status==='revoked')fail(404)
  return row.body
}
