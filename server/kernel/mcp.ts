import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {ListToolsResultSchema,type Tool} from '@modelcontextprotocol/sdk/types.js'
import {isDeepStrictEqual} from 'node:util'
import type {ToolSpec,Intent} from '../../shared/kernel.ts'
import {fail} from '../store.ts'
import {hash,cleanResponse,serviceFetch,type Service} from './catalog.ts'

type ObjectMap=Record<string,unknown>
const object=(v:unknown):v is ObjectMap=>!!v&&typeof v==='object'&&!Array.isArray(v)
const bad=():never=>fail(422,'工具参数未通过检查，请按展示的 JSON Schema 填写。')
const reserved=new Set(['__proto__','prototype','constructor'])
function shape(schema:unknown,v:unknown,depth=0):void{
  if(!object(schema)||depth>8)bad()
  const s=schema as ObjectMap
  if(Array.isArray(s.enum)&&!s.enum.some(k=>isDeepStrictEqual(v,k)))bad()
  if(Object.hasOwn(s,'const')&&!isDeepStrictEqual(v,s.const))bad()
  if(s.type==='object'){
    if(!object(v))return bad()
    const props=object(s.properties)?s.properties:{}
    for(const k of Array.isArray(s.required)?s.required:[])if(!Object.hasOwn(v,k))bad()
    for(const [key,val] of Object.entries(v)){
      if(reserved.has(key)||!Object.hasOwn(props,key))bad()
      shape(props[key],val,depth+1)
    }
  }else if(s.type==='array'){
    if(!Array.isArray(v)||v.length>256||v.length<Number(s.minItems??0)||v.length>Number(s.maxItems??256))return bad()
    for(const i of v)shape(s.items,i,depth+1)
  }else if(s.type==='integer'||s.type==='number'){
    if(typeof v!=='number'||!Number.isFinite(v)||s.type==='integer'&&!Number.isSafeInteger(v)||
      v<Number(s.minimum??-Infinity)||v>Number(s.maximum??Infinity)||v<=Number(s.exclusiveMinimum??-Infinity)||v>=Number(s.exclusiveMaximum??Infinity))bad()
  }else if(s.type==='string'){
    if(typeof v!=='string'||[...v].length<Number(s.minLength??0)||[...v].length>Number(s.maxLength??16000))bad()
  }else if(s.type==='boolean'?typeof v!=='boolean':s.type==='null'?v!==null:true)bad()
}
// Local validation is intentionally conservative. Detailed constraints such
// as formats and pattern matching are the server's responsibility. Never
// evaluate executable schema code or regexes supplied by a connected service.
function example(s:unknown,d=0):unknown{
  if(!object(s)||d>7)return null
  if(Array.isArray(s.enum))return s.enum[0]
  if(Object.hasOwn(s,'const'))return s.const
  if(s.type==='object'){
    const props=object(s.properties)?s.properties:{}
    return Object.fromEntries(Object.entries(props).filter(([k])=>!reserved.has(k)&&Array.isArray(s.required)&&s.required.includes(k)).map(([k,v])=>[k,example(v,d+1)]))
  }
  return s.type==='array'?[]:s.type==='boolean'?false:s.type==='string'?'':s.type==='null'?null:0
}
export function validateArguments(t:ToolSpec,raw:string){
  if(raw.length>16000)bad()
  let args:unknown
  try{args=JSON.parse(cleanResponse(raw))}catch{return bad()}
  if(!object(args))return bad()
  shape(JSON.parse(t.schema),args)
  return args
}
function describe(svc:Service,tool:Tool):ToolSpec{
  const schema=cleanResponse(JSON.stringify(tool.inputSchema),svc)
  if(schema.length>16000)fail(422,'工具参数说明过长，已停用本次调用。')
  const description=cleanResponse(tool.description?.trim()||tool.name,svc).slice(0,500)
  return {name:tool.name,description,schema,example:JSON.stringify(example(tool.inputSchema),null,2),
    fingerprint:hash({svc,tool})}
}

