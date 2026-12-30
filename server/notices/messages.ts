import {createHash} from 'node:crypto'
import type {Pool} from 'pg'
import type {Attention} from '../../shared/today.ts'
import type {NoticeItem,NotificationChannel} from '../../shared/notices.ts'
import {isCompanionPending} from '../../shared/companion.ts'
import {snapshot} from '../companion/store.ts'
import {inQuiet} from '../companion/derive.ts'
import {fail,notify,scoped,setScope,type Client,type Context} from '../store.ts'
import type {ReceiptProgress} from '../bridge/progress.ts'
import {today} from '../today.ts'

const scope=(s:Context)=>'notices-'+s.actor
const digest=(...values:string[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex')
export type Messages={items:NoticeItem[];quiet:boolean;quietUnread?:number;localOnly?:Set<string>}
export type Source=(s:Context)=>Promise<Messages>
export type Reserve=(s:Context,name:NotificationChannel,ids:string[],stop:AbortSignal)=>Promise<string[]|null>
export type PendingInvites=(s:Context)=>Promise<{id:string;at:string}[]>

// A periodic check is not a new notification. Only a new event, approval,
// deadline or actual change may reopen a previously acknowledged item.
export function eventId(item:Attention,version?:string){
  // Rechecking the same business action advances updated_at even if the
  // outcome is still unknown. Its link already contains the unique action ID.
  const stamp=version??item.readStamp??(item.area==='bridge'&&item.level==='verify'?'unresolved':item.at)
  return digest(item.area,item.href,item.reason,stamp)
}

// Reconstruct the actual message from currently authorized sources. Read
// markers contain only opaque event keys. No second copy of private material
// survives closing a task, changing permissions or withdrawing a reminder.
export function source(pool:Pool,pending:PendingInvites,receipts?:ReceiptProgress):Source{
  return async s=>{
    const versions=new Map<string,string>()
    const board=await today(pool,s,versions,receipts)
    const invitations=await pending(s)
    return scoped(pool,s,scope(s),async c=>{
      const row=(await c.query<{read:string[]}>("SELECT body->'read' AS read FROM flows WHERE scope=$1",[scope(s)])).rows[0]
      const read=new Set(row?.read)
      const {book}=await snapshot(c,s,Date.now())
      const now=Date.now()
      const items:NoticeItem[]=[]
      const localOnly=new Set<string>()
      const quiet=inQuiet(book.settings,new Date(now))
      const quietUnread=new Set<string>()
      for(const invite of invitations){
        const id=digest('meeting',invite.id)
        items.push({id,area:'meeting',title:'有一份会议邀请待答复',detail:'请核对邀请范围。',
          at:invite.at,href:'#/meeting-desk?invitation='+invite.id,read:read.has(id)})
      }
      for(const entry of book.entries){
        if(!isCompanionPending(entry,now))continue
        const at=entry.remindAt??entry.createdAt
        const id=digest('companion',entry.id,at)
        if(entry.localOnly)localOnly.add(id)
        if(quiet&&!read.has(id)&&entry.remindAt)quietUnread.add(id)
        items.push({id,area:'companion',title:entry.text,detail:entry.remindAt?'你约好的提醒时间到了。':'这条线索需要你确认。',at,
          href:'#/companion',read:read.has(id)})
      }
      for(const item of board.focus){
        if(item.area==='companion')continue
        const id=eventId(item,versions.get(item.href))
        items.push({id,area:item.area,title:item.title,detail:item.reason,href:item.href,at:item.at,read:read.has(id)})
      }
      // Order before pagination so the inline card can never show a newer
      // ordinary suggestion in place of an explicitly scheduled reminder.
      items.sort((a,b)=>Number(a.read)-Number(b.read)||Number(quietUnread.has(b.id))-Number(quietUnread.has(a.id))||
        b.at.localeCompare(a.at)||a.id.localeCompare(b.id))
      return {items,quiet,...(quiet?{quietUnread:quietUnread.size}:{}),...(localOnly.size?{localOnly}:{})}
    })
  }
}

async function lockMarkers(c:Client,s:Context){
  // Lock even the first insertion so two browser tabs can't lose a mark.
  await c.query("INSERT INTO flows(tenant,scope,body) VALUES ($1,$2,'{\"read\":[]}') ON CONFLICT DO NOTHING",[s.tenant,scope(s)])
  const {rows:[row]}=await c.query<{read:string[]}>("SELECT body->'read' AS read FROM flows WHERE scope=$1 FOR UPDATE",[scope(s)])
  return row.read
}

// Persist the attempt before I/O. Losing a reply (or the process) cannot make
// the same event eligible again, even if it was hidden at the next opt-in.
// An explicit rate-limit retry is held only by the original in-memory grant.
export function reservations(pool:Pool):Reserve{
  return (s,name,ids,stop)=>scoped(pool,s,scope(s),async c=>{
    if(s.device||!['director','lin'].includes(s.actor))fail(403)
    const read=new Set(await lockMarkers(c,s))
    const {book}=await snapshot(c,s,Date.now())
    if(stop.aborted||inQuiet(book.settings,new Date()))return null
    await setScope(c,s.tenant,scope(s))
    const candidates=new Map(ids.filter(id=>!read.has(id)).map(id=>[digest(name,id),id]))
    const {rows}=await c.query<{key:string}>(`SELECT key FROM flows,unnest($2::text[]) AS candidate(key)
      WHERE scope=$1 AND NOT (coalesce(body->'attempts','{}'::jsonb) ? key)`,[scope(s),[...candidates.keys()]])
    if(!rows.length)return []
    if(stop.aborted)return null
    const additions=Object.fromEntries(rows.map(({key})=>[key,true]))
    await c.query(`UPDATE flows SET rev=rev+1,updated_at=clock_timestamp(),
      body=jsonb_set(body,'{attempts}',coalesce(body->'attempts','{}'::jsonb)||$1::jsonb) WHERE scope=$2`,[additions,scope(s)])
    return rows.map(({key})=>candidates.get(key)!)
  })
}

export async function markRead(pool:Pool,s:Context,id:string,visible?:ReadonlySet<string>){
  await scoped(pool,s,scope(s),async c=>{
    const existing=await lockMarkers(c,s)
    if(!existing.includes(id)){
      // Keep active event markers even in a busy inbox. Only old, no longer
      // visible events compete for the bounded history. Retain ordering so
      // that a second tab can merge its acknowledgement under the same lock.
      let history=0
      const read=[id,...existing].filter(key=>visible?.has(key)||++history<=2048)
      await c.query('UPDATE flows SET rev=rev+1,updated_at=clock_timestamp(),body=body||$1::jsonb WHERE scope=$2',[{read},scope(s)])
      await notify(c,s.tenant,scope(s))
    }
  })
}
