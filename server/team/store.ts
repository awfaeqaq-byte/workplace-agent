import {revokeStudioDevice} from '../kernel/revoke.ts'
import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {TeamAction,TeamDevice,TeamInvitation,TeamResult,TeamRole,TeamView} from '../../shared/team.ts'
import {fail,notify,tx,type Client,type Context} from '../store.ts'
import {attach,codeHash,cookie,grants,validateTeamSession} from './session.ts'

type Space={owner:TeamRole;hasRecovery:boolean}
type Jar=ReturnType<typeof cookie>
type Expire=(s:Context)=>unknown
type DeviceRow=Omit<TeamDevice,'createdAt'|'expiresAt'>&{created:Date;expires:Date}
type GrantRow=Omit<TeamInvitation,'expiresAt'>&{expires:Date}
const denied=()=>fail(401,'此凭证已使用、已撤销或已到期，请联系签发人。')
const invite=(r:GrantRow):TeamInvitation=>({id:r.id,actor:r.actor,kind:r.kind,expiresAt:r.expires.toISOString()})

// All membership changes take the space lock before locking any device or
// invitation. A concurrent revoke and redeem are therefore serializable.
async function space(c:Client,tenant:string,write:boolean):Promise<Space>{
  const result=await c.query<Space>('SELECT owner_actor AS owner,recovery_hash IS NOT NULL AS "hasRecovery" FROM team_spaces WHERE tenant=$1 FOR '+(write?'UPDATE':'SHARE'),[tenant])
  return result.rows[0]??fail(401)
}

async function end(c:Client,s:Pick<Context,'tenant'>,id:string){
  const {rows}=await c.query<Context>(`UPDATE team_devices SET ended_at=clock_timestamp(),token_hash=NULL
    WHERE tenant=$1 AND id=$2 AND ended_at IS NULL RETURNING id AS device,tenant,actor,rev`,[s.tenant,id])
  if(!rows[0])fail(409,'设备状态已变更。')
  await c.query('DELETE FROM team_invites WHERE tenant=$1 AND issuer=$2',[s.tenant,id])
  await revokeStudioDevice(c,rows[0])
  await notify(c,s.tenant,'identity-'+rows[0].rev)
  return rows[0]
}

export function createSpace(pool:Pool,s:Context,cmd:Extract<TeamAction,{op:'create'}>,jar:Jar){
  return tx(pool,async c=>{
    const demo=await c.query('SELECT id FROM sessions WHERE id=$1 AND actor=$2 AND rev=$3 FOR SHARE',[s.tenant,s.actor,s.rev])
    if(!demo.rowCount||s.device)fail(403)
    const tenant='team-'+randomUUID()
    await c.query("INSERT INTO sessions(id,actor) VALUES ($1,'team')",[tenant])
    await c.query('INSERT INTO team_spaces(tenant,name,owner_actor) VALUES($1,$2,$3)',[tenant,cmd.name,cmd.actor])
    return attach(c,tenant,cmd.actor,cmd.label,jar)
  })
}

export async function redeem(pool:Pool,code:string,label:string,jar:Jar,expire:Expire){
  const terminated:Context[]=[]
  const result=await tx(pool,async c=>{
    const recovery=code.startsWith('NR-'),hash=codeHash(code)
    const lookup=recovery?'SELECT tenant FROM team_spaces WHERE recovery_hash=$1':
      'SELECT tenant FROM team_invites WHERE code_hash=$1'
    const tenant=(await c.query<{tenant:string}>(lookup,[hash])).rows[0]?.tenant
    if(!tenant)return denied()
    const team=await space(c,tenant,true)
    if(recovery){
      // Owner-only offline recovery consumes the secret and rotates every
      // previous administrator login. A member cannot mint this credential.
      const used=await c.query('UPDATE team_spaces SET recovery_hash=NULL WHERE tenant=$1 AND recovery_hash=$2',[tenant,hash])
      if(!used.rowCount)return denied()
      const old=await c.query<{id:string}>('SELECT id FROM team_devices WHERE tenant=$1 AND actor=$2 AND ended_at IS NULL',[tenant,team.owner])
      for(const device of old.rows)terminated.push(await end(c,{tenant},device.id))
      return attach(c,tenant,team.owner,label,jar)
    }
    const grant=await c.query<{actor:TeamRole}>(`
      DELETE FROM team_invites i USING team_devices d WHERE i.tenant=$1 AND i.code_hash=$2
      AND i.expires_at>clock_timestamp() AND d.tenant=i.tenant AND d.id=i.issuer
      AND d.ended_at IS NULL AND d.expires_at>clock_timestamp()
      AND ((i.kind='invite' AND d.actor=$3 AND i.actor<>$3) OR (i.kind='pair' AND i.actor=d.actor))
      RETURNING i.actor`,[tenant,hash,team.owner])
    if(!grant.rowCount)return denied()
    return attach(c,tenant,grant.rows[0].actor,label,jar)
  })
  await Promise.allSettled(terminated.map(async s=>expire(s)))
  return result
}

