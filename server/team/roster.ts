import type {Pool} from 'pg'
import {teamRoles,type TeamRole} from '../../shared/team.ts'
import {tx,type Client,type Context} from '../store.ts'
import {assertTeamDeadline,validateTeamSession} from './session.ts'

export type MemberDevice={id:string;actor:TeamRole;rev:number;expires:Date}

// All changes to a team's devices take the same space lock for UPDATE first.
// Keep it through the operation, including its final delivery check. A closed
// browser remains a legitimate recipient; an invitation is not a member.
export async function withTeamRoster<T>(pool:Pool,s:Context,work:(c:Client,devices:MemberDevice[],deadline:string)=>Promise<T>){
  return tx(pool,async c=>{
    await c.query('SELECT tenant FROM team_spaces WHERE tenant=$1 FOR SHARE',[s.tenant])
    const deadline=await validateTeamSession(c,s)
    const {rows}=await c.query<MemberDevice>(
      'SELECT id,actor,rev,expires_at AS expires FROM team_devices WHERE tenant=$1 AND actor=ANY($2::text[]) '+
      'AND ended_at IS NULL AND expires_at>clock_timestamp() FOR SHARE',[s.tenant,teamRoles])
    const result=await work(c,rows,deadline)
    // A different device on this role cannot extend the caller's authority.
    await assertTeamDeadline(c,deadline)
    return result
  })
}

export function otherTeamRoles(devices:MemberDevice[],s:Context,now=Date.now()){
  return teamRoles.filter(role=>role!==s.actor&&devices.some(d=>d.actor===role&&d.expires.getTime()>now))
}
