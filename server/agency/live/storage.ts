import {createHash} from 'node:crypto'
import type {Pool} from 'pg'
import type {Context,Client} from '../../store.ts'
import {scoped,setScope,tx} from '../../store.ts'
import {sensitive} from '../../chat/content.ts'
import {withTeamRoster,otherTeamRoles} from '../../team/roster.ts'
import {workSnapshot,workVersion} from '../../live/work-files.ts'
import {agencySource} from '../../../shared/agency-live.ts'
import {correspondents} from '../../../shared/handoff.ts'
import {authorityBinding} from '../index.ts'
import type {Actor} from '../../../shared/flows.ts'
import {current,iso,type ReadSource,type Row,type SourceRow,type Stored} from './types.ts'

export const digest=(value:string)=>createHash('sha256').update(value).digest('hex')

// Reconstruct the thread from the authenticated session, never from a
// submitted prompt, a copied transcript or a previous model's output.
export function bound(s:Context,d:Pick<Stored,'view'|'version'|'epoch'|'binding'|'state'>){
  try{
    return d.binding===authorityBinding(s,d.view,d.version,d.epoch)&&(!d.state||d.state.binding===d.binding)
  }catch{return false}
}

// A duty can exist on several paired devices. The grant is private to the
// device and login revision that made it. Scope and tenant are also fenced
// by the same RLS policy as the source duty. No device tokens are copied.
export async function initAgencyLive(pool:Pool){
  await tx(pool,c=>c.query(`
    CREATE TABLE IF NOT EXISTS agency_live (
      id uuid PRIMARY KEY, job uuid NOT NULL REFERENCES live_jobs(id) ON DELETE CASCADE,
      tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      scope text NOT NULL, device uuid, owner_rev int NOT NULL,
      doc jsonb NOT NULL, ready_at timestamptz, lease uuid, lease_until timestamptz,
      UNIQUE(job,owner_rev)
    );
    CREATE INDEX IF NOT EXISTS agency_ready ON agency_live(ready_at,id) WHERE ready_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS agency_actor ON agency_live(tenant,scope,owner_rev);
    CREATE TABLE IF NOT EXISTS agency_spent (
      tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, scope text NOT NULL,
      id uuid NOT NULL, PRIMARY KEY(tenant,scope,id)
    );
    CREATE TABLE IF NOT EXISTS agency_attention (
      tenant text NOT NULL, scope text NOT NULL, task uuid NOT NULL REFERENCES agency_live(id) ON DELETE CASCADE,
      record uuid NOT NULL, kind text NOT NULL CHECK (kind IN ('review','decision','resume')),
      ended_at timestamptz NOT NULL DEFAULT clock_timestamp(), duration_ms int NOT NULL CHECK (duration_ms BETWEEN 1 AND 30000),
      PRIMARY KEY(task,record)
    );
    CREATE INDEX IF NOT EXISTS agency_windows ON agency_attention(tenant,scope,ended_at);
    ${['agency_live','agency_attention','agency_spent'].map(table=>`
      ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS agency_owner ON ${table};
      CREATE POLICY agency_owner ON ${table} FOR ALL TO nexus_desk
        USING(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true))
        WITH CHECK(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true));
      GRANT SELECT,INSERT,UPDATE,DELETE ON ${table} TO nexus_desk;`).join('')}
    REVOKE UPDATE,DELETE ON agency_spent FROM nexus_desk;
    -- Ordinary checks advance the source rev. A change of mandate or its
    -- authority, unlike a routine run, retires every old preview and grant.
    CREATE OR REPLACE FUNCTION nexus_agency_source_changed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.body->>'status' IN ('paused','revoked')
          OR NEW.body->'goal' IS DISTINCT FROM OLD.body->'goal'
          OR NEW.body->'notes' IS DISTINCT FROM OLD.body->'notes'
          OR NEW.body->'workFile' IS DISTINCT FROM OLD.body->'workFile'
          OR NEW.body->'onFileChange' IS DISTINCT FROM OLD.body->'onFileChange'
          OR NEW.body->'sourceEpoch' IS DISTINCT FROM OLD.body->'sourceEpoch'
          OR NEW.body->'query' IS DISTINCT FROM OLD.body->'query'
          OR NEW.body->'urls' IS DISTINCT FROM OLD.body->'urls'
          OR NEW.body->'feed' IS DISTINCT FROM OLD.body->'feed'
          OR NEW.body->'policy' IS DISTINCT FROM OLD.body->'policy'
          OR NEW.body->'bid' IS DISTINCT FROM OLD.body->'bid'
          OR NEW.body->'crm' IS DISTINCT FROM OLD.body->'crm'
          OR NEW.body->'research' IS DISTINCT FROM OLD.body->'research'
          OR NEW.body#>'{book,pinned}' IS DISTINCT FROM OLD.body#>'{book,pinned}'
        THEN
          DELETE FROM agency_live WHERE job=NEW.id AND tenant=NEW.tenant;
        ELSIF NEW.body->>'status'='active' AND
          NEW.body#>>'{runs,0,workVersion}' IS DISTINCT FROM OLD.body#>>'{runs,0,workVersion}'
        THEN
          UPDATE agency_live SET ready_at=clock_timestamp(),lease=NULL,lease_until=NULL
            WHERE job=NEW.id AND tenant=NEW.tenant AND ready_at IS NOT NULL;
        END IF;
        RETURN NEW;
      END $$;
    DROP TRIGGER IF EXISTS agency_live_change ON live_jobs;
    CREATE TRIGGER agency_live_change AFTER UPDATE OF body ON live_jobs FOR EACH ROW
      EXECUTE FUNCTION nexus_agency_source_changed();
    CREATE OR REPLACE FUNCTION nexus_agency_drop_preview() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM live_handoffs WHERE status='preview' AND agency_preview=OLD.id AND tenant=OLD.tenant;
        RETURN OLD;
      END $$;
    DROP TRIGGER IF EXISTS agency_close ON agency_live;
    CREATE TRIGGER agency_close AFTER DELETE ON agency_live FOR EACH ROW
      EXECUTE FUNCTION nexus_agency_drop_preview();
  `))
}

