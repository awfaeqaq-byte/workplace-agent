import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { scoped, fail, record, notify, type Client, type Context } from './store.ts'
import * as meeting from './flows/meeting.ts'
import * as pricing from './flows/pricing.ts'
import * as market from './flows/market.ts'
import * as evaluation from './flows/evaluation.ts'
import * as oa from './flows/oa.ts'
import * as bid from './flows/bid.ts'
import * as memory from './flows/memory.ts'
import * as discovery from './flows/discovery.ts'
import * as policy from './flows/policy.ts'
import * as supply from './flows/supply.ts'
import { hasScope,load } from './sales.ts'
import { sourceData } from './samples.ts'
import { setScope } from './store.ts'
import { clock } from '../shared/sales.ts'

type Flow = { initial:()=>any; view:(state:any,actor:string)=>object|null
  apply:(state:any,cmd:Record<string,unknown>,actor:string)=>any }
const modules:Record<string,Flow>={meeting,pricing,market,evaluation,oa:{...oa,view:oa.desk},bid,memory,discovery,policy,supply}
export const keys=Object.keys(modules)
const newFlow=(name:string,mod:Flow)=>{
  const value=mod.initial()
  if(name==='bid'||name==='supply')value.outboxGroup=randomUUID()
  return value
}
const validate=(scope:string)=>{
  if(!Object.hasOwn(modules,scope))fail(404)
  return modules[scope]
}
export const envelope=z.strictObject({rev:z.number().int().min(1),cmd:z.record(z.string(),z.unknown())})
export async function row(c:Client,s:Context,scope:string,lock=false) {
  const mod=validate(scope)
  const query='SELECT * FROM flows WHERE scope=$1'+(lock?' FOR UPDATE':'')
  let r=await c.query(query,[scope])
  if(!r.rowCount){
    await c.query('INSERT INTO flows(tenant,scope,body) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',[s.tenant,scope,newFlow(scope,mod)])
    r=await c.query(query,[scope])
  }
  return {mod,state:r.rows[0].body,rev:r.rows[0].rev as number}
}

async function storeChanges(c:Client,s:Context,scope:string,prior:any,next:any,action:string){
  if(prior===next || isDeepStrictEqual(prior,next))return false
  const u=await c.query('UPDATE flows SET body=$1,rev=rev+1,updated_at=clock_timestamp() WHERE scope=$2',[next,scope])
  if(u.rowCount!==1)fail(409,'请重读最新工作区')
  if((scope==='bid'||scope==='supply') && next.outbox?.length){
    // Project the same transaction into a durable outbox index for reconciliation.
    for (const entry of next.outbox){
      const ref=entry.actionId+'-'+(next.outboxGroup??'demo')
      await c.query(`INSERT INTO deliveries(tenant,scope,ref,payload) VALUES($1,$2,$3,$4)
        ON CONFLICT(tenant,scope,ref) DO UPDATE SET payload=excluded.payload`,[s.tenant,scope,ref,entry])
    }
  }
  await record(c,s.tenant,scope,null,null,'flow',action.slice(0,64),'已保存业务状态',{actor:s.actor})
  await notify(c,s.tenant,scope)
  return true
}
export async function flowView(pool:Pool,s:Context,scope:string) {
  validate(scope)
  return scoped(pool,s,scope,async c=>{
    const {mod,state,rev}=await row(c,s,scope)
    const data=mod.view(state,s.actor)
    if(!data)fail(404)
    if(scope==='oa' && 'surface' in data && data.surface==='status')return {data,rev:0}
    if(scope==='memory'){
      await setScope(c,s.tenant,'sales')
      const task=await load(c,'share')
      const owned=hasScope(task)
      const paired=memory.bind(state,task.generation,owned&&task.body.config.subject==='ORG-7'&&task.body.rosterReady,Math.floor(task.sim_min/1440))
      const accessible=owned && paired.readonlyShare
      const filtered=memory.view(paired,s.actor)!
      return {data:{...filtered,owned,answer:owned?paired.answer:'当前无可用的客户委托。',
        progress:accessible?task.body.result.reason:null,next:accessible && task.due_at?clock(task.due_at):null},rev}
    }
    return {rev,data}
  })
}
export async function changeFlow(pool:Pool,s:Context,scope:string,raw:unknown,reset=false) {
  validate(scope)
  return scoped(pool,s,scope,async c=>{
    const {mod,state,rev}=await row(c,s,scope,true)
    const visible=mod.view(state,s.actor)
    if(!visible)fail(404)
    if(scope==='oa' && 'surface' in visible && visible.surface==='status')fail(403,'当前只允许查看状态')
    const {rev:expected,cmd}=envelope.parse(raw)
    if(reset && s.actor!=='director')fail(403,'请切换到演示员后重置')
    if(expected!==rev)fail(409,'记录已更新，请核对后重新操作')
    let next
    if(reset)next=newFlow(scope,mod)
    else if(scope==='memory'){
      await setScope(c,s.tenant,'sales')
      const task=await load(c,'share')
      await setScope(c,s.tenant,'memory')
      const allowed=hasScope(task)&&task.body.config.subject==='ORG-7'&&task.body.rosterReady
      const paired=memory.bind(state,task.generation,allowed,Math.floor(task.sim_min/1440))
      const notice=allowed?sourceData(task,'N8'):undefined
      next=memory.apply(paired,cmd,s.actor,allowed&&!!notice,notice?.version)
    }else next=mod.apply(structuredClone(state),cmd,s.actor)
    const changed=await storeChanges(c,s,scope,state,next,reset?'重置演示':String(cmd.op??cmd.type??'更新'))
    return {ok:true,rev:changed?rev+1:rev}
  })
}

export async function oaRoute(pool:Pool,s:Context,op:'event'|'step'|'get',raw?:unknown) {
  return scoped(pool,s,'oa',async c=>{
    const {state}=await row(c,s,'oa',op!=='get')
    if(op==='get'){
      const data=oa.view(state,s.actor)
      if(!data)fail(404)
      return data
    }
    if(op==='event'&&s.actor!=='director')fail(403,'仅演示员可注入业务事件')
    const r=op==='event'?oa.ingest(state,raw):oa.step(state,raw,s.actor)
    await storeChanges(c,s,'oa',state,r.state,op)
    return r.result
  })
}
