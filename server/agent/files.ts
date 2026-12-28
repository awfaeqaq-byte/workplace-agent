import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import type {Pool} from 'pg'
import {fileName,textFile} from '../../shared/workspace.ts'
import {maxText,type SavedFile,type ReportRef} from '../../shared/computer.ts'
import {type Client,type Context,fail,notify,scoped,setScope,tx} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {execute} from './terminal.ts'

// The virtual directory has no backing path on the host. A session change
// invalidates the writer even if a caller still holds an old WorkFiles object.
export async function initWorkFiles(pool:Pool){
  await tx(pool,c=>c.query(`
    CREATE TABLE IF NOT EXISTS work_files(
      tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      scope text NOT NULL, key text NOT NULL, name text NOT NULL,
      data bytea NOT NULL CHECK(octet_length(data) BETWEEN 1 AND 409600),
      version uuid NOT NULL, PRIMARY KEY(tenant,scope,key));
    ALTER TABLE work_files ADD COLUMN IF NOT EXISTS live_file_id uuid NOT NULL DEFAULT gen_random_uuid();
    CREATE UNIQUE INDEX IF NOT EXISTS work_live_file_id ON work_files(live_file_id);
    CREATE TABLE IF NOT EXISTS work_events(
      tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      scope text NOT NULL, seq bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT clock_timestamp(),
      title text NOT NULL);
    CREATE INDEX IF NOT EXISTS work_events_owner ON work_events(tenant,scope,seq);
    ALTER TABLE work_events ADD COLUMN IF NOT EXISTS revision integer;
    ALTER TABLE work_files ENABLE ROW LEVEL SECURITY;
    ALTER TABLE work_events ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS files_owner ON work_files;
    CREATE POLICY files_owner ON work_files TO nexus_desk
      USING(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true))
      WITH CHECK(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true));
    DROP POLICY IF EXISTS events_owner ON work_events;
    CREATE POLICY events_owner ON work_events TO nexus_desk
      USING(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true))
      WITH CHECK(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true));
    GRANT SELECT,INSERT,DELETE,UPDATE ON work_files TO nexus_desk;
    GRANT SELECT,INSERT,DELETE ON work_events TO nexus_desk;
    GRANT USAGE ON SEQUENCE work_events_seq_seq TO nexus_desk;
    CREATE TABLE IF NOT EXISTS work_form_receipts(
      tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,scope text NOT NULL,
      id uuid PRIMARY KEY,digest text NOT NULL,receipt text,at timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE(tenant,scope,digest));
    ALTER TABLE work_form_receipts ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS form_owner ON work_form_receipts;
    CREATE POLICY form_owner ON work_form_receipts TO nexus_desk
      USING(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true))
      WITH CHECK(tenant=current_setting('nexus.tenant',true) AND scope=current_setting('nexus.scope',true));
    GRANT SELECT,INSERT,UPDATE ON work_form_receipts TO nexus_desk;
  `))
}
function key(name:string){
  if(!fileName(name)||!textFile.test(name)||sensitive(name))fail(422,'仅支持本目录内的文本、CSV、TSV、日志、Markdown 或 JSON 文件。')
  return name.normalize('NFC').toLowerCase()
}
async function list(c:Client){
  return (await c.query<SavedFile>('SELECT name,octet_length(data) AS size,version FROM work_files ORDER BY key')).rows
}
export const reportSource=z.strictObject({name:z.string().min(1).max(140),version:z.uuid()})
export const reportRef=reportSource.extend({line:z.number().int().min(1).max(maxText)})
// Must run under the computer-<actor> RLS scope. Lock only through the local
// preview/reservation transaction, never while contacting a remote service.
export async function guardReport(c:Client,ref:ReportRef){
  const {rows:[file]}=await c.query<{data:Buffer}>(
    'SELECT data FROM work_files WHERE key=$1 AND name=$2 AND version=$3 FOR SHARE',
    [key(ref.name),ref.name,ref.version])
  if(!file)fail(409,'报告已修改、移除或不可用，请重新选取并预览。')
  if(!file.data.toString('utf8').split(/\r\n?|\n/)[ref.line-1]?.trim())fail(422,'请选择报告中有内容的一行。')
}
async function get(c:Client,name:string,version?:string){
  const {rows:[file]}=await c.query<{data:Buffer;version:string}>('SELECT data,version FROM work_files WHERE key=$1',[key(name)])
  if(!file)fail(404,'指定文件不在你的工作目录。')
  if(version&&file.version!==version)fail(409,'文件已被更新，请刷新列表后重试。')
  return file.data
}
// For callers already inside the authenticated computer-<actor> transaction.
export {get as readWorkFile}
function checked(bytes:Buffer){
  if(!bytes.length||bytes.length>maxText)fail(422,'文件必须非空，不能超过 400 KB。')
  const text=bytes.toString('utf8')
  if(text.includes('\ufffd')||sensitive(text)||!Buffer.from(text).equals(bytes))
    fail(422,'仅保存不含凭据的 UTF-8 文本。')
  return Buffer.from(bytes)
}
export class WorkFiles{
  private pool:Pool
  private session:Context
  private scope:string
  constructor(pool:Pool,session:Context){
    if(session.actor==='guest'||session.actor==='status')fail(403)
    this.pool=pool
    this.session={...session}
    this.scope='computer-'+session.actor
  }
  private access<T>(fn:(c:Client)=>Promise<T>){
    return scoped(this.pool,this.session,this.scope,fn)
  }
  list(){return this.access(list)}
  verifyReport(ref:ReportRef){return this.access(c=>guardReport(c,ref))}
  get(name:string,version?:string){return this.access(c=>get(c,name,version))}
  async command(line:string,signal?:AbortSignal){
    return this.access(async c=>{
      signal?.throwIfAborted()
      const output=await execute(line,{list:()=>list(c),get:name=>get(c,name)})
      signal?.throwIfAborted()
      return output
    })
  }
  put(name:string,bytes:Buffer,signal?:AbortSignal){
    return this.save(name,bytes,signal)
  }
  update(name:string,version:string,bytes:Buffer,signal?:AbortSignal){
    return this.save(name,bytes,signal,version)
  }
  remove(name:string,version:string,signal?:AbortSignal){
    return this.save(name,undefined,signal,version)
  }
  private async save(name:string,bytes:Buffer|undefined,signal?:AbortSignal,version?:string){
    const id=key(name)
    if(bytes)bytes=checked(bytes)
    return this.access(c=>this.write(c,id,name,bytes,signal,version))
  }
  // Only called from an authenticated transaction, with the workspace lock
  // already held while the input revision and result were checked.
  async saveReport(c:Client,name:string,bytes:Buffer){
    const id=key(name)
    await setScope(c,this.session.tenant,this.scope)
    const existing=(await list(c)).find(file=>key(file.name)===id)
    if(existing){
      if(existing.name!==name||!(await get(c,name,existing.version)).equals(bytes))fail(409,'工作区已有同名文件，未覆盖。')
      return existing
    }
    const files=await this.write(c,id,name,checked(bytes))
    return files.find(f=>f.name===name)!
  }
  private async write(c:Client,id:string,name:string,bytes:Buffer|undefined,signal?:AbortSignal,version?:string){
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[this.session.tenant,this.scope])
    signal?.throwIfAborted()
    const files=await list(c)
    const existing=files.find(f=>key(f.name)===id)
    if(version!==existing?.version)fail(409,version?'文件版本已变化，请重新打开。':'已有同名文件，请另存为新名称。')
    if(!bytes){
      if(!existing||!version)fail(404)
      const removed=await c.query('DELETE FROM work_files WHERE key=$1 AND version=$2',[id,version])
      if(!removed.rowCount)fail(409,'文件版本已变化，请重新打开。')
      // Synchronously end the grant. Polling alone cannot distinguish an
      // update from a delete + same-name recreation between two ticks.
      // checkSource locks the file before binding or writing a watch result.
      // If the watch update fails the whole deletion rolls back.
      if((await c.query("SELECT to_regclass('public.studio_watches') AS watches")).rows[0]?.watches){
        await setScope(c,this.session.tenant,'studio-'+this.session.actor)
        await c.query(`UPDATE studio_watches SET lease=NULL,next_at=NULL,
          body=(body-'output'-'next')||jsonb_build_object('status','paused','unread',true,
            'rev',(body->>'rev')::int+1,'updated',$2::text,
            'issue','工作文件已移除。同名文件需要重新授权。')
          WHERE body->>'name'=$1 AND next_at IS NOT NULL`,[existing.name,new Date().toISOString()])
        await setScope(c,this.session.tenant,this.scope)
      }
    }else{
      if(!existing&&files.length>=64||files.reduce((v,f)=>v+f.size,0)-(existing?.size??0)+bytes.length>8*1024*1024)
        fail(422,'文件夹最多保留 64 个文件，总计不超过 8 MB。请先导出并清理旧文件。')
      if(version)await c.query('UPDATE work_files SET data=$1,version=$2 WHERE key=$3 AND version=$4',[bytes,randomUUID(),id,version])
      else await c.query('INSERT INTO work_files(tenant,scope,key,name,data,version) VALUES($1,$2,$3,$4,$5,$6)',
        [this.session.tenant,this.scope,id,name,bytes,randomUUID()])
    }
    // Wake result readers immediately on replacement or deletion. Keep the
    // old calculation as the scheduler's comparison baseline, never in chat.
    if(version)await notify(c,this.session.tenant,'runtime-'+this.session.actor)
    const result=await list(c)
    signal?.throwIfAborted()
    return result
  }
  // Retain lifecycle markers only. No browser text, goals, commands or file contents.
  events(){
    return this.access(async c=>(await c.query<{title:string;at:Date;revision:number|null}>(
      'SELECT title,at,revision FROM work_events ORDER BY seq DESC LIMIT 16')).rows.reverse())
  }
  record(title:string){
    return this.access(async c=>{
      await c.query('INSERT INTO work_events(tenant,scope,title,revision) VALUES($1,$2,$3,$4)',[this.session.tenant,this.scope,title,this.session.rev])
      await c.query('DELETE FROM work_events WHERE seq IN (SELECT seq FROM work_events ORDER BY seq DESC OFFSET 16)')
    })
  }
  reserveForm(id:string,digest:string,signal:AbortSignal,report?:ReportRef){
    return this.access(async c=>{
      signal.throwIfAborted()
      if(report)await guardReport(c,report)
      const saved=await c.query('INSERT INTO work_form_receipts(tenant,scope,id,digest) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [this.session.tenant,this.scope,id,digest])
      signal.throwIfAborted()
      if(saved.rowCount)return
      const {rows:[prior]}=await c.query<{id:string;receipt?:string}>('SELECT id,receipt FROM work_form_receipts WHERE digest=$1',[digest])
      return prior
    })
  }
  confirmForm(id:string,receipt:string){
    return this.access(async c=>{
      await c.query('UPDATE work_form_receipts SET receipt=$1 WHERE id=$2 AND receipt IS NULL',[receipt,id])
    })
  }
  lastForm(){
    return this.access(async c=>(await c.query<{id:string;receipt?:string}>(
      'SELECT id,receipt FROM work_form_receipts ORDER BY at DESC LIMIT 1')).rows[0])
  }
}
