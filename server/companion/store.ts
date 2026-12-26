import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {Thread,Turn} from '../../shared/chat.ts'
import {isCompanionPending,maxReminderDelay,reminderExpiry,restoredExpiry,type CompanionCommand,type CompanionView} from '../../shared/companion.ts'
import {fail,notify,scoped,setScope,type Client,type Context} from '../store.ts'
import {historyForRemoval,eraseMemoryTurns} from '../chat/history.ts'
import {blank,collect,day,derive,digest,forget,fromDecision,fromTurn,inQuiet,iso,link,normal,safeLine,suggestedReminder,tidy,type Accepted,type Notebook} from './derive.ts'

const scope=(s:Context)=>'companion-'+s.actor
const chat=(s:Context)=>'conversation-'+s.actor
const cadence=5*60_000
type Row={rev:number;body:Notebook}
type Snapshot={rev:number;book:Notebook;prior:string;visible:Accepted[];pin:string}

export function pinOf(s:Context,book:Notebook){
  const saved=book.entries.filter(e=>e.status==='saved').map(e=>[e.id,e.kind,e.text,e.expiresAt])
  return book.settings.recall&&saved.length?digest(JSON.stringify([s.tenant,s.actor,book.version,saved])):''
}

// Read only the user-authored goal and the decision stamp. No web quotes,
// suggested titles, employee names or receipts are needed to infer interest.
async function decisions(c:Client,s:Context,ids:string[]|null){
  await setScope(c,s.tenant,'live-'+s.actor)
  const {rows}=await c.query<Accepted>(`
    SELECT j.id, j.body->>'goal' AS goal, d->>'key' AS key, d->>'changedAt' AS "changedAt"
    FROM live_jobs j CROSS JOIN LATERAL jsonb_array_elements(j.body#>'{book,cases}') d
    WHERE ($1::uuid[] IS NULL OR j.id=ANY($1::uuid[]))
      AND j.body->>'status' NOT IN ('paused','revoked') AND d->>'state' IN ('tracking','closed')
      AND COALESCE(d->>'goal',(SELECT r->>'goal' FROM jsonb_array_elements(j.body->'runs') r
         WHERE r->>'at'=d->>'proposedAt' AND r->>'signal'=d->>'origin' LIMIT 1))=j.body->>'goal'
    ORDER BY d->>'changedAt' FOR SHARE OF j`,[ids])
  await setScope(c,s.tenant,scope(s))
  return rows
}

// Lock order equals chat history checks: conversation → companion → live.
// The same source checks are used in model reads, before tokens and on writes.
export async function snapshot(c:Client,s:Context,now:number,write=false,scan?:'recent'|'review'):Promise<Snapshot>{
  await setScope(c,s.tenant,scope(s))
  const row=(await c.query<Row>('SELECT rev,body FROM flows WHERE scope=$1 FOR '+(write?'UPDATE':'SHARE'),[scope(s)])).rows[0]
  const book=row?.body??blank()
  const pin=pinOf(s,book)
  const prior=JSON.stringify(book)
  const all=scan==='recent'||scan==='review'&&book.settings.decisions
  const ids=book.entries.filter(e=>e.kind==='decision').flatMap(e=>e.citations.map(c=>c.ref.split(':')[0])).filter(id=>/^[a-f0-9-]{36}$/.test(id))
  const visible=all||ids.length?await decisions(c,s,all?null:ids):[]
  tidy(book,now,new Set(visible.map(link)))
  return {rev:row?.rev??0,book,prior,visible,pin}
}

async function persist(c:Client,s:Context,state:Snapshot){
  const {book,prior,pin}=state
  if(JSON.stringify(book)===prior)return
  if(pin!==pinOf(s,book))book.version=randomUUID()
  const result=state.rev?
    await c.query('UPDATE flows SET body=$1,rev=rev+1,updated_at=clock_timestamp() WHERE scope=$2 AND rev=$3 RETURNING rev',[book,scope(s),state.rev]):
    await c.query('INSERT INTO flows(tenant,scope,body) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING rev',[s.tenant,scope(s),book])
  if(!result.rowCount)fail(409,'收件箱刚刚有变化，请刷新后重试。')
  state.rev=result.rows[0].rev
  if(pin&&pinOf(s,book)!==pin)await notify(c,s.tenant,chat(s))
}

