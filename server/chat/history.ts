import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {Desk,Thread,Turn} from '../../shared/chat.ts'
import {scoped,notify,setScope,fail,type Context,type Client} from '../store.ts'
import {companionPin} from '../companion/chat.ts'
import {saveProposalTx} from './sales-tools.ts'

type Body={id:string;turns:Turn[];pins:Partial<Record<Desk|'companion',string>>}
export type ThreadData=Thread & {pins:Body['pins']}
const fresh=():Body=>({id:randomUUID(),turns:[],pins:{}})
const scope=(s:Context)=>'conversation-'+s.actor

// The same RLS policies as the other desk records apply here. A chat never
// crosses role boundaries, even between two tabs using one demo cookie.
async function fetchRecord(c:Client,s:Context,exclusive=false) {
  const sql='SELECT rev,body FROM flows WHERE scope=$1 '+(exclusive?'FOR UPDATE':'FOR SHARE')
  const select=()=>c.query<{body:Body;rev:number}>(sql,[scope(s)])
  let row=(await select()).rows[0]
  if(!row){
    await c.query('INSERT INTO flows(tenant,scope,body) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',[s.tenant,scope(s),fresh()])
    row=(await select()).rows[0]
  }
  return {...row.body,rev:row.rev}
}
export const salesPin=(v:{generation:string;rev:number})=>v.generation+'@'+v.rev
export async function currentPin(pool:Pool,s:Context,desk:Desk){
  return scoped(pool,s,desk,c=>pin(c,desk))
}
async function pin(c:Client,desk:Desk,lockSales=false) {
  if(desk==='general')return ''
  if(desk==='sales'){
    const t=(await c.query("SELECT generation,revision AS rev,body->'access' AS access,status FROM tasks WHERE case_id='sales-01' "+(lockSales?'FOR UPDATE':'FOR SHARE'))).rows[0]
    return t?.access?.canRead&&t.access.active&&t.status!=='stopped'?salesPin(t):null
  }
  const v=(await c.query('SELECT rev FROM flows WHERE scope=$1 FOR SHARE',[desk])).rows[0]
  return v?String(v.rev):null
}
async function unchanged(c:Client,s:Context,pins:Body['pins'],turns:Turn[]=[],lockSales=false){
  const personal=turns.flatMap(t=>t.refs.filter(r=>r.id.startsWith('personal-')))
  if(personal.length&&!pins.companion)return false
  for(const desk of Object.keys(pins).sort() as (Desk|'companion')[]){
    if(desk==='companion'){if(!pins[desk]||pins[desk]!==await companionPin(c,s,personal))return false;continue}
    await setScope(c,s.tenant,desk)
    if(pins[desk]!==await pin(c,desk,lockSales))return false
  }
  await setScope(c,s.tenant,scope(s))
  return true
}
export function checkPins(pool:Pool,s:Context,pins:Body['pins']){
  return scoped(pool,s,scope(s),async c=>{
    if(!await unchanged(c,s,pins))fail(409,'引用的业务资料或权限已变动，请重新提问。')
  })
}
export async function readThread(pool:Pool,s:Context):Promise<ThreadData> {
  return scoped(pool,s,scope(s),async c=>{
    const r=await fetchRecord(c,s)
    if(!await unchanged(c,s,r.pins,r.turns))return {id:r.id,rev:r.rev,turns:[],pins:{},expired:true}
    return r
  })
}
export const checkStamp=(t:Thread,expected:{id:string;rev:number})=>{
  if(t.rev!==expected.rev||t.id!==expected.id)fail(409,'对话已在其他窗口更新，请确认最新内容。')
}
export async function storeThread(pool:Pool,s:Context,expected:{id:string;rev:number},next?:Body):Promise<ThreadData>{
  return scoped(pool,s,scope(s),async c=>{
    checkStamp(await fetchRecord(c,s,true),expected)
    const body=next?{id:next.id,pins:next.pins,turns:next.turns.slice(-40)}:fresh()
    if(!await unchanged(c,s,body.pins,body.turns))fail(409,'资料已更新或授权发生变化，本次答复已撤回。')
    return writeThread(c,s,expected.rev,body)
  })
}
async function writeThread(c:Client,s:Context,rev:number,body:Body):Promise<ThreadData>{
  const result=await c.query('UPDATE flows SET body=$1, rev=rev+1, updated_at=clock_timestamp() WHERE scope=$2 AND rev=$3 RETURNING rev',[body,scope(s),rev])
  if(!result.rowCount)fail(409)
  await notify(c,s.tenant,scope(s))
  return {...body,rev:result.rows[0].rev}
}

