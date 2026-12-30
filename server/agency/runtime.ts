import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {z} from 'zod'
import type {AgencyMessage,Bag} from '../../shared/agency.ts'
import {encode} from './json.ts'

// A trusted server option. No HTTP field, event, attachment or tool response can
// select or reset these limits. The legacy host continues to omit this option.
export type AgencyRuntime={
  actionLimit:number|null;requestLimit:number|null;turnTimeoutMs:number|null
  contextWindow:number;threshold:number;quoteBudget:number;maxTokens:number;streamIdleTimeoutMs:number
}
export type WindowStats={
  tokens:number;before:number;compacted:boolean;omitted:number;exact:boolean
  repeated:number;reminder:boolean
}
const positive=z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const ratio=z.number().positive().max(1)
const route=z.object({contextWindow:positive,maxOutputTokens:positive.optional()})
const format=z.object({
  loop:z.object({actionLimit:positive.nullable(),requestLimit:positive.nullable(),turnTimeoutMs:positive.max(2147483647).nullable()}),
  provider:z.object({defaultContextWindow:positive,models:z.record(z.string(),route),maxTokens:positive,
    streamIdleTimeoutMs:positive.max(2147483647),marginTokens:positive,marginRoomShare:positive,minRequestTokens:positive}),
  routes:z.record(z.string(),z.record(z.string(),route)),
  compaction:z.object({auto:z.literal(true),thresholdRatio:ratio,headroomTokens:positive,quoteRatio:ratio,quoteTokens:positive}),
  reminder:z.object({thresholds:z.array(positive).nonempty()}),
})
let config:z.infer<typeof format>|undefined
function settings(){
  return config??=format.parse(JSON.parse(readFileSync(new URL('./dsh-profile.json',import.meta.url),'utf8')))
}
export function runtimeFor(model:string,host=''):AgencyRuntime{
  const {provider:p,loop,compaction:c,routes}=settings()
  const route=routes[host]?.[model]??p.models[model]
  const contextWindow=route?.contextWindow??p.defaultContextWindow
  const threshold=Math.floor(Math.min(contextWindow*c.thresholdRatio,contextWindow-c.headroomTokens))
  if(threshold<1)throw Error('上下文窗口小于预留空间。')
  return Object.freeze({...loop,contextWindow,threshold,
    quoteBudget:Math.min(c.quoteTokens,Math.floor(contextWindow*c.quoteRatio)),
    maxTokens:Math.min(p.maxTokens,route?.maxOutputTokens??p.maxTokens),
    streamIdleTimeoutMs:p.streamIdleTimeoutMs})
}
export function shouldRemind(count:number){return settings().reminder.thresholds.includes(count)}
export function requestCap(limit:number,window:number,estimate:number){
  const {marginRoomShare,marginTokens,minRequestTokens}=settings().provider
  const room=window-estimate
  if(room<minRequestTokens)return 0
  return Math.min(limit,Math.max(minRequestTokens,Math.floor(room-Math.min(marginTokens,room/marginRoomShare))))
}
export const estimateTokens=(text:string)=>Buffer.byteLength(text)
const counter=fileURLToPath(new URL('./tokens.py',import.meta.url))
// Only digests and integer counts persist in process memory, never prompts.
const measured=new Map<string,number>()
async function exactTokens(text:string,signal:AbortSignal){
  signal.throwIfAborted()
  const key=createHash('sha256').update(text).digest('hex')
  const cached=measured.get(key)
  if(cached!==undefined)return cached
  const count=await new Promise<number>((resolve,reject)=>{
    const child=spawn(process.platform==='win32'?'python.exe':'python3',['-I','-S','-B',counter],{
      windowsHide:true,stdio:['pipe','pipe','ignore'],signal,timeout:60000})
    let result=''
    const fail=()=>reject(signal.aborted?signal.reason:Error('长上下文分词器未就绪，请运行 python scripts/install-agency-context.py。'))
    child.on('error',fail)
    child.stdout.on('data',d=>{result+=d})
    child.stdin.on('error',()=>{})
    child.on('close',code=>{
      if(code!==0||!/^\d+$/.test(result.trim()))return fail()
      resolve(Number(result))
    })
    child.stdin.end(text,'utf8')
  })
  if(measured.size>=96)measured.delete(measured.keys().next().value!)
  measured.set(key,count)
  return count
}
export async function requestTokens(messages:AgencyMessage[],schema:Bag|undefined,runtime:AgencyRuntime,signal:AbortSignal){
  signal.throwIfAborted()
  const parts=messages.map(m=>m.content)
  if(schema)parts.push(encode(schema))
  const overhead=16*messages.length+64
  const upper=parts.reduce((n,x)=>n+estimateTokens(x),overhead)
  if(upper<Math.min(runtime.threshold,runtime.contextWindow-runtime.maxTokens-settings().provider.marginTokens))
    return {tokens:upper,exact:false}
  // The same chunk size and offline vocabulary as the planning host.
  const tokens=await exactTokens(parts.join('\n'),signal)
  return {tokens:tokens+overhead,exact:true}
}
