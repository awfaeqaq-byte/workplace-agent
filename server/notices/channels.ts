import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import type {DeliveryStatus,NotificationChannel} from '../../shared/notices.ts'

// The channel never receives a title, goal, participant, link, or original message.
export type Envelope={channel:NotificationChannel;count:number;webhook?:string}
export type Outcome=Exclude<DeliveryStatus,'waiting'>
export type Deliver=(envelope:Envelope,signal:AbortSignal)=>Promise<Outcome>

export const wecomAddress=(value:string)=>/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[a-zA-Z0-9_-]{16,128}$/.test(value)
const script=[
  'on run argv',
  'display notification (item 1 of argv) with title "Nexus 管家"',
  'end run'
].join('\n')
export const macArgs=(message:string)=>['-e',script,message]

export async function sendWecom(address:string,message:string,signal:AbortSignal,post=fetch):Promise<Outcome>{
  if(!wecomAddress(address)||signal.aborted)return 'rejected'
  try{
    // Fetch may replay a string POST on HTTP 421. A one-shot body prevents
    // that implicit retry and preserves the vendor's JSON and content length.
    const data=Buffer.from(JSON.stringify({msgtype:'text',text:{content:message}}))
    const params:RequestInit&{duplex:'half'}={method:'POST',redirect:'error',signal,duplex:'half',
      headers:{'content-type':'application/json','content-length':String(data.length)},
      body:new ReadableStream({start(controller){controller.enqueue(data);controller.close()}})}
    const res=await post(address,params)
    if(!res.ok&&res.status!==429){
      await res.body?.cancel()
      return res.status>=400&&res.status<500&&![408,421].includes(res.status)?'rejected':'unknown'
    }
    let bytes=Buffer.alloc(0)
    if(res.body)for await(const chunk of res.body){
      if(bytes.length+chunk.byteLength>8192)return 'unknown'
      bytes=Buffer.concat([bytes,chunk])
    }
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim()
    if(res.status===429&&!text)return 'retry'
    const body:unknown=JSON.parse(text)
    if(!body||typeof body!=='object'||!('errcode' in body)||!Number.isSafeInteger(body.errcode))return 'unknown'
    if(res.status===429&&body.errcode!==45009)return 'unknown'
    if(body.errcode===0)return 'accepted'
    return body.errcode===45009?'retry':'rejected'
  }catch{
    // No proof the first POST failed. Never replay it or log a URL-bearing error.
    return 'unknown'
  }
}

export const deliver:Deliver=async({channel,count,webhook},stop)=>{
  if(!Number.isSafeInteger(count)||count<1||stop.aborted)return 'rejected'
  const signal=AbortSignal.any([stop,AbortSignal.timeout(8000)])
  const message='有 '+count+' 条新提醒，请打开 Nexus 管家查看。'
  if(channel==='wecom')return sendWecom(webhook??'','Nexus 管家 · '+message,signal)
  if(process.platform!=='darwin')return 'rejected'
  try{
    await promisify(execFile)('/usr/bin/osascript',macArgs(message),{
      signal,timeout:7000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin'}
    })
    return 'accepted'
  }catch{return 'unknown'}
}
