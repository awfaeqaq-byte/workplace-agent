import {readFileSync} from 'node:fs'
import {parseEnv} from 'node:util'
import type {AgencyModel} from '../../shared/agency.ts'
import {sensitive} from '../chat/content.ts'
import {hash,object} from './json.ts'

type Settings=Record<string,string|undefined>
export type ConfiguredModel=AgencyModel & {profile:string;title:string}
function settings():Settings{
  try{
    // Load as a unit. Never pair a shell credential with a URL from a different profile.
    return parseEnv(readFileSync(new URL('../../../.env',import.meta.url),'utf8').replace(/^\uFEFF/,''))
  }catch{throw Error('未找到完整的助理模型配置。')}
}
export class AgencyModelFailure extends Error{
  constructor(message:string){super(message);this.name='AgencyModelFailure'}
}
export function createAgencyModel(config:Settings=settings()):ConfiguredModel{
  const {DEEPSEEK_OPENAI_BASE_URL:base,DEEPSEEK_API_KEY:key,DEEPSEEK_MODEL:model}=config
  const invalid='请检查助理的模型名、服务地址与凭据。'
  if(!key||!base||!model||model.includes(key)||key.trim()!==key||!/^[-\w./:]{1,120}$/.test(model))throw Error(invalid)
  let endpoint:URL
  try{endpoint=new URL(base)}catch{throw Error(invalid)}
  const loopback=endpoint.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname)
  if(endpoint.protocol!=='https:'&&!loopback||endpoint.search||endpoint.hash||endpoint.username||endpoint.password||
    endpoint.href.includes(key))throw Error(invalid)
  endpoint.pathname=endpoint.pathname.replace(/\/+$/,'')+'/chat/completions'
  const profile=hash({endpoint:endpoint.href,model})
  const title=model+' · '+endpoint.host
  const ask:AgencyModel=async(messages,signal,schema)=>{
    signal.throwIfAborted()
    if(messages.some(m=>sensitive(m.content)||m.content.includes(key)))
      throw new AgencyModelFailure('获准材料包含疑似凭据，未向模型发送。')
    const stop=AbortSignal.any([signal,AbortSignal.timeout(90_000)])
    try{
      const r=await fetch(endpoint,{method:'POST',signal:stop,redirect:'error',credentials:'omit',cache:'no-store',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
        body:JSON.stringify({model,messages,stream:false,temperature:0,max_tokens:2048,
          response_format:schema?{type:'json_schema',json_schema:{name:'next_step',strict:true,schema}}:
            {type:'json_object'},thinking:{type:'disabled'}})})
      if(!r.ok||!r.body){
        await r.body?.cancel()
        throw new AgencyModelFailure('模型服务未完成请求（HTTP '+r.status+'）。')
      }
      const reader=r.body.getReader()
      const chunks:Buffer[]=[]
      let total=0
      for(;;){
        const {value,done}=await reader.read()
        if(done)break
        total+=value.byteLength
        if(total>1024*1024){await reader.cancel();throw new AgencyModelFailure('模型响应过大。')}
        chunks.push(Buffer.from(value))
      }
      const data:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const item=object(data)&&Array.isArray(data.choices)?data.choices[0]:undefined
      if(!object(item)||!object(item.message)||item.finish_reason==='length'||item.message.tool_calls||
          typeof item.message.content!=='string'||!item.message.content.trim()||item.message.content.length>32768||
          item.message.content.includes(key)||sensitive(item.message.content))throw new AgencyModelFailure('模型没有返回完整、安全的提议。')
      return item.message.content
    }catch(e){
      signal.throwIfAborted()
      if(e instanceof AgencyModelFailure)throw e
      throw new AgencyModelFailure(stop.aborted?'助理请求模型超时。':'模型连接或响应无效，未切换服务。')
    }
  }
  return Object.assign(ask,{profile,title})
}