async function devices(c:Client,s:Context,owner:boolean){
  const {rows}=await c.query<DeviceRow>(`SELECT id,label AS name,actor,created_at AS created,expires_at AS expires
    FROM team_devices WHERE tenant=$1 AND ($2 OR actor=$3) AND ended_at IS NULL AND expires_at>clock_timestamp()
    ORDER BY created_at DESC`,[s.tenant,owner,s.actor])
  return rows.map(r=>({id:r.id,actor:r.actor,name:r.name,createdAt:r.created.toISOString(),expiresAt:r.expires.toISOString()}))
}

export function teamView(pool:Pool,s:Context):Promise<TeamView>{
  return tx(pool,async c=>{
    const team=await space(c,s.tenant,false)
    await validateTeamSession(c,s)
    const owner=s.actor===team.owner
    const list=await devices(c,s,owner)
    const {rows}=await c.query<GrantRow>(`SELECT i.id,i.actor,i.kind,i.expires_at AS expires
      FROM team_invites i JOIN team_devices d ON d.id=i.issuer AND d.tenant=i.tenant
      WHERE i.tenant=$1 AND ($2 OR i.actor=$3) AND i.expires_at>clock_timestamp()
        AND d.ended_at IS NULL AND d.expires_at>clock_timestamp() ORDER BY i.expires_at`,[s.tenant,owner,s.actor])
    const past=owner?(await c.query<{actor:TeamRole}>('SELECT DISTINCT actor FROM team_devices WHERE tenant=$1',[s.tenant])).rows:[]
    return {...(owner?{tenant:s.tenant}:{}),devices:list,invites:rows.map(invite),hasRecovery:owner&&team.hasRecovery,
      retired:past.map(r=>r.actor).filter(a=>!list.some(d=>d.actor===a))}
  })
}

export async function changeTeam(pool:Pool,s:Context,cmd:TeamAction,expire:Expire):Promise<TeamResult>{
  let terminated:Context|undefined
  const result=await tx<TeamResult>(pool,async c=>{
    const team=await space(c,s.tenant,true)
    await validateTeamSession(c,s)
    const owner=s.actor===team.owner
    if(cmd.op==='recovery'){
      if(!owner)fail(403,'只有管理员可以生成恢复码。')
      const code=grants('NR')
      await c.query('UPDATE team_spaces SET recovery_hash=$1 WHERE tenant=$2',[codeHash(code),s.tenant])
      return {code}
    }
    if(cmd.op==='invite'||cmd.op==='pair'){
      if(cmd.op==='invite'&&!owner)fail(403,'只有管理员可以邀请新岗位。')
      const actor=cmd.op==='invite'?cmd.actor:s.actor as TeamRole
      if(cmd.op==='invite'){
        if(actor===team.owner)fail(403,'管理员只能用配对码添加自己的设备。')
        const history=await c.query(`SELECT (ended_at IS NULL AND expires_at>clock_timestamp()) AS active
          FROM team_devices WHERE tenant=$1 AND actor=$2`,[s.tenant,actor])
        if(history.rows.some(d=>d.active))fail(409,'这个岗位已有设备，请让本人配对。')
        if(history.rows.length&&!cmd.restore)fail(409,'该岗位有历史资料，重新邀请前请核实是原成员。')
      }
      const code=grants('NX')
      await c.query('DELETE FROM team_invites WHERE tenant=$1 AND actor=$2',[s.tenant,actor])
      const grant=await c.query<GrantRow>(`INSERT INTO team_invites(id,tenant,actor,kind,issuer,code_hash)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,actor,kind,expires_at AS expires`,
        [randomUUID(),s.tenant,actor,cmd.op,s.device,codeHash(code)])
      return {code,grant:invite(grant.rows[0])}
    }
    if(cmd.op==='cancel'){
      const cancelled=await c.query('DELETE FROM team_invites WHERE tenant=$1 AND id=$2 AND ($3 OR actor=$4)',[s.tenant,cmd.id,owner,s.actor])
      if(!cancelled.rowCount)fail(404)
      return {}
    }
    if(cmd.op==='logout'||cmd.op==='revoke'){
      const id=cmd.op==='logout'?s.device!:cmd.id
      if(cmd.op==='revoke'&&id===s.device)fail(422,'请使用退出本设备。')
      const list=await devices(c,s,owner)
      if(!list.some(d=>d.id===id))fail(404)
      if(cmd.op==='logout'&&owner&&!cmd.allowLoss&&!team.hasRecovery&&list.filter(d=>d.actor===s.actor).length===1)
        fail(409,'这是最后一台管理设备，请先保存离线恢复码。')
      terminated=await end(c,s,id)
      return {reload:cmd.op==='logout'}
    }
    return fail(400)
  })
  if(terminated)await Promise.allSettled([Promise.resolve().then(()=>expire(terminated!))])
  return result
}
