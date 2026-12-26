import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {z} from 'zod'
import {teamRoles} from '../../shared/team.ts'
import {initSchema,tx} from '../store.ts'
import {initLiveStore} from '../live/store.ts'
import {initHandoffs} from '../live/handoff.ts'
import {initBridge} from '../bridge/store.ts'
import {initWorkFiles} from '../agent/files.ts'
import {initStudio} from '../kernel/store.ts'
import {codeHash,grants,initTeams} from './session.ts'

// Fixed, explicit allowlist. SQL identifiers never come from the file.
// A new release must decide explicitly how to migrate each new field.
const columns={
  team_spaces:'tenant,name,owner_actor,created_at',
  team_devices:'tenant,actor',
  flows:'tenant,scope,rev,body,updated_at',
  live_jobs:'tenant,scope,id,body',
  live_handoffs:'id,tenant,job,source_rev,sender,recipient,question,excerpt,reply,rev,status,expires,updated',
  bridge_events:'tenant,scope,job,target,event,version,state,claimed_rev,at,processed',
  bridge_out:'id,tenant,scope,job,case_id,source_rev,kind,target,message,digest,endpoint,status,rev,receipt,note,expires,updated,next_at,report',
  bridge_audit:'tenant,scope,ref,detail,at',
  work_files:'tenant,scope,key,name,data,version',
  work_events:'tenant,scope,seq,at,title,revision',
  work_form_receipts:'tenant,scope,id,digest,receipt,at',
  studio_skills:'id,tenant,scope,body',
} as const
type Table=keyof typeof columns
const tables=Object.keys(columns) as Table[]
const optional=new Set<Table>(['work_files','work_events','work_form_receipts','studio_skills'])
type Row=Record<string,unknown>&{tenant:string}
export type Snapshot={version:1;createdAt:string;data:Record<Table,Row[]>}
export type Recovery={name:string;actor:string;code:string}
const team=z.enum(teamRoles)
const invalid=():never=>{throw Error('数据包不完整、包含无法识别的字段或版本不兼容。')}

export function validateSnapshot(raw:unknown):Snapshot{
  const envelope=z.strictObject({version:z.literal(1),createdAt:z.iso.datetime(),data:z.record(z.string(),z.unknown())}).safeParse(raw)
  if(!envelope.success)invalid()
  const snapshot=raw as Snapshot
  // Version 1 originally lacked form receipts and attached bridge reports.
  // Fill only these legacy fields and keep rejecting unknown keys.
  if(!Object.hasOwn(snapshot.data,'work_form_receipts'))snapshot.data.work_form_receipts=[]
  if(Object.keys(snapshot.data).length!==tables.length)invalid()
  const teams=new Set<string>()
  for(const table of tables){
    const expected=columns[table].split(',').sort().join(',')
    if(!Array.isArray(snapshot.data[table]))invalid()
    for(const row of snapshot.data[table]){
      if(!row||typeof row!=='object'||Array.isArray(row))invalid()
      if(table==='bridge_out'&&!Object.hasOwn(row,'report'))row.report=null
      if(Object.keys(row).sort().join(',')!==expected)invalid()
      if(table==='team_spaces'){
        if(!/^team-[a-f0-9-]{36}$/.test(row.tenant)||teams.has(row.tenant)||!team.safeParse(row.owner_actor).success||
          typeof row.name!=='string'||row.name.length>40||/[\p{Cc}\p{Cf}]/u.test(row.name))invalid()
        teams.add(row.tenant)
      }
      if(!teams.has(row.tenant))invalid()
      if(table==='team_devices'&&!team.safeParse(row.actor).success)invalid()
      if('scope' in row&&typeof row.scope!=='string')invalid()
      if('body' in row&&(!row.body||typeof row.body!=='object'||Array.isArray(row.body)))invalid()
      if(table==='live_jobs'&&(row.body as {id?:string}).id!==row.id)invalid()
    }
  }
  if(!teams.size)invalid()
  return snapshot
}

export async function snapshotTeams(pool:Pool):Promise<Snapshot>{
  return tx(pool,async c=>{
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const data={} as Snapshot['data']
    let bytes=0
    for(const table of tables){
      data[table]=[]
      if(optional.has(table)&&!(await c.query('SELECT to_regclass($1) AS rel',[table])).rows[0].rel)continue
      let projection=(table==='team_devices'?'DISTINCT ':'')+columns[table]
      if(table==='bridge_out'&&!(await c.query("SELECT 1 FROM pg_attribute WHERE attrelid='bridge_out'::regclass AND attname='report' AND NOT attisdropped")).rowCount)
        projection=projection.replace(/,report$/,',NULL::jsonb AS report')
      const condition=table==='flows'?" AND (scope LIKE 'companion-%' OR scope LIKE 'conversation-%')":''
      await c.query(`DECLARE nexus_snapshot NO SCROLL CURSOR FOR SELECT to_jsonb(t) AS row FROM
        (SELECT `+projection+' FROM '+table+' WHERE tenant IN (SELECT tenant FROM team_spaces)'+condition+') t')
      try{
        for(;;){
          const part=await c.query<{row:Row}>('FETCH FORWARD 24 FROM nexus_snapshot')
          if(!part.rowCount)break
          for(const {row} of part.rows){
            bytes+=Buffer.byteLength(JSON.stringify(row))
            if(bytes>128*1024*1024)throw Error('团队数据超过 128 MiB，请联系管理员分库归档。')
            data[table].push(row)
          }
        }
      }finally{await c.query('CLOSE nexus_snapshot')}
    }
    if(!data.team_spaces.length)throw Error('此目录中没有独立团队工作区。')
    return validateSnapshot({version:1,createdAt:new Date().toISOString(),data})
  })
}