// The inbox receives a change stamp only. Load the actual turns, including
// inaccessible past versions, only after explicit consent to delete them.
export async function historyForRemoval(c:Client,s:Context,expected?:number):Promise<{rev:number;thread?:ThreadData}>{
  await setScope(c,s.tenant,scope(s))
  if(expected===undefined){
    const result=await c.query<{rev:number}>('SELECT rev FROM flows WHERE scope=$1',[scope(s)])
    return {rev:result.rows[0]?.rev??0}
  }
  const row=(await c.query<{body:Body;rev:number}>('SELECT body,rev FROM flows WHERE scope=$1 FOR UPDATE',[scope(s)])).rows[0]
  if((row?.rev??0)!==expected)fail(409,'对话已在其他窗口更新，请刷新后重新确认清除范围。')
  return {rev:expected,thread:row?{...row.body,rev:row.rev}:undefined}
}

// Delete whole question/answer pairs and their trace. Text coincidence is
// never enough to delete a turn. Leave independent business pins untouched.
export async function eraseMemoryTurns(c:Client,s:Context,thread:ThreadData,itemId:string|undefined,
  before:string,after:string,approved:ReadonlyMap<string,string>){
  const personal=(id:string)=>id.startsWith('personal-')
  const turns=thread.turns.filter(t=>!t.refs.some(r=>itemId?r.id==='personal-'+itemId:personal(r.id)))
  const removedTurns=thread.turns.length-turns.length
  const pins={...thread.pins}
  const keep=turns.flatMap(t=>t.refs.filter(r=>personal(r.id)))
  if(!keep.length)delete pins.companion
  else if(before&&after&&thread.pins.companion===before&&keep.every(r=>approved.get(r.id)===r.quote))
    pins.companion=after
  if(!removedTurns&&pins.companion===thread.pins.companion)return {historyRev:thread.rev,removedTurns}
  await setScope(c,s.tenant,scope(s))
  const updated=await writeThread(c,s,thread.rev,{id:thread.id,turns,pins})
  return {historyRev:updated.rev,removedTurns}
}

// Select the proposal from the role's persisted conversation. The client
// supplies the edited body and identifies the turn, never the sales stamp.
export async function saveIntoThread(pool:Pool,s:Context,expected:{id:string;rev:number;key:string;content:string}):Promise<ThreadData>{
  if(s.actor!=='lin'&&s.actor!=='director')fail(404)
  return scoped(pool,s,scope(s),async c=>{
    const thread=await fetchRecord(c,s,true)
    checkStamp(thread,expected)
    const turn=thread.turns.findLast(t=>t.kind==='mail'&&t.desk==='sales')
    if(!turn?.proposal||turn.key!==expected.key||turn.saved||!turn.output.trim()||
       thread.pins.sales!==salesPin(turn.proposal))fail(409,'请确认最新且尚未保存的回访建议。')
    // Take the exclusive sales lock directly to avoid a share-to-update
    // upgrade race when two roles confirm simultaneously in separate tabs.
    if(!await unchanged(c,s,thread.pins,thread.turns,true))fail(409,'引用的业务资料或权限已变动，请重新提问。')
    await setScope(c,s.tenant,'sales')
    const v=await saveProposalTx(c,s,turn.proposal,expected.content)
    if(!v.draft||turn.refs.length!==v.result.evidence.length||v.result.evidence.some((e,i)=>{
      const ref=turn.refs[i]
      return ref.id!==e.id||ref.title!==e.title||ref.quote!==e.quote
    }))fail(409,'引用与原始记录不一致，请重新提问。')
    turn.saved={version:v.draft.version,content:v.draft.content}
    thread.pins.sales=salesPin(v)
    await setScope(c,s.tenant,scope(s))
    return writeThread(c,s,thread.rev,{id:thread.id,turns:thread.turns,pins:thread.pins})
  })
}
