import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {Thread,Turn} from '../../shared/chat.ts'
import {companionGoal,directReminder,isCompanionPending,maxReminderDelay,reminderExpiry,restoredExpiry,
  type CompanionCommand,type CompanionProgress,type CompanionView,type CompanionOrigin} from '../../shared/companion.ts'
import {fail,notify,scoped,setScope,type Client,type Context} from '../store.ts'
import {historyForRemoval,eraseMemoryTurns} from '../chat/history.ts'
import {blank,collectCandidate,day,derive,digest,forget,fromDecision,fromTurn,inQuiet,iso,link,normal,safeLine,separateTasks,suggestedReminder,tidy,type Accepted,type Card,type Notebook} from './derive.ts'

export const personalDesk=(s:Context)=>!s.device&&(s.actor==='director'||s.actor==='lin')
const scope=(s:Context)=>'companion-'+s.actor
const chat=(s:Context)=>'conversation-'+s.actor
const cadence=5*60_000
type Row={rev:number;body:Notebook}
type Decision=Accepted&{state:'tracking'|'closed';followAt:string|null;needsReview:boolean}
type Receipt=CompanionProgress&{reviewAt:string|null;needsReview:boolean}
type Snapshot={rev:number;book:Notebook;prior:string;visible:Decision[];pin:string;asOf:number;changed:Set<string>;overflow?:true}

// Project only receipts for this inbox. A draft has no receipt until Live
// commits both the user's explicit creation and its idempotency record.
// Never copy a job's notes, goals, reports, files or search terms into memory.
async function receipts(c:Client,s:Context,entries:Card[],lockSource=false){
  const items=entries.flatMap(item=>[item.registration,item.previousRegistration]
    .flatMap(id=>id?[{id,goal:companionGoal(item)}]:[]))
  if(!items.length)return new Map<string,Receipt>()
  await setScope(c,s.tenant,'live-'+s.actor)
  const {rows}=await c.query<Receipt&{registration:string}>(`
    SELECT i.request_id AS registration, j.id AS job,
      COALESCE(j.body->>'status','deleted') AS status,
      j.body->>'reviewAt' AS "reviewAt",
      (j.body->>'error' IS NOT NULL OR j.body#>>'{runs,0,attention,at}' IS NOT NULL) AS "needsReview",
      j.body#>>'{runs,0,at}' AS "checkedAt", j.body->>'nextAt' AS "nextAt",
      (j.body->>'everyMinutes')::int AS minutes, j.body->'calendar' AS calendar,
      (j.body#>>'{book,checks}')::int AS checks,
      CASE WHEN j.body->>'status'='paused' AND j.body->>'bindingLost'='true' THEN 'permission'
           WHEN j.body->>'goal'<>k.goal THEN 'updated'
           WHEN j.body->>'error' IS NOT NULL THEN 'error'
           WHEN j.body->>'reviewAt' = j.body->>'reviewedAt' THEN 'due'
           WHEN jsonb_array_length(j.body#>'{runs,0,changes}')>0 THEN 'changes'
           WHEN j.body#>>'{runs,0,at}' IS NOT NULL THEN 'quiet' END AS reason
    FROM unnest($1::uuid[],$2::text[]) AS k(id,goal)
    JOIN live_creates i ON i.request_id=k.id
    LEFT JOIN LATERAL (
      SELECT id,body FROM live_jobs WHERE id=i.job AND i.fingerprint IS NOT NULL ${lockSource?'FOR SHARE':''}
    ) j ON true
  `,[items.map(e=>e.id),items.map(e=>e.goal)])
  await setScope(c,s.tenant,scope(s))
  return new Map(rows.map(({registration,...rest})=>[registration,rest]))
}

async function projectProgress(c:Client,s:Context,book:Notebook){
  const byId=await receipts(c,s,book.entries)
  for(const item of book.entries){
    const found=byId.get(item.registration??'')??byId.get(item.previousRegistration??'')
    if(found){
      const {reviewAt:_review,needsReview:_attention,...progress}=found
      item.progress=progress
    }
  }
}

