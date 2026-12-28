import {assertTeamDeadline,validateTeamSession} from './team/session.ts'
import type { Pool, PoolClient } from 'pg'
import { readFile } from 'node:fs/promises'
import type { Actor } from '../shared/flows.ts'

export type Client = PoolClient
export type Context = {tenant:string, actor:Actor, rev:number, device?:string}
export function fail(code:number,message='没有可用记录'): never {
  throw Object.assign(new Error(message), {statusCode:code})
}

export async function initSchema(pool:Pool) {
  const sql=await readFile(new URL('schema.sql',import.meta.url),'utf8')
  await tx(pool,async c=>{await c.query(sql)})
}
export async function tx<T>(pool:Pool,fn:(c:Client)=>Promise<T>):Promise<T>{
  const c=await pool.connect()
  try{
    await c.query('BEGIN')
    const value=await fn(c)
    await c.query('COMMIT')
    return value
  }catch(e){
    await c.query('ROLLBACK').catch(()=>{})
    throw e
  }finally{ c.release() }
}
export async function setScope(c:Client,tenant:string,scope:string) {
  await c.query('SET LOCAL ROLE nexus_desk')
  await c.query("SELECT set_config('nexus.tenant',$1,true),set_config('nexus.scope',$2,true)",[tenant,scope])
}
// Lock the original authority during a short local transaction. A scheduled
// read must pass exactly the same check as a request from that device.
export async function checkSession(c:Client,session:Context){
  if(session.device)return validateTeamSession(c,session)
  const s=await c.query('SELECT actor,rev FROM sessions WHERE id=$1 FOR SHARE',[session.tenant])
  if(!s.rowCount||s.rows[0].rev!==session.rev||s.rows[0].actor!==session.actor)fail(409,'身份已切换，请重新读取')
}
export async function scoped<T>(pool:Pool,session:Context,scope:string,fn:(c:Client,deadline:string|undefined)=>Promise<T>):Promise<T>{
  return tx(pool,async c=>{
    const deadline=await checkSession(c,session)
    await setScope(c,session.tenant,scope)
    const result=await fn(c,deadline)
    if(deadline)await assertTeamDeadline(c,deadline)
    return result
  })
}
export async function record(c:Client,tenant:string,scope:string,generation:string|null,at:number|null,kind:string,title:string,detail:string,extra:object={}) {
  await c.query('INSERT INTO activity (tenant,scope,generation,at_min,kind,title,detail,extra) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [tenant,scope,generation,at,kind,title,detail,extra])
}
export async function notify(c:Client,tenant:string,scope:string){
  // NOTIFY is delivered only after the surrounding transaction has committed.
  await c.query("SELECT pg_notify('nexus_changes',$1)",[JSON.stringify({tenant,scope})])
}