export function withRoster<T>(pool:Pool,s:Context,work:(c:Client,recipients:()=>Actor[],deadline:string|undefined)=>Promise<T>){
  if(!s.device)return scoped(pool,s,current(s),(c,deadline)=>work(c,()=>correspondents.filter(actor=>actor!==s.actor),deadline))
  return withTeamRoster(pool,s,async(c,devices,deadline)=>{
    await setScope(c,s.tenant,current(s))
    return work(c,()=>otherTeamRoles(devices,s),deadline)
  })
}

export async function duty(c:Client,job:string){
  const {rows:[source]}=await c.query<SourceRow>('SELECT body,work_binding FROM live_jobs WHERE id=$1 FOR SHARE',[job])
  return source
}

export async function evidence(c:Client,s:Context,source:SourceRow,deadline:string|undefined,read=true):Promise<ReadSource|undefined>{
  const j=source.body
  if(!agencySource(j)||j.status!=='active'||!j.runs[0])return
  if(j.workFile){
    const grant=source.work_binding
    if(!grant||grant.owner.tenant!==s.tenant||grant.owner.rev!==s.rev||grant.owner.device!==s.device||grant.owner.actor!==s.actor)return
    if(read){
      const snap=await workSnapshot(c,j.workFile,{grant,deadline})
      if(snap&&snap.version===j.runs[0].workVersion)return snap
    }else{
      const version=await workVersion(c,j.workFile,{grant,deadline})
      if(version&&version===j.runs[0].workVersion)return {version,text:''}
    }
    return
  }
  if(j.notes.length>30_000||!j.notes.trim()||sensitive(j.notes))return
  return {version:digest(j.notes),text:read?j.notes:''}
}

// Lock order is identity, duty, ticket, then the authorised file. All role and
// device predicates are repeated even when a caller obtained an id elsewhere.
export async function lock(c:Client,s:Context,id:string){
  const params=[id,s.rev,s.device]
  const found=await c.query<{job:string}>(`SELECT job FROM agency_live
    WHERE id=$1 AND owner_rev=$2 AND device IS NOT DISTINCT FROM $3::uuid`,params)
  if(!found.rows[0])return
  const source=await duty(c,found.rows[0].job)
  if(!source)return
  const {rows:[row]}=await c.query<Row>(`SELECT id,job,doc,lease,lease_until>clock_timestamp() AS valid,
      ready_at<=clock_timestamp() AS ready FROM agency_live
    WHERE id=$1 AND owner_rev=$2 AND device IS NOT DISTINCT FROM $3::uuid FOR UPDATE`,params)
  if(row&&row.doc.view.id===id&&row.doc.view.job===row.job&&row.job===source.body.id)return {source,row}
}

// Clear the active lease on every committed state change. All writes occur in
// a transaction after lock(), so neither an old tab nor a late model can win.
export async function save(c:Client,d:Stored,ready?:string){
  d.view.rev++
  d.view.updated=iso()
  if(ready)d.view.nextAt=ready
  else delete d.view.nextAt
  await c.query('UPDATE agency_live SET doc=$1,ready_at=$2,lease=NULL,lease_until=NULL WHERE id=$3',
    [d,ready,d.view.id])
}

export async function dropPreview(c:Client,d:Stored){
  if(d.view.preview){
    await c.query("DELETE FROM live_handoffs WHERE agency_preview=$1 AND status='preview'",[d.view.id])
    delete d.view.preview
    delete d.previewRev
  }
}

export async function handoffStatus(c:Client,d:Pick<Stored,'view'>){
  if(!d.view.handoff)return
  const {rows:[item]}=await c.query<{status:NonNullable<typeof d.view.handoff>['status']}>(`
    SELECT status FROM live_handoffs WHERE id=$1 AND job=$2 AND agency_preview=$3 AND expires>clock_timestamp()
    FOR SHARE`,[d.view.handoff.id,d.view.job,d.view.id])
  return item?.status??'expired'
}