async function prepareDraft(c:Client,s:Context,item:Card,restart?:true):Promise<CompanionOrigin>{
  const byId=await receipts(c,s,[item])
  const current=byId.get(item.registration!)
  const latest=current??byId.get(item.previousRegistration??'')
  if(restart){
    if(!latest||!['revoked','deleted'].includes(latest.status))fail(409,'原职责仍可使用，请核对进度后再操作。')
    // Preserve the old receipt until a replacement actually commits. A
    // canceled restart and a second window both reuse the unspent number.
    if(current){
      item.previousRegistration=item.registration
      item.registration=randomUUID()
      item.generation=(item.generation??1)+1
    }
  }else if(latest)fail(409,'已经有创建回执，请回到收件箱查看原职责。')
  return {id:item.id,version:item.generation??1}
}

export function pinOf(s:Context,book:Notebook){
  const saved=book.entries.filter(e=>e.status==='saved').map(e=>[e.id,e.kind,e.text,e.expiresAt])
  if(!book.settings.recall||!saved.length)return ''
  // Preserve existing local pins. Changing the external grant also rotates
  // book.version on persist, so re-enabling never revives an older grant.
  const scope=book.settings.externalRecall===true?['external']:[]
  if(book.settings.planningRecall)scope.push('planning')
  return digest(JSON.stringify([s.tenant,s.actor,book.version,saved,...scope]))
}

// Read only the user-authored goal, decision stamp and follow-up status. No web quotes,
// suggested titles, employee names or receipts are needed to infer interest.
// Meeting cases start as tracking without an accepted investigation. Their
// generated goals can contain another speaker's name and words.
async function decisions(c:Client,s:Context,ids:string[]|null){
  await setScope(c,s.tenant,'live-'+s.actor)
  const {rows}=await c.query<Decision>(`
    SELECT j.id, j.body->>'goal' AS goal, d->>'key' AS key, d->>'changedAt' AS "changedAt",
      d->>'state' AS state, d->>'followAt' AS "followAt",
      (j.body->>'status'='failed' OR j.body->>'error' IS NOT NULL
        OR j.body#>>'{runs,0,attention,at}' IS NOT NULL) AS "needsReview"
    FROM live_jobs j CROSS JOIN LATERAL jsonb_array_elements(j.body#>'{book,cases}') d
    WHERE ($1::uuid[] IS NULL OR j.id=ANY($1::uuid[]))
      AND j.body->>'status' NOT IN ('paused','revoked') AND d->>'state' IN ('tracking','closed')
      AND COALESCE(d->>'origin','') NOT LIKE 'meeting:%'
      AND COALESCE(d->>'goal',(SELECT r->>'goal' FROM jsonb_array_elements(j.body->'runs') r
         WHERE r->>'at'=d->>'proposedAt' AND r->>'signal'=d->>'origin' LIMIT 1))=j.body->>'goal'
    ORDER BY d->>'changedAt' FOR SHARE OF j`,[ids])
  await setScope(c,s.tenant,scope(s))
  return rows
}

function decisionIds(entries:Card[]){
  return entries.filter(e=>e.kind==='decision').flatMap(e=>e.citations.map(c=>c.ref.split(':')[0])).filter(id=>/^[a-f0-9-]{36}$/.test(id))
}
async function readBook(c:Client,s:Context,write=false){
  await setScope(c,s.tenant,scope(s))
  return (await c.query<Row>('SELECT rev,body FROM flows WHERE scope=$1 FOR '+(write?'UPDATE':'SHARE'),[scope(s)])).rows[0]
}

// Lock order equals chat history checks: conversation → companion → live.
// The same source checks are used in model reads, before tokens and on writes.
export async function snapshot(c:Client,s:Context,at?:number,write=false,scan?:'recent'|'review'|'memory'):Promise<Snapshot>{
  const row=await readBook(c,s,write)
  const book=row?.body??blank(personalDesk(s))
  const pin=pinOf(s,book)
  const prior=JSON.stringify(book)
  const all=scan==='recent'||scan==='review'&&book.settings.decisions
  const ids=decisionIds(book.entries)
  const visible=all||ids.length?await decisions(c,s,all?null:ids):[]
  // Waiting for the notebook or source rows can outlive user consent.
  const asOf=at??Date.now()
  const changed=tidy(book,asOf,new Set(visible.map(link)))
  if(!write&&scan!=='memory')await projectProgress(c,s,book)
  return {rev:row?.rev??0,book,prior,visible,pin,asOf,changed}
}