export function summary(snapshot:Snapshot){
  return '快照时间 '+snapshot.createdAt+' · '+snapshot.data.team_spaces.length+' 个团队 · '+snapshot.data.live_jobs.length+
    ' 项职责 · '+snapshot.data.live_handoffs.length+' 条岗位协作 · '+snapshot.data.work_files.length+' 个工作文件 · '+
    snapshot.data.studio_skills.length+' 项技能'
}

function safeRestore(table:Table,row:Row):Row{
  if(table==='live_jobs'){
    const body={...(row.body as Record<string,unknown>)}
    if(body.status!=='revoked')body.status='paused'
    body.rev=Number(body.rev)+1
    body.nextAt=null
    delete body.approved
    // Device grants and the original file identity are intentionally absent
    // from a backup. An identically named file is a new source after restore.
    if(body.workFile&&body.status!=='revoked'){
      body.bindingLost=true
      body.bindingLostAt=new Date().toISOString()
    }
    delete body.fileCheckAt
    delete body.onFileChange
    return {...row,body}
  }
  if(table==='flows'&&String(row.scope).startsWith('companion-')){
    const body={...(row.body as Record<string,unknown>)}
    body.settings={...(body.settings as object),collect:false,decisions:false,recall:false}
    delete body.nextAt
    delete body.fromChat
    delete body.fromDecision
    return {...row,body,rev:Number(row.rev)+1}
  }
  if(table==='bridge_out'){
    const status=row.status==='preview'?'cancelled':['sending','pending'].includes(String(row.status))?'unknown':row.status
    return {...row,status,next_at:null,rev:Number(row.rev)+1}
  }
  if(table==='bridge_events')return {...row,processed:true}
  if(table==='studio_skills'){
    const skill=row.body as {rev?:number;from?:string}
    const {from:_from,...rest}=skill
    return {...row,body:{...rest,rev:(skill.rev??0)+1,enabled:false}}
  }
  return row
}

// Only initialize schemas. No HTTP handler, browser, runner or outbound
// reconciliation process may start during a restore.
export async function restoreTeams(pool:Pool,snapshot:Snapshot){
  validateSnapshot(snapshot)
  if((await pool.query("SELECT to_regclass('public.sessions') AS rel")).rows[0].rel)
    throw Error('恢复必须使用全新的空数据库。')
  await initSchema(pool)
  await initTeams(pool)
  await initLiveStore(pool)
  await initHandoffs(pool)
  await initBridge(pool)
  await initWorkFiles(pool)
  await initStudio(pool)
  return tx(pool,async c=>{
    const codes:Recovery[]=[]
    for(const space of snapshot.data.team_spaces){
      const code=grants('NR')
      await c.query("INSERT INTO sessions(id,actor) VALUES($1,'team')",[space.tenant])
      await c.query('INSERT INTO team_spaces(tenant,name,owner_actor,created_at,recovery_hash) VALUES($1,$2,$3,$4,$5)',
        [space.tenant,space.name,space.owner_actor,space.created_at,codeHash(code)])
      codes.push({name:String(space.name),actor:String(space.owner_actor),code})
    }
    // Retired markers let the owner explicitly reconfirm returning members
    // without restoring a single device ID, invitation or authentication hash.
    for(const {tenant,actor} of snapshot.data.team_devices){
      await c.query(`INSERT INTO team_devices(id,tenant,actor,label,secure,ended_at) VALUES ($1,$2,$3,'恢复前的岗位',false,clock_timestamp())`,[randomUUID(),tenant,actor])
    }
    for(const table of tables){
      if(table==='team_spaces'||table==='team_devices')continue
      const rows=snapshot.data[table]
      for(let offset=0;offset<rows.length;offset+=32){
        const batch=rows.slice(offset,offset+32).map(row=>safeRestore(table,row))
        const sql='INSERT INTO '+table+'('+columns[table]+') SELECT '+columns[table]+' FROM jsonb_populate_recordset(NULL::'+table+',$1::jsonb)'
        const written=await c.query(sql,[JSON.stringify(batch)])
        if(written.rowCount!==batch.length)invalid()
      }
    }
    await c.query("SELECT setval('work_events_seq_seq',COALESCE(MAX(seq),1),MAX(seq) IS NOT NULL) FROM work_events")
    return codes
  })
}
