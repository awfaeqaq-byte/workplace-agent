import {createHash} from 'node:crypto'
import {z} from 'zod'
import type {PeerAttempt,PeerCommand} from '../../shared/peer-work.ts'
import {fail} from '../store.ts'

const lifetime=24*60*60_000
const capacity=200
const time=z.number().int().nonnegative()
const attempt=z.strictObject({id:z.uuid(),issuedAt:time})
const receipt=attempt.extend({fingerprint:z.string().regex(/^[a-f0-9]{64}$/)})
export const submitted={attempt:attempt.optional()}
export const submissions=z.strictObject({through:time.optional(),entries:z.array(receipt).max(capacity)}).optional()
type Device={submissions?:z.infer<typeof submissions>}
type Command=Extract<PeerCommand,{op:'investigate'|'delegate'|'autonomy'}>|
  {op:'permit';from:string;question:string;answer:string;attempt?:PeerAttempt}

export function expireSubmissions(device:Device){
  const history=device.submissions
  if(!history)return false
  const cutoff=Date.now()-lifetime
  const kept=history.entries.filter(e=>e.issuedAt>cutoff)
  const forgetThrough=history.through!==undefined&&history.through<=cutoff
  if(kept.length===history.entries.length&&!forgetThrough)return false
  if(forgetThrough)delete history.through
  if(kept.length||history.through!==undefined)history.entries=kept
  else delete device.submissions
  return true
}

// The ticket identifies the conversation, not the user's decision to pay
// for an investigation or allow one automatic reply. Bind retries separately.
export function checkSubmission(device:Device,revision:number,cmd:Command){
  if(!cmd.attempt)return
  const {id,issuedAt}=cmd.attempt
  const now=Date.now()
  const expired='这次操作已过期，请刷新并重新确认。'
  if(issuedAt<=now-lifetime||issuedAt>now+60_000)fail(409,expired)
  const fields=cmd.op==='investigate'?[cmd.id,cmd.source]:cmd.op==='delegate'?
    [cmd.from,cmd.source,cmd.mode]:cmd.op==='autonomy'?[cmd.from,cmd.source,cmd.id,...(cmd.term?[cmd.term]:[])]:[cmd.from,cmd.question,cmd.answer]
  const fingerprint=createHash('sha256').update(JSON.stringify([revision,id,issuedAt,cmd.op,...fields])).digest('hex')
  const history=device.submissions
  const previous=history?.entries.find(entry=>entry.id===id)
  if(previous){
    if(previous.fingerprint!==fingerprint)fail(409,'操作编号与原身份或内容不符，请刷新核对。')
    return 'replayed' as const
  }
  if(history?.through!==undefined&&issuedAt<=history.through)fail(409,expired)
  return {id,issuedAt,fingerprint}
}

// Save this receipt and the action in one device-file replacement. If the
// bounded history fills, reject old unrecognized keys instead of reusing them.
export function recordSubmission(device:Device,entry:z.infer<typeof receipt>|undefined){
  if(!entry)return
  const history=device.submissions??={entries:[]}
  if(history.entries.length>=capacity){
    const removed=history.entries.shift()!
    history.through=Math.max(history.through??0,removed.issuedAt)
  }
  history.entries.push(entry)
}
