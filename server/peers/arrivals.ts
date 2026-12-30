import {z} from 'zod'
import {fail} from '../store.ts'

const time=z.number().int().nonnegative()
export const grantDuration=8*60*60_000
export const grantWindow={
  after:time,until:time,seen:z.array(z.uuid()).max(200).optional(),
}
type Arrival={id:string;from:string;to:string;created:number;expires:number}
type Window={from:string;after:number;until:number;seen?:string[]}

// A grant begins at a particular sync, which can share its millisecond with
// both old and new mail. Remember only the IDs tied at that boundary.
export function afterSync(box:{now:number;tickets:Arrival[]},from:string,issuedAt?:number,duration=grantDuration){
  const now=Date.now()
  const expires=Math.min(issuedAt??now,now)+duration
  if(expires<=now)fail(409,'这次授权已过期，请刷新并重新确认。')
  const seen=box.tickets.filter(t=>t.from===from&&t.created===box.now).map(t=>t.id)
  return {after:box.now,until:box.now+(expires-now),seen,expires}
}

// For equal timestamps preserve the hub's insertion order. Older device
// files have no boundary snapshot and retain their strict timestamp cutoff.
export function firstArrival<T extends Arrival>(rule:Window,name:string|undefined,tickets:T[],now:number,accept?:(t:T)=>boolean){
  if(now>=rule.until)return
  let first:T|undefined
  for(const t of tickets){
    if(t.from!==rule.from||t.to!==name||t.created>now||t.expires<=now||t.created<rule.after||
      t.created===rule.after&&(!rule.seen||rule.seen.includes(t.id))||accept&&!accept(t))continue
    if(!first||t.created<first.created)first=t
  }
  return first
}
