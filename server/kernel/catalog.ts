import {createHash} from 'node:crypto'
import {readFile,stat} from 'node:fs/promises'
import {z} from 'zod'
import {people,type Actor} from '../../shared/flows.ts'
import type {EngineSpec,ServerSpec} from '../../shared/kernel.ts'
import {installed,model,inherited} from '../chat/engine-process.ts'
import {codexEnabled,codexModel} from '../chat/codex.ts'
import {sensitive} from '../chat/content.ts'
import {fail} from '../store.ts'

export const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)
  ?Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v)).digest('hex')
const label=z.string().trim().min(1).max(80).refine(v=>!sensitive(v))
export const name=z.string().regex(/^[A-Za-z][\w.-]{0,63}$/)
const endpoint=z.string().max(512).refine(raw=>{
  try{
    const url=new URL(raw)
    return !url.username&&!url.password&&!url.search&&!url.hash&&!sensitive(raw)&&
      (url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='127.0.0.1'&&!!url.port)
  }catch{return false}
})
const common={
  id:name.refine(value=>!['local','rules'].includes(value)),
  title:label,endpoint,tenant:z.string().regex(/^team-[a-f0-9-]{36}$/).optional(),
  actors:z.array(z.enum(Object.keys(people) as [Actor,...Actor[]])).min(1),
  secretEnv:z.string().regex(/^NEXUS_SERVICE_[A-Z0-9_]{1,64}$/).optional()
}
const provider=z.strictObject({...common,model:z.string().min(1).max(120).regex(/^[A-Za-z0-9_./:@+-]+$/),
  // Only operators can opt in on compatible services. This is part of the
  // confirmed provider profile, never a free-form model request parameter.
  thinking:z.literal('disabled').optional()})
const server=z.strictObject({...common,tools:z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/)).min(1).max(32)})
const configuration=z.strictObject({
  models:z.array(provider).max(12).default([]),
  mcp:z.array(server).max(12).default([])
}).refine(c=>{
  const all=[...c.models,...c.mcp]
  return new Set(all.map(s=>s.id)).size===all.length
})
export type Service=z.infer<typeof server>
export type Provider=z.infer<typeof provider>
export type Catalog=z.infer<typeof configuration>&{issue?:string}
export const canRun=(actor:Actor)=>!['guest','status'].includes(actor)
export function validateCatalog(input:unknown,actor:Actor,tenant?:string):Catalog{
  const config=configuration.parse(input)
  const allowed=(v:Service|Provider)=>canRun(actor)&&v.actors.includes(actor)&&
    (v.tenant?tenant===v.tenant:!tenant&&!v.secretEnv&&new URL(v.endpoint).protocol==='http:')
  return {models:config.models.filter(allowed),mcp:config.mcp.filter(allowed)}
}
// Configurations are installed by an operator. Neither the model nor the
// browser can add endpoints or specify a credential on a per-call basis.
export async function catalog(actor:Actor,tenant?:string):Promise<Catalog>{
  const path=process.env.NEXUS_INTEGRATIONS
  if(!path)return {models:[],mcp:[]}
  try{
    const meta=await stat(path)
    if(!meta.isFile()||meta.size>65536)throw Error()
    return validateCatalog(JSON.parse(await readFile(path,'utf8')),actor,tenant)
  }catch{return {models:[],mcp:[],issue:'接入配置无效，已停用自定义模型和 MCP 服务。请管理员检查配置。'}}
}
const available=(def:Service|Provider)=>!def.secretEnv||!!process.env[def.secretEnv]
export const codexEntry:EngineSpec={
  id:'nexus-codex',title:'Codex',model:codexModel,location:'operator',host:'OpenAI · 消耗账户额度',
  profile:hash({engine:'codex-cli',model:codexModel,scope:'single-run'}),available:true,
}
export function publicModels(config:Catalog):EngineSpec[]{
  return [
    {id:'local',title:'本机快速模型',model,location:'local',profile:hash(model),available:installed()||!!inherited()},
    ...(codexEnabled()?[codexEntry]:[]),
    ...config.models.filter(p=>!codexEnabled()||p.id!==codexEntry.id).map(p=>({id:p.id,title:p.title,model:p.model,location:'operator' as const,host:new URL(p.endpoint).host,
      profile:hash(p),available:available(p)})),
    {id:'rules',title:'本地工具',model:'无需模型',location:'builtin',profile:'builtin',available:true}
  ]
}
export function publicServices(config:Catalog):ServerSpec[]{
  return config.mcp.map(s=>({id:s.id,title:s.title,host:new URL(s.endpoint).host,tools:s.tools,ready:available(s)}))
}
export function requireService(config:Catalog,id:string){
  const svc=config.mcp.find(s=>s.id===id)
  if(!svc||!available(svc))fail(403,'未授权此服务或服务尚未配置。')
  return svc
}

// The SDK may attempt resumption or discovery. Permit exactly the configured
// endpoint. No browser cookies, implicit redirects, or forwarded credentials.
export async function serviceFetch(def:Service|Provider,init:RequestInit,signal:AbortSignal){
  const key=def.secretEnv?process.env[def.secretEnv]:''
  if(def.secretEnv&&!key)fail(409,'缺少服务凭据，未发起请求。')
  const headers=new Headers(init.headers)
  headers.delete('cookie')
  headers.delete('authorization')
  if(key)headers.set('authorization','Bearer '+key)
  const response=await fetch(def.endpoint,{...init,signal,headers,redirect:'error',credentials:'omit',cache:'no-store'})
  if(!response.body)return response
  const limit=1024*1024
  let bytes=0
  const body=response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(value,controller){
      bytes+=value.byteLength
      if(bytes>limit)throw Error('服务返回过大。')
      controller.enqueue(value)
    }
  }))
  return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers})
}
export function cleanResponse(input:string,def?:Service|Provider){
  const token=def?.secretEnv?process.env[def.secretEnv]:''
  if(!input.trim()||sensitive(input)||token&&input.includes(token)||!input.isWellFormed()||input.includes('\0'))
    fail(422,'返回内容为空或包含敏感信息，已停止展示。')
  return input
}