function view({rev,book}:Snapshot,now:number,historyRev:number):CompanionView{
  return {rev,historyRev,settings:book.settings,asOf:iso(now),lastAt:book.lastAt,nextAt:book.nextAt,
    items:book.entries.map(({fingerprint:_fingerprint,...item})=>{
      const suggestedAt=suggestedReminder(item,now)
      return suggestedAt?{...item,suggestedAt}:item
    }),
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,quiet:inQuiet(book.settings,new Date(now))}
}

function review(state:Snapshot,now:number,recent?:Thread){
  const {book,visible}=state
  if(recent)for(const turn of recent.turns.slice(-20))collect(book,fromTurn(turn),now)
  if(recent||book.settings.decisions)for(const d of visible){
    if(recent||book.fromDecision&&d.changedAt>=book.fromDecision)collect(book,fromDecision(d),now)
  }
  book.lastAt=iso(now)
  if(book.settings.collect||book.settings.decisions)book.nextAt=iso(now+cadence)
  else delete book.nextAt
}

function change(state:Snapshot,cmd:CompanionCommand,now:number,recent?:Thread){
  const {book}=state
  switch(cmd.op){
    case 'configure': {
      const cfg=cmd.settings
      if(!book.settings.decisions&&cfg.decisions)book.fromDecision=iso(now)
      if(!book.settings.collect&&cfg.collect)book.fromChat=iso(now)
      book.settings=cfg
      if(cfg.collect||cfg.decisions)book.nextAt=book.nextAt??iso(now+cadence)
      else delete book.nextAt
      return
    }
    case 'clear':
      state.book=blank()
      return
    case 'recent':
    case 'review':
      review(state,now,cmd.op==='recent'?recent:undefined)
      return
    case 'add': {
      const hint=derive({source:'note',quote:cmd.text,ref:randomUUID(),at:iso(now)})
      if(!hint)fail(422,'请用一句本人意向描述偏好、待办或持续关注事项，省略转述、否定、网址和敏感字段。')
      const card=collect(book,hint,now)
      if(!card)fail(422,'这条建议在忽略期内，或收件箱已满。')
      return card.id
    }
  }
  if(!('id' in cmd))fail(400)
  const item=book.entries.find(e=>e.id===cmd.id)
  if(!item)fail(409,'这条记录已过期、已删除或引用已不可用。')
  if(cmd.op==='forget')return forget(book,item,now)
  if(cmd.op==='remind'){
    if(item.status!=='pending')fail(422,'只能为待确认的建议安排提醒。')
    const at=Date.parse(cmd.remindAt)
    if(!Number.isFinite(at)||at<=now||at>now+maxReminderDelay)fail(422,'请在未来 30 天内选择提醒时间。')
    const expiry=reminderExpiry(item,at)
    if(Date.parse(cmd.expiresAt)!==expiry)fail(422,'保留期限与提醒不匹配，请重新核对。')
    item.originalExpiresAt??=item.expiresAt
    item.remindAt=iso(at)
    item.expiresAt=iso(expiry)
    return
  }
  if(cmd.op==='unschedule'){
    if(item.status!=='pending'||!item.remindAt)fail(409,'这条提醒已取消，请查看最新内容。')
    item.expiresAt=iso(restoredExpiry(item,now))
    delete item.originalExpiresAt
    delete item.remindAt
    return
  }
  if(cmd.op==='draft'){
    if(item.status==='observing'||item.kind==='preference')fail(422,'请先核实这项需求。')
    return
  }
  if(cmd.op==='withdraw'){
    if(item.status!=='saved')fail(409)
    item.status='pending'
    item.expiresAt=iso(Math.min(Date.parse(item.expiresAt),now+3*day))
    return
  }
  if(!('text' in cmd))fail(400)
  if(cmd.op==='edit'&&item.remindAt)fail(422,'请先取消提醒，再修改这条建议。')
  if(!safeLine(cmd.text))fail(422,'只保存本人陈述，请去除转述、否定、网址和敏感信息。')
  const expires=Date.parse(cmd.expiresAt)
  const maxDays=cmd.op==='save'||item.status==='saved'?365:3
  if(!Number.isFinite(expires)||expires<=now||expires>now+day*maxDays)
    fail(422,'请选择未来 '+maxDays+' 天以内的有效期。')
  if(book.entries.some(e=>e.id!==item.id&&e.kind===item.kind&&normal(e.text)===normal(cmd.text)))fail(422,'已有同样的记录，请直接维护原条目。')
  item.text=cmd.text
  item.expiresAt=iso(expires)
  if(cmd.op==='save'){
    item.status='saved'
    delete item.originalExpiresAt
    delete item.remindAt
  }
}

