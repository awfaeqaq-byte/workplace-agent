import type {Pool} from 'pg'
import type {LiveInput} from '../../shared/live.ts'
import {textFile} from '../../shared/workspace.ts'
import {checkSession,fail,setScope,type Client,type Context} from '../store.ts'
import {sensitive} from '../chat/content.ts'

type Selection=NonNullable<LiveInput['workFile']>
// This value lives in a private column, never in a job, a public report or a
// team export. A version changes at every edit, a file ID only on recreation.
export type WorkGrant={owner:Context;bindingId:string;seen:string}
export type WorkSnapshot={text:string;version:string}
// The deadline comes from the exact device locked in this transaction. It is
// never saved with a grant or reused for a later run.
type WorkAccess={grant:WorkGrant;deadline?:string}
type FileRow={id:string;version:string;data?:Buffer}

function safeText(data?:Buffer){
  if(!data||data.length>120_004)return
  try{
    const text=new TextDecoder('utf-8',{fatal:true}).decode(data).replace(/\r\n?/g,'\n').trim()
    if(text&&text.length<=30_000&&!text.includes('\0')&&!sensitive(text))return text
  }catch{/* Invalid UTF-8 is not a usable source. */}
}

async function file(c:Client,owner:Context,name:string,requested:{version:string}|{bindingId:string},read:boolean,deadline='infinity'){
  await setScope(c,owner.tenant,'computer-'+owner.actor)
  const byVersion='version' in requested
  // A file edit can hold the row past device expiry. Apply the time check
  // after taking the share lock, before bytes or version leave PostgreSQL.
  const {rows:[row]}=await c.query<FileRow>(`WITH held AS MATERIALIZED (
      SELECT live_file_id AS id, version${read?',data':''}
      FROM work_files WHERE key=$1 AND name=$2 AND ${byVersion?'version':'live_file_id'}=$3 FOR SHARE
    ) SELECT * FROM held WHERE $4::timestamptz>clock_timestamp()`,
    [name.normalize('NFC').toLowerCase(),name,byVersion?requested.version:requested.bindingId,deadline])
  await setScope(c,owner.tenant,'live-'+owner.actor)
  return row
}

export async function bindWorkFile(c:Client,s:Context,selection:Selection):Promise<WorkGrant>{
  if(s.actor==='guest'||s.actor==='status')fail(403,'当前身份不能持续读取文件。')
  if(!selection.confirmed||!textFile.test(selection.name)||sensitive(selection.name))fail(422,'请重新选择工作文件并确认读取范围。')
  const owner:Context={tenant:s.tenant,actor:s.actor,rev:s.rev,device:s.device}
  const current=await file(c,owner,selection.name,selection,true)
  if(!current)fail(409,'文件已更新或移除，请刷新文件列表并重新确认版本。')
  if(!safeText(current.data))fail(422,'请选择不含凭据且不超过 30,000 字的 UTF-8 工作文件。')
  return {owner,bindingId:current.id,seen:current.version}
}

// Run before narrowing to the row-level-security scope. Invalid credentials
// are an expected reason to pause. Storage failures must roll back normally.
export async function sourceAuthority(c:Client,tenant:string,scope:string,grant?:WorkGrant|null):Promise<WorkAccess|undefined>{
  if(!grant||grant.owner.tenant!==tenant||'live-'+grant.owner.actor!==scope)return
  try{
    return {grant,deadline:await checkSession(c,grant.owner)}
  }catch(e){
    if([401,403,409].includes((e as {statusCode?:number}).statusCode??0))return
    throw e
  }
}
export async function workSnapshot(c:Client,selection:Selection,{grant,deadline}:WorkAccess):Promise<WorkSnapshot|undefined>{
  const current=await file(c,grant.owner,selection.name,grant,true,deadline)
  const text=safeText(current?.data)
  if(text)return {text,version:current.version}
}
export async function workVersion(c:Client,selection:Selection,{grant,deadline}:WorkAccess){
  return (await file(c,grant.owner,selection.name,grant,false,deadline))?.version
}
export async function saveGrant(c:Client,id:string,value:WorkGrant|null){
  await c.query('UPDATE live_jobs SET work_binding=$1 WHERE id=$2',[value,id])
}

// Compare only identity/version metadata. Ordinary changes wait for the
// existing cadence unless the user explicitly selected early file checks.
export async function pendingWorkFiles(pool:Pool){
  return (await pool.query<{id:string}>(`
    SELECT j.id FROM live_jobs j
    LEFT JOIN work_files f ON f.live_file_id=(j.work_binding->>'bindingId')::uuid
      AND f.tenant=j.tenant AND f.scope='computer-'||(j.work_binding#>>'{owner,actor}')
    LEFT JOIN sessions s ON s.id=j.tenant AND s.actor=j.work_binding#>>'{owner,actor}'
      AND s.rev=(j.work_binding#>>'{owner,rev}')::int
    LEFT JOIN team_devices d ON d.id=(j.work_binding#>>'{owner,device}')::uuid
      AND d.tenant=j.tenant AND d.actor=j.work_binding#>>'{owner,actor}'
      AND d.rev=(j.work_binding#>>'{owner,rev}')::int AND d.ended_at IS NULL AND d.expires_at>clock_timestamp()
    WHERE j.work_binding IS NOT NULL AND (
      f.version IS NULL OR CASE WHEN j.work_binding#>>'{owner,device}' IS NULL THEN s.id IS NULL ELSE d.id IS NULL END
      OR (j.ready_at IS NOT NULL AND
        j.body->>'status' IN ('active','failed') AND j.body->>'onFileChange'='true'
        AND j.body->>'fileCheckAt' IS NULL AND f.version::text<>j.work_binding->>'seen'
      ))
    ORDER BY j.ready_at,j.id LIMIT 64`)).rows
}