// Never mix a job's progress into a saved note or the model's history pin.
// Only look up extra jobs from committed receipts, not from similar text.
export async function recallSources(c:Client,s:Context,now:number){
  const book=(await readBook(c,s))?.body??blank(personalDesk(s))
  const enabled=book.settings.recall
  const saved=enabled?book.entries.filter(e=>e.status==='saved'&&Date.parse(e.expiresAt)>now):[]
  // Keep a source stable until its open/closed cases are checked below.
  const byId=await receipts(c,s,saved,true)
  const ids=new Set(decisionIds(saved))
  const entries=saved.map(item=>{
    const receipt=byId.get(item.registration??'')??byId.get(item.previousRegistration??'')
    if(receipt?.job)ids.add(receipt.job)
    return {item,receipt}
  })
  const sources=ids.size?await decisions(c,s,[...ids]):[]
  return {enabled,entries,byJob:Map.groupBy(sources,d=>d.id),byRef:new Map(sources.map(d=>[link(d),d]))}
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
  await notify(c,s.tenant,'notices-'+s.actor)
  if(pin&&pinOf(s,book)!==pin)await notify(c,s.tenant,chat(s))
}

function view({rev,book}:Snapshot,now:number,historyRev:number):CompanionView{
  return {rev,historyRev,settings:book.settings,asOf:iso(now),lastAt:book.lastAt,nextAt:book.nextAt,
    items:book.entries.map(({fingerprint:_fingerprint,memoryEpoch:_epoch,registration:_registration,previousRegistration:_previous,generation:_generation,...item})=>{
      const suggestedAt=suggestedReminder(item,now)
      return suggestedAt?{...item,suggestedAt}:item
    }),
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,quiet:inQuiet(book.settings,new Date(now))}
}

function review(state:Snapshot,now:number,recent?:Thread){
  const {book,visible}=state
  const collect=(hint:ReturnType<typeof fromTurn>)=>{
    if(collectCandidate(book,hint,now)==='full')state.overflow=true
  }
  if(recent)for(const turn of recent.turns.slice(-20))collect(fromTurn(turn))
  if(recent||book.settings.decisions)for(const d of visible){
    if(recent||book.fromDecision&&d.changedAt>=book.fromDecision)collect(fromDecision(d))
  }
  book.lastAt=iso(now)
  if(book.settings.collect||book.settings.decisions)book.nextAt=iso(now+cadence)
  else delete book.nextAt
}

function change(state:Snapshot,cmd:CompanionCommand,now:number,recent?:Thread){
  const {book}=state
  switch(cmd.op){
    case 'configure': {
      const cfg={...cmd.settings}
      if(!cfg.recall)delete cfg.externalRecall
      if(!cfg.externalRecall)delete cfg.planningRecall
      if(cfg.recall!==book.settings.recall||!!cfg.externalRecall!==!!book.settings.externalRecall||
        !!cfg.planningRecall!==!!book.settings.planningRecall)book.recallEpoch=randomUUID()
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
      const card=collectCandidate(book,hint,now)
      if(card==='full')fail(422,'管家收件箱已满，请移除不再需要的条目后重试。')
      if(!card)fail(422,'这条建议仍在忽略期内。')
      return card.id
    }
  }
  if(!('id' in cmd))fail(400)
  const item=book.entries.find(e=>e.id===cmd.id)
  if(!item)fail(409,'这条记录已过期、已删除或引用已不可用。')
  if(cmd.op==='forget')return forget(book,item,now)
  if((cmd.op==='save'||cmd.op==='edit'||cmd.op==='remind')&&state.changed.has(item.id))
    fail(409,'来源职责有变化，请刷新后重新核对依据。')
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
    if(item.status==='observing'||item.kind==='preference'||item.kind==='decision')fail(422,'请先核实这项需求或查看已有职责。')
    item.registration??=randomUUID()
    return
  }
  if(cmd.op==='withdraw'){
    if(item.status!=='saved')fail(409)
    item.status='pending'
    delete item.automatic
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
  // A new duty may match an existing summary, including one the owner
  // edited earlier. Confirming the current wording still addresses its own evidence.
  const unchanged=item.text===cmd.text
  if(book.entries.some(e=>e.id!==item.id&&e.kind===item.kind&&normal(e.text)===normal(cmd.text)&&
    !(unchanged&&(item.kind==='decision'||separateTasks(item,e)))))
    fail(422,'已有同样的记录，请直接维护原条目。')
  item.memoryEpoch=randomUUID()
  item.text=cmd.text
  item.expiresAt=iso(expires)
  if(cmd.op==='save'){
    item.status='saved'
    delete item.automatic
    delete item.originalExpiresAt
    delete item.remindAt
  }
}