export async function command(pool:Pool,s:Context,cmd?:CompanionCommand,recent?:Thread,now=Date.now()){
  return scoped(pool,s,scope(s),async c=>{
    const erase=cmd&&(cmd.op==='withdraw'||cmd.op==='forget'||cmd.op==='clear')&&cmd.history?.confirmed?cmd:undefined
    const history=await historyForRemoval(c,s,erase?.history?.rev)
    if(cmd?.op==='recent'&&recent?.id){
      await setScope(c,s.tenant,chat(s))
      const row=await c.query("SELECT rev FROM flows WHERE scope=$1 AND body->>'id'=$2 FOR SHARE",[chat(s),recent.id])
      if(row.rows[0]?.rev!==recent.rev)fail(409,'对话刚刚有更新，请重新整理。')
    }
    const state=await snapshot(c,s,now,true,cmd?.op==='recent'||cmd?.op==='review'?cmd.op:undefined)
    if(cmd&&state.rev!==cmd.rev)fail(409,'收件箱刚刚有变化，请查看最新内容后再操作。')
    const addedId=cmd?change(state,cmd,now,recent):undefined
    await persist(c,s,state)
    const result=view(state,now,history.rev)
    if(addedId)result.addedId=addedId
    if(erase){
      const saved=new Map(state.book.entries.filter(e=>e.status==='saved').map(e=>['personal-'+e.id,e.text]))
      if(!history.thread)return {...result,removedTurns:0}
      const delta=await eraseMemoryTurns(c,s,history.thread,erase.op==='clear'?undefined:erase.id,
        state.pin,pinOf(s,state.book),saved)
      return {...result,...delta}
    }
    return result
  })
}

export async function rememberTurn(pool:Pool,s:Context,turn:Turn,now=Date.now()){
  if(!turn||turn.workspace||(!s.device&&!['lin','director'].includes(s.actor)))return
  return scoped(pool,s,scope(s),async c=>{
    const state=await snapshot(c,s,now,true)
    const {book}=state
    if(!book.settings.collect||!book.fromChat||turn.created<book.fromChat)return
    collect(book,fromTurn(turn),now)
    await persist(c,s,state)
  })
}

export async function badge(pool:Pool,s:Context,now=Date.now()){
  return scoped(pool,s,scope(s),async c=>{
    const {book}=await snapshot(c,s,now)
    return {count:inQuiet(book.settings,new Date(now))?0:book.entries.filter(e=>isCompanionPending(e,now)).length}
  })
}

// The coordinator lists active owner keys only. Raw records are always read
// inside scoped(), which rechecks the session and serializes role switches.
export async function tickCompanion(pool:Pool,now=Date.now()){
  const teams=(await pool.query("SELECT to_regclass('team_devices') IS NOT NULL AS ready")).rows[0].ready
  const owners=teams?`SELECT id AS tenant,actor,rev,NULL::uuid AS device FROM sessions WHERE actor<>'team'
    UNION ALL SELECT DISTINCT ON (tenant,actor) tenant,actor,rev,id AS device FROM team_devices
    WHERE ended_at IS NULL AND expires_at>clock_timestamp()`:
    'SELECT id AS tenant,actor,rev,NULL::uuid AS device FROM sessions'
  const due=await pool.query<Context>(`
    SELECT f.tenant,s.actor,s.rev,s.device FROM flows f JOIN (${owners}) s ON f.tenant=s.tenant
    WHERE f.scope='companion-'||s.actor AND (
      f.body->>'nextAt'<=$1 OR EXISTS(
        SELECT FROM jsonb_array_elements(f.body->'entries') e WHERE e->>'expiresAt'<=$1))
    ORDER BY f.updated_at LIMIT 32`,[iso(now)])
  for(const s of due.rows){
    try{
      await scoped(pool,s,scope(s),async c=>{
        const state=await snapshot(c,s,now,true,'review')
        if(state.book.nextAt&&Date.parse(state.book.nextAt)<=now)review(state,now)
        await persist(c,s,state)
      })
    }catch(e){if(![401,409].includes((e as {statusCode:number}).statusCode))throw e}
  }
}
