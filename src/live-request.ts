import type {LiveCommand,LiveState} from '../shared/live.ts'
import {workspaceFetch} from './workspace-intent.ts'

export async function request(rev:number,signal:AbortSignal,command?:LiveCommand,checkKey?:string):Promise<LiveState>{
  const response=await workspaceFetch('/v1/live',{
    method:command?'POST':'GET',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(command?.op==='policyProof'?60000:18000)]),
    headers:{'x-session-revision':String(rev),...(checkKey?{'x-live-create-key':checkKey}:{}),...(command?{'Content-Type':'application/json'}:{})},
    body:command?JSON.stringify(command):undefined,
  })
  const payload=await response.json()
  if(!response.ok)throw Object.assign(new Error(payload.message||'本次请求未完成，请刷新重试。'),{code:response.status})
  return payload
}
