import {randomUUID} from 'node:crypto'
import type {NotificationChannel,NoticeChannel,NoticeUpdate} from '../../shared/notices.ts'
import {fail,type Context} from '../store.ts'
import type {Deliver} from './channels.ts'
import type {Messages,Reserve,Source} from './messages.ts'

type Channel=Required<Pick<NoticeChannel,'status'>>&{
  at?:string;webhook?:string;seen:Set<string>;stop:AbortController;next:number;failures:number;retry?:string[]
}
type Subscription={identity:Context;version:string;channels:Partial<Record<NotificationChannel,Channel>>}
const owner=(s:Context)=>JSON.stringify([s.tenant,s.actor,s.rev])
const unread=(messages:Messages)=>messages.items.filter(item=>!item.read&&!messages.localOnly?.has(item.id)).map(item=>item.id)
const names=['mac','wecom'] as const

// Delivery permissions belong to the running paired workspace. Secrets are
// never persisted or returned. An identity change requires fresh consent.
export function noticeRuntime(source:Source,deliver:Deliver,clock=Date.now,report?:(ok:boolean)=>void,reserve?:Reserve){
  const active=new Map<string,Subscription>()
  // A closed channel still needs a fresh form version. Reusing a fixed 'off'
  // would allow a delayed enable from another tab or an earlier service.
  const idle=new Map<string,string>()
  function idleVersion(key:string){
    const version=idle.get(key)
    if(version)return version
    if(idle.size>=512)idle.delete(idle.keys().next().value!)
    const issued=randomUUID()
    idle.set(key,issued)
    return issued
  }
  let flight:Promise<void>|undefined
  let closed=false
  function remove(sub:Subscription){
    for(const name of names)sub.channels[name]?.stop.abort()
    const key=owner(sub.identity)
    if(active.get(key)===sub)active.delete(key)
  }
  function state(s:Context,allowed:boolean){
    const permitted=allowed&&!closed&&!s.device
    const key=owner(s)
    const sub=permitted?active.get(key):undefined
    function describe(name:NotificationChannel):NoticeChannel{
      const channel=sub?.channels[name]
      return {available:permitted&&(name!=='mac'||process.platform==='darwin'),enabled:!!channel,
        ...(channel?{status:channel.status,at:channel.at}:{})}
    }
    return {version:permitted?sub?.version??idleVersion(key):'off',channels:{mac:describe('mac'),wecom:describe('wecom')}}
  }
  function change(s:Context,cmd:Exclude<NoticeUpdate,{op:'read'}>,messages:Messages){
    const key=owner(s)
    const current=active.get(key)
    if(closed||s.device||(current?.version??idle.get(key))!==cmd.version)fail(409,'通知设置已变化，请重新查看。')
    const sub:Subscription=current??{identity:{tenant:s.tenant,actor:s.actor,rev:s.rev},version:cmd.version,channels:{}}
    const old=sub.channels[cmd.channel]
    if(cmd.op==='enable'){
      if(old)fail(409,'这个渠道已经开启。')
      // New subscriptions never broadcast the backlog visible at opt-in.
      sub.channels[cmd.channel]={status:'waiting',seen:new Set(messages.items.map(item=>item.id)),stop:new AbortController(),
        webhook:cmd.webhook,next:0,failures:0}
    }else{
      old?.stop.abort()
      delete sub.channels[cmd.channel]
    }
    idle.delete(key)
    sub.version=randomUUID()
    if(Object.keys(sub.channels).length)active.set(key,sub)
    else remove(sub)
  }
  async function check(sub:Subscription,name:NotificationChannel){
    const channel=sub.channels[name]
    if(!channel||closed||channel.stop.signal.aborted||channel.next>clock())return
    // The source rechecks the original identity, current permissions, expiry
    // and quiet period immediately before each channel, including retries.
    const messages=await source(sub.identity)
    if(channel.stop.signal.aborted||closed||messages.quiet)return
    const ids=new Set(unread(messages))
    const remaining=channel.retry?.filter(id=>ids.has(id))
    if(remaining&&!remaining.length){
      channel.status='waiting'
      channel.failures=0
      delete channel.retry
    }
    // A new arrival has its own retry budget. Never include it in the last
    // attempt of a throttled batch. Drop withdrawn or already read items.
    const candidates=remaining?.length?remaining:[...ids].filter(id=>!channel.seen.has(id))
    if(!candidates.length)return
    const fresh=reserve&&!remaining?.length?await reserve(sub.identity,name,candidates,channel.stop.signal):candidates
    if(closed||channel.stop.signal.aborted||!fresh)return
    for(const id of candidates)channel.seen.add(id)
    if(!fresh.length)return
    let result
    try{result=await deliver({channel:name,webhook:channel.webhook,count:fresh.length},channel.stop.signal)}
    catch{result='unknown' as const}
    if(channel.stop.signal.aborted||closed)return
    const now=clock()
    channel.at=new Date(now).toISOString()
    if(result==='retry'&&channel.failures<2){
      channel.status='retry'
      channel.retry=fresh
      channel.next=now+(++channel.failures)*60_000
      return
    }
    channel.status=result==='retry'?'rejected':result
    delete channel.retry
    channel.failures=0
    channel.next=now+60_000
  }
  const cycle=async()=>{
    let ok=true
    // A slow webhook must not hold up every other workspace. Limit competing
    // reads and keep each workspace's own channels in order.
    const batch=[...active.values()]
    let cursor=0
    const worker=async()=>{
      while(!closed&&cursor<batch.length){
        const sub=batch[cursor++]
        try{
          for(const name of names)await check(sub,name)
        }catch(error){
          if([401,403,404,409].includes((error as {statusCode?:number})?.statusCode??0))remove(sub)
          else ok=false
          // Database outages wait for the next cycle. No access, no delivery.
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(4,batch.length)},worker))
    // One public sample per completed cycle, even when idle. A private
    // delivery receipt or an ended subscription is not a scheduler failure.
    if(!closed)report?.(ok)
  }
  function tick(){
    if(!flight&&!closed)flight=cycle().finally(()=>{flight=undefined})
    return flight
  }
  async function close(){
    closed=true
    idle.clear()
    for(const sub of active.values())remove(sub)
    await flight
  }
  return {tick,change,state,close}
}
