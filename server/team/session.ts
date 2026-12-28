import {createHash,randomBytes,randomUUID} from 'node:crypto'
import type {FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {fail,type Client,type Context} from '../store.ts'
import type {TeamIdentity,TeamRole} from '../../shared/team.ts'

// Identity tables belong to the local auth service. The RLS desk role has no
// grants on them. Its data scope is applied only after checking this device.
export async function initTeams(pool:Pool){
  await pool.query(`
    CREATE SEQUENCE IF NOT EXISTS team_revision AS integer START WITH 1000000;
    CREATE TABLE IF NOT EXISTS team_spaces(
      tenant text PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      name text NOT NULL,owner_actor text NOT NULL,recovery_hash text UNIQUE,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE TABLE IF NOT EXISTS team_devices(
      id uuid PRIMARY KEY,tenant text NOT NULL REFERENCES team_spaces(tenant) ON DELETE CASCADE,
      actor text NOT NULL,label text NOT NULL,
      rev integer NOT NULL UNIQUE DEFAULT nextval('team_revision'),
      token_hash text UNIQUE,secure boolean NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 days',ended_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS team_device_actor ON team_devices(tenant,actor,expires_at);
    CREATE TABLE IF NOT EXISTS team_invites(
      id uuid PRIMARY KEY,tenant text NOT NULL REFERENCES team_spaces(tenant) ON DELETE CASCADE,
      actor text NOT NULL,kind text NOT NULL CHECK(kind IN ('pair','invite')),
      issuer uuid NOT NULL REFERENCES team_devices(id) ON DELETE CASCADE,
      code_hash text NOT NULL UNIQUE,expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '10 minutes',
      UNIQUE(tenant,actor)
    );
    REVOKE ALL ON team_devices,team_spaces,team_invites,team_revision FROM PUBLIC,nexus_desk;
  `)
}

const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
export const codeHash=(value:string)=>hash('nexus-team-code-v1|'+value)
export const grants=(prefix:'NX'|'NR')=>prefix+'-'+randomBytes(20).toString('hex').toUpperCase().match(/.{5}/g)!.join('-')

export function cookie(req:FastifyRequest,key:string){
  const origin=process.env.NEXUS_PUBLIC_ORIGIN
  const secure=!!origin&&new URL(origin).host===req.headers.host
  const domain=(secure?'https':'http')+'|'+req.headers.host+'|'+key
  const name=(secure?'__Secure-':'')+'nexus_team_'+hash(domain).slice(0,20)
  return {name,secure,digest:(token:string)=>hash('nexus-device-v1|'+domain+'|'+token),
    attrs:{secure,httpOnly:true,sameSite:'strict',path:'/v1'} as const}
}

export type TeamSession=Context&{team:TeamIdentity;device:string}
type IdentityRow={tenant:string;actor:TeamRole;device:string;rev:number;name:string;owner:boolean;expires:Date}
export async function readTeamIdentity(pool:Pool,req:FastifyRequest,key:string):Promise<TeamSession|null|undefined>{
  const jar=cookie(req,key)
  const raw=req.cookies[jar.name]
  if(raw===undefined)return
  if(!/^[a-f0-9]{64}$/.test(raw))return null
  const result=await pool.query<IdentityRow>(`
    SELECT d.tenant,d.actor,d.id AS device,d.rev,t.name,t.owner_actor=d.actor AS owner,d.expires_at AS expires
    FROM team_devices d JOIN team_spaces t ON t.tenant=d.tenant
    WHERE d.token_hash=$1 AND d.secure=$2 AND d.ended_at IS NULL AND d.expires_at>clock_timestamp()`,[jar.digest(raw),jar.secure])
  const row=result.rows[0]
  if(!row)return null
  const {actor,rev,tenant,name,owner,device,expires}=row
  return {actor,rev,tenant,device,team:{name,owner,device,expiresAt:expires.toISOString(),secure:jar.secure}}
}

const expired='设备已退出、已撤销或已到期，请重新登录。'
export async function validateTeamSession(c:Client,s:Context){
  if(!s.device)fail(401)
  // An ordinary WHERE can evaluate the clock before FOR SHARE waits. First
  // obtain the row, then test its actual deadline, at database precision.
  const {rows:[row]}=await c.query<{deadline:string}>(`WITH locked AS MATERIALIZED (
    SELECT expires_at FROM team_devices
    WHERE id=$1 AND tenant=$2 AND actor=$3 AND rev=$4 AND ended_at IS NULL FOR SHARE
  ) SELECT expires_at::text AS deadline FROM locked WHERE expires_at>clock_timestamp()`,
  [s.device,s.tenant,s.actor,s.rev])
  if(!row)fail(401,expired)
  return row.deadline
}

// The share lock excludes revocation and replacement, but not time passing.
// This also works after SET LOCAL ROLE without revealing identity tables.
export async function assertTeamDeadline(c:Client,deadline:string){
  const check=await c.query('SELECT 1 WHERE $1::timestamptz>clock_timestamp()',[deadline])
  if(!check.rowCount)fail(401,expired)
}

export async function attach(c:Client,tenant:string,actor:TeamRole,name:string,jar:ReturnType<typeof cookie>){
  const token=randomBytes(32).toString('hex')
  const count=await c.query(`SELECT id FROM team_devices WHERE tenant=$1 AND actor=$2
    AND ended_at IS NULL AND expires_at>clock_timestamp()`,[tenant,actor])
  if((count.rowCount??0)>=8)fail(422,'同一岗位最多保留 8 台设备，请先撤销空闲设备。')
  await c.query(`INSERT INTO team_devices(id,tenant,actor,label,token_hash,secure)
    VALUES ($1,$2,$3,$4,$5,$6)`,[randomUUID(),tenant,actor,name,jar.digest(token),jar.secure])
  return token
}
