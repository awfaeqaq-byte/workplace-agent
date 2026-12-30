import {readFile} from 'node:fs/promises'
import {createHash,randomUUID} from 'node:crypto'
import {request as httpRequest,type IncomingMessage} from 'node:http'
import {request as httpsRequest} from 'node:https'
import {z} from 'zod'
import {actionLabels,objectName,type BusinessAction,type Kind} from '../../shared/bridge.ts'
import {people,type Actor} from '../../shared/flows.ts'
import {sensitive} from '../chat/content.ts'

export const kind=z.enum(Object.keys(actionLabels) as Kind[])
const config=z.strictObject({
  name:z.string().trim().min(2).max(48).refine(v=>!sensitive(v)),
  base:z.string().max(500),
  tokenEnv:z.string().regex(/^NEXUS_BRIDGE_(?:[A-Z0-9_]+_)?TOKEN$/),
  kinds:z.array(kind).min(1).max(2),
  actors:z.array(z.enum(Object.keys(people) as Actor[])).min(1),
  tenant:z.string().min(8).max(128).optional(),
  timeoutMs:z.number().int().min(200).max(15000).default(5000)
})
const receipt=z.strictObject({
  id:z.uuid(),kind,target:z.string().regex(objectName),digest:z.string().regex(/^[a-f0-9]{64}$/),
  status:z.enum(['confirmed','rejected','pending']),receipt:z.string().regex(objectName).optional()
})
export type Ack={status:'unknown'|'confirmed'|'rejected'|'pending';receipt:string;note:string}
export type Connector=NonNullable<Awaited<ReturnType<typeof readConfig>>>
const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
export const digest=(kind:Kind,target:string,message:string)=>hash(JSON.stringify({kind,target,message}))

export async function readConfig(){
  const path=process.env.NEXUS_BRIDGE_CONFIG
  if(!path)return
  try{
    const v=config.parse(JSON.parse(await readFile(path,'utf8')))
    const base=new URL(v.base)
    if(base.protocol!=='https:'&&!(base.protocol==='http:'&&base.hostname==='127.0.0.1')||
      base.username||base.password||base.search||base.hash||base.protocol==='https:'&&!v.tenant)throw Error()
    const secret=process.env[v.tokenEnv]
    if(!secret||!/^[!-~]{16,2048}$/.test(secret))throw Error()
    const root=base.href.replace(/\/+$/,'')
    return {...v,root,secret,endpoint:hash(root+'|'+v.tokenEnv),worker:randomUUID()}
  }catch{console.warn('[bridge] 企业端配置无效，仅启用回调接收。')}
}
const uncertain=(note:string):Ack=>({status:'unknown',receipt:'',note})
export async function request(service:Connector,action:BusinessAction,method:'POST'|'GET',stop?:AbortSignal):Promise<Ack>{
  const {id,kind,target,digest:fingerprint,message}=action
  const path=method==='GET'?'/actions/'+id:kind==='ticket_note'?'/tickets/'+target+'/notes':'/customers/'+target+'/follow-ups'
  try{
    // Fetch may replay a request on HTTP 421 even with redirect:'error'.
    // The HTTP client here issues exactly one request and follows no redirects.
    stop?.throwIfAborted()
    const timeout=AbortSignal.timeout(service.timeoutMs)
    const bytesToSend=method==='POST'?Buffer.from(JSON.stringify({id,kind,target,message,digest:fingerprint})):undefined
    const send=service.root.startsWith('https:')?httpsRequest:httpRequest
    const res=await new Promise<IncomingMessage>((resolve,reject)=>{
      const req=send(service.root+path,{
        method,signal:stop?AbortSignal.any([stop,timeout]):timeout,
        headers:{authorization:'Bearer '+service.secret,accept:'application/json',
          ...(bytesToSend?{'content-type':'application/json','content-length':bytesToSend.length,'idempotency-key':id}:{})}
      },resolve)
      req.once('error',reject)
      req.end(bytesToSend)
    })
    if(!res.statusCode||res.statusCode<200||res.statusCode>=300||!/^application\/json\s*(?:;|$)/i.test(res.headers['content-type']||'')){
      res.destroy()
      return uncertain('未找到可核对的回执，不重发。')
    }
    let bytes=Buffer.alloc(0)
    for await(const chunk of res){
      if(bytes.length+chunk.byteLength>8192)return uncertain('回执超出允许长度。')
      bytes=Buffer.concat([bytes,chunk])
    }
    const ack=receipt.parse(JSON.parse(bytes.toString()))
    if(ack.id!==id||ack.kind!==kind||ack.target!==target||ack.digest!==fingerprint||
      ack.status!=='pending'&&!ack.receipt||sensitive(ack.receipt??''))
      return uncertain('回执的动作、对象、正文摘要或凭证不匹配。')
    return {status:ack.status,receipt:ack.receipt??'',note:ack.status==='confirmed'?'动作号、对象和内容摘要一致。':
      ack.status==='pending'?'仅已受理，等待最终回执。':'服务方明确拒绝。'}
  }catch{return uncertain(stop?.aborted?'本轮后台查询已中断，恢复后仍按原号核对。':'超时、服务不可达或回执无效，待核对。')}
}