async function connected<T>(svc:Service,outer:AbortSignal,fn:(client:Client,tools:ToolSpec[],signal:AbortSignal)=>Promise<T>){
  const signal=AbortSignal.any([outer,AbortSignal.timeout(25000)])
  const endpoint=new URL(svc.endpoint)
  let calls=0
  const transport=new StreamableHTTPClientTransport(endpoint,{
    reconnectionOptions:{maxRetries:0,initialReconnectionDelay:100,maxReconnectionDelay:100,reconnectionDelayGrowFactor:1},
    fetch:async(input,init={})=>{
      if(String(input)!==endpoint.href)throw Error('禁止 MCP 跳转到其他端点。')
      if(init.method==='POST'){
        if(typeof init.body!=='string')throw Error()
        const req=JSON.parse(init.body)
        if(!['initialize','notifications/initialized','notifications/cancelled','tools/list','tools/call','ping'].includes(req.method))
          throw Error()
        if(req.method==='tools/call'&&(!svc.tools.includes(req.params.name)||++calls>1))throw Error()
      }else if(!['DELETE','GET'].includes(init.method??'GET'))throw Error()
      return serviceFetch(svc,init,init.signal?AbortSignal.any([signal,init.signal]):signal)
    }
  })
  const client=new Client({name:'nexus-workbench',version:'1.0'},{capabilities:{}})
  try{
    await client.connect(transport,{signal,timeout:8000})
    const tools=new Map<string,ToolSpec>()
    let cursor:string|undefined
    for(let page=0;page<6;page++){
      const list=await client.request({method:'tools/list',params:cursor?{cursor}:{}},ListToolsResultSchema,{signal,timeout:8000})
      for(const tool of list.tools)if(svc.tools.includes(tool.name)){
        if(tools.has(tool.name))fail(409,'服务中有同名工具，请管理员检查。')
        tools.set(tool.name,describe(svc,tool))
      }
      cursor=list.nextCursor
      if(!cursor)break
      if(page===5)fail(422,'工具目录超过本次检查范围。')
    }
    return await fn(client,[...tools.values()],signal)
  }catch(e){
    outer.throwIfAborted()
    if(e instanceof Error&&'statusCode' in e&&[409,422].includes(Number(e.statusCode)))throw e
    fail(422,'MCP 连接超时或协议返回异常，请检查已配置的服务。')
  }finally{
    if(transport.sessionId&&!signal.aborted)await transport.terminateSession().catch(()=>{})
    await client.close().catch(()=>{})
  }
}
export const listRemote=(s:Service,signal:AbortSignal)=>connected(s,signal,async(_,tools)=>tools)
export function matchRemote(tools:ToolSpec[],remote:NonNullable<Intent['remote']>){
  const tool=tools.find(t=>t.name===remote.tool&&t.fingerprint===remote.schema)
  if(!tool)fail(409,'工具定义、范围或服务地址发生变化，请重新检查后发起。')
  return validateArguments(tool,remote.arguments)
}
export async function invokeRemote(s:Service,remote:NonNullable<Intent['remote']>,signal:AbortSignal,beforeSend:()=>Promise<void>){
  return connected(s,signal,async(client,tools,active)=>{
    const args=matchRemote(tools,remote)
    active.throwIfAborted()
    await beforeSend()
    active.throwIfAborted()
    const result=await client.callTool({name:remote.tool,arguments:args},undefined,{signal:active,timeout:14000})
    const content=Array.isArray(result.content)?result.content.flatMap(v=>v.type==='text'?[v.text]:[]):[]
    const body=JSON.stringify({text:content,data:result.structuredContent??null},null,2)
    if(!content.length&&!result.structuredContent||body.length>48000)fail(422,'未收到可展示的文字或结构化回执。')
    return {error:!!result.isError,output:cleanResponse(body,s)}
  })
}