export async function command(pool:Pool,s:Context,cmd?:CompanionCommand,recent?:Thread,at?:number,canShareRecall=false){
  return scoped(pool,s,scope(s),async c=>{
    const erase=cmd&&(cmd.op==='withdraw'||cmd.op==='forget'||cmd.op==='clear')&&cmd.history?.confirmed?cmd:undefined
    const history=await historyForRemoval(c,s,erase?.history?.rev)
    if(cmd?.op==='recent'&&recent?.id){
      await setScope(c,s.tenant,chat(s))
      const row=await c.query("SELECT rev FROM flows WHERE scope=$1 AND body->>'id'=$2 FOR SHARE",[chat(s),recent.id])
      if(row.rows[0]?.rev!==recent.rev)fail(409,'对话刚刚有更新，请重新整理。')
    }
    const state=await snapshot(c,s,at,true,cmd?.op==='recent'||cmd?.op==='review'?cmd.op:undefined)
    const now=state.asOf
    if(cmd&&state.rev!==cmd.rev)fail(409,'收件箱刚刚有变化，请查看最新内容后再操作。')
    // Compare under the notebook lock. Unrelated settings may preserve or
    // revoke a grant, but only a paired owner can switch it on.
    if(cmd?.op==='configure'&&cmd.settings.recall&&cmd.settings.externalRecall&&!canShareRecall&&
      !(state.book.settings.recall&&state.book.settings.externalRecall&&
        (!cmd.settings.planningRecall||state.book.settings.planningRecall)))
      fail(403,'请在已配对的本机个人工作区授权外部模型使用记忆。')
    const addedId=cmd?change(state,cmd,now,recent):undefined
    const draft=cmd?.op==='draft'?await prepareDraft(c,s,state.book.entries.find(e=>e.id===cmd.id)!,cmd.restart):undefined
    await persist(c,s,state)
    // Never persist this display-only projection in the companion notebook.
    await projectProgress(c,s,state.book)
    const result=view(state,now,history.rev)
    if(state.overflow)result.overflow=true
    if(draft)result.draft=draft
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

export async function checkCompanionDraft(pool:Pool,s:Context,origin:CompanionOrigin,goal:string){
  return scoped(pool,s,scope(s),async c=>{
    const {book}=await snapshot(c,s,undefined,false,'memory')
    const item=book.entries.find(e=>e.id===origin.id&&(e.generation??1)===origin.version)
    if(!item?.registration||item.status==='observing'||companionGoal(item)!==goal)
      fail(409,'原收件箱建议已过期、被修改或已移除。请回到收件箱重新核对。')
    const receipt=(await receipts(c,s,[item])).get(item.registration)
    if(receipt&&['deleted','paused','revoked'].includes(receipt.status))fail(409,'原职责已停止，请回到收件箱查看当前状态。')
    return {verified:true,key:item.registration}
  })
}

// The caller holds the conversation row lock. The turn and its local
// reminder commit together; a failed chat write rolls the schedule back.
export async function scheduleChatReminderTx(c:Client,s:Context,turn:Turn,now?:number){
  if(!personalDesk(s)||turn.workspace||turn.desk!=='general'||turn.kind!=='answer')return
  const remindAt=directReminder(turn.text,Date.parse(turn.created))
  if(!remindAt)return
  const hint=fromTurn(turn)
  if(hint?.kind!=='task')return
  try{
    const state=await snapshot(c,s,now,true)
    const at=Date.parse(remindAt)
    if(at<=state.asOf||at>state.asOf+maxReminderDelay)return
    const replay=state.book.entries.find(e=>e.citations.some(r=>r.source==='turn'&&r.ref===turn.key))
    const item=replay??collectCandidate(state.book,hint,state.asOf)
    if(item==='full')fail(422,'管家收件箱已满，未安排提醒。请移除不再需要的条目后重试。')
    if(!item||item.status!=='pending'||item.text!==hint.text)return
    if(item.remindAt)return item.remindAt===remindAt?{id:item.id,remindAt,existing:true}:undefined
    if(replay)return
    // Reuse the manual reminder's retention, cancellation and rescheduling.
    item.localOnly=true
    change(state,{op:'remind',id:item.id,rev:state.rev,remindAt,
      expiresAt:iso(reminderExpiry(item,at))},state.asOf)
    await persist(c,s,state)
    return {id:item.id,remindAt,existing:false}
  }finally{await setScope(c,s.tenant,chat(s))}
}

export async function rememberTurn(pool:Pool,s:Context,turn:Turn,now?:number){
  if(!turn||turn.workspace||(!s.device&&!['lin','director'].includes(s.actor)))return
  const hint=fromTurn(turn)
  if(!hint)return
  return scoped(pool,s,scope(s),async c=>{
    const state=await snapshot(c,s,now,true)
    const {book}=state
    if(!book.settings.collect||!book.fromChat||turn.created<book.fromChat)return
    const item=collectCandidate(book,hint,state.asOf,personalDesk(s)&&turn.desk==='general'&&turn.kind==='answer')
    await persist(c,s,state)
    if(item==='full')return item
  })
}

export async function badge(pool:Pool,s:Context,at?:number){
  return scoped(pool,s,scope(s),async c=>{
    const {book,asOf:now}=await snapshot(c,s,at)
    const quiet=inQuiet(book.settings,new Date(now))
    return {count:book.entries.filter(e=>isCompanionPending(e,now,quiet)).length}
  })
}

// The coordinator lists active owner keys only. Raw records are always read
// inside scoped(), which rechecks the session and serializes role switches.
export async function tickCompanion(pool:Pool,at?:number,signal?:AbortSignal,progress?:()=>void){
  if(signal?.aborted)return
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
    ORDER BY f.updated_at LIMIT 32`,[iso(at??Date.now())])
  let failed=false
  for(const s of due.rows){
    if(signal?.aborted)return
    try{
      await scoped(pool,s,scope(s),async c=>{
        const state=await snapshot(c,s,at,true,'review')
        if(signal?.aborted)return
        const {lastAt,nextAt}=state.book
        if(nextAt&&Date.parse(nextAt)<=state.asOf){
          review(state,state.asOf)
          // The row is locked. A heartbeat alone must not invalidate an open
          // edit or wake every notification reader. Expiry and source changes
          // still go through normal revision and memory pin handling.
          if(JSON.stringify({...state.book,lastAt,nextAt})===state.prior){
            await c.query('UPDATE flows SET body=$1,updated_at=clock_timestamp() WHERE scope=$2 AND rev=$3',
              [state.book,scope(s),state.rev])
            return
          }
        }
        await persist(c,s,state)
      })
      progress?.()
    }catch(e){
      // Owners are isolated transactions. Keep the failed row due for a
      // retry, and still let other owners finish before reporting health.
      if(![401,409].includes((e as {statusCode:number}).statusCode))failed=true
    }
  }
  if(failed)throw Error('部分个人收件箱尚未完成整理。')
}
