import type {Message} from '../chat/engine-wire.ts'
import {generate,engineStatus} from '../chat/engine.ts'
import {codexEnabled,codexGenerate} from '../chat/codex.ts'
import {catalog,codexEntry,cleanResponse,hash,serviceFetch,type Provider} from './catalog.ts'
import type {Intent} from '../../shared/kernel.ts'
import type {Actor} from '../../shared/flows.ts'
import {fail} from '../store.ts'

export type Ask=(messages:Message[],schema:Record<string,unknown>|undefined,tokens:number,signal:AbortSignal)=>Promise<string>
async function configuredModel(p:Provider,messages:Message[],schema:Record<string,unknown>|undefined,tokens:number,signal:AbortSignal){
  const body={model:p.model,messages,max_tokens:tokens,stream:false,temperature:0,
    ...(p.thinking?{thinking:{type:p.thinking}}:{}),
    ...(schema?{response_format:{type:'json_schema',json_schema:{name:'step',strict:true,schema}}}:{})}
  const r=await serviceFetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},
    AbortSignal.any([signal,AbortSignal.timeout(90000)]))
  if(!r.ok){await r.body?.cancel();throw Error('指定模型服务拒绝请求（HTTP '+r.status+'），未切换到其他引擎。')}
  const data=await r.json() as {choices?:{message?:{content?:unknown;tool_calls?:unknown};finish_reason?:string}[]}
  const choice=data.choices?.[0]
  if(choice?.finish_reason==='length')throw Error('模型回复达到长度上限，未采纳截断内容。请核对模型配置或缩短输入。')
  if(!choice||choice.message?.tool_calls||typeof choice.message?.content!=='string'||choice.message.content.length>32000)
    throw Error('模型未返回完整的纯文本或结构化答案。')
  return cleanResponse(choice.message.content,p)
}
export function selectModel(actor:Actor,input:Intent,tenant?:string):Ask{
  if(input.model==='local')return async(messages,jsonSchema,maxTokens,signal)=>{
    if(engineStatus().state==='missing')fail(409,'本机模型尚未安装。')
    return cleanResponse(await generate(messages,{signal,maxTokens,temperature:0,jsonSchema}))
  }
  if(input.model==='rules')return async()=>fail(409,'这个任务需要选择一个模型。')
  if(codexEnabled()&&input.model===codexEntry.id)return async(messages,jsonSchema,maxTokens,signal)=>{
    if(!input.external?.confirmed||input.external.profile!==codexEntry.profile)fail(409,'请重新确认本次 Codex 任务的资料范围。')
    return cleanResponse(await codexGenerate(messages,{signal,jsonSchema,maxTokens}))
  }
  return async(messages,schema,tokens,signal)=>{
    const def=(await catalog(actor,tenant)).models.find(p=>p.id===input.model)
    if(!def||!input.external?.confirmed||input.external.profile!==hash(def))
      fail(409,'请重新确认当前模型的数据处理范围。')
    return configuredModel(def,messages,schema,tokens,signal)
  }
}
