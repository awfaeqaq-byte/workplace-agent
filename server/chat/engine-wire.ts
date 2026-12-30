import {request,type IncomingMessage} from 'node:http'
import type {AgencyMessage} from '../../shared/agency.ts'
import {parseRecord} from '../eval/json.ts'

export type Address={port:number;key:string;model:string}
export type Message=AgencyMessage
export type Generation={
  signal:AbortSignal;onToken?:(text:string)=>void;maxTokens?:number;temperature?:number
  jsonSchema?:Record<string,unknown>
  beforeSend?:()=>Promise<void>
}

// Stop waiting without cancelling a shared warm-up or another caller's work.
export function untilAbort<T>(job:Promise<T>,signal:AbortSignal){
  return new Promise<T>((resolve,reject)=>{
    const cancel=()=>reject(new DOMException('对话已取消','AbortError'))
    signal.addEventListener('abort',cancel,{once:true})
    if(signal.aborted)cancel()
    job.then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel))
  })
}

export class StructuredAnswerError extends Error{
  constructor(){super('本机模型未返回有效的结构化答复')}
}

// Validate the envelope before exposing any structured data. The caller
// still checks its own schema, action and permissions.
export function checkStructuredAnswer(text:string,schema:Record<string,unknown>){
  try{
    const answer=parseRecord(text)
    if(schema.type==='object'&&(!answer||typeof answer!=='object'||Array.isArray(answer)))throw Error()
  }catch{throw new StructuredAnswerError()}
}

// Match the local eval transport. No cookies, ambient proxy, DNS, redirects or
// third-party API keys. Only the per-launch bearer is attached to the fixed host.
function send(addr:Address,signal:AbortSignal,body?:string){
  return new Promise<IncomingMessage>((resolve,reject)=>{
    const req=request({
      hostname:'127.0.0.1',port:addr.port,agent:false,signal,
      method:body?'POST':'GET',path:body?'/v1/chat/completions':'/health',
      headers:{authorization:'Bearer '+addr.key,...(body?{
        'content-type':'application/json','content-length':Buffer.byteLength(body),accept:'text/event-stream',
      }:{})},
    },resolve)
    req.on('error',()=>reject(Error('本机推理连接中断')))
    req.end(body)
  })
}

export async function healthy(addr:Address,signal:AbortSignal){
  const res=await send(addr,signal)
  res.destroy()
  return res.statusCode===200
}

// Keep only final answer text. Some templates emit tags across multiple deltas
// even with thinking disabled. Hold possible tag and secret prefixes until safe.
function answerOnly(secret:string,emit:(s:string)=>void){
  const markers=['<think>','</think>','<analysis>','</analysis>','<thinking>','</thinking>']
  const hidden:string[]=[]
  let pending='',answer=''
  function write(text:string,last=false){
    pending+=text
    let out=''
    while(pending){
      const lower=pending.slice(0,12).toLowerCase()
      const tag=markers.find(k=>lower.startsWith(k))
      if(tag){
        if(!tag.startsWith('</'))hidden.push(tag)
        else if(hidden.length&&hidden.pop()!=='<'+tag.slice(2))throw Error('本机模型答复格式错误')
        pending=pending.slice(tag.length)
        continue
      }
      if(pending.startsWith(secret))throw Error('模型输出含受限内容')
      if(markers.some(k=>k.startsWith(lower))||secret.startsWith(pending)){
        if(!last)break
        if(pending.length>=8 && secret.startsWith(pending))throw Error('模型输出含受限内容')
      }
      if(!hidden.length)out+=pending[0]
      pending=pending.slice(1)
    }
    if(out){
      answer+=out
      if(answer.length>65536)throw Error('本机答复过长')
      emit(out)
    }
  }
  return {write,end:()=>{
    write('',true)
    if(hidden.length||!answer.trim())throw Error('本机模型未返回完整答复')
    return answer
  }}
}

export async function complete(addr:Address,messages:Message[],options:Generation){
  const {signal,onToken,jsonSchema,maxTokens=1024,temperature=0.35}=options
  signal.throwIfAborted()
  if(!Number.isInteger(maxTokens)||maxTokens<1||maxTokens>8192 || !Number.isFinite(temperature)||temperature<0||temperature>2)
    throw Error('生成参数超出本机模型范围')
  if(!messages.length||messages.some(m=>!['system','user','assistant'].includes(m.role)||typeof m.content!=='string'))
    throw Error('对话内容无效')
  const body=JSON.stringify({
    model:addr.model,messages:messages.map(({role,content})=>({role,content})),
    stream:true,max_tokens:maxTokens,temperature,chat_template_kwargs:{enable_thinking:false},
    ...(jsonSchema?{response_format:{type:'json_schema',json_schema:{name:'nexus_route',strict:true,schema:jsonSchema}}}:{}),
  })
  if(Buffer.byteLength(body)>256*1024)throw Error('本轮对话过长，请缩短消息')
  const res=await send(addr,signal,body)
  try{
    if(res.statusCode!==200)throw Error('本机推理 HTTP '+res.statusCode+(res.statusCode===400?'，请检查上下文长度和参数':''))
    if(!res.headers['content-type']?.startsWith('text/event-stream'))throw Error('本机推理未返回流式数据')
    const content=answerOnly(addr.key,token=>{signal.throwIfAborted();if(!jsonSchema)onToken?.(token)})
    let buf='',received=0,done=false,stopped=false
    function frame(line:string){
      if(!line.startsWith('data:'))return
      const data=line.slice(5).trim()
      if(data==='[DONE]'){done=true;return}
      if(!data)return
      let parsed
      try{parsed=JSON.parse(data)}catch{throw Error('本机推理返回了无效数据')}
      if(!Array.isArray(parsed?.choices)||parsed.error||parsed.choices.length>1)throw Error('本机推理返回异常')
      if(!parsed.choices.length)return
      const choice=parsed.choices[0],delta=choice?.delta
      if(!delta||delta.tool_calls?.length||delta.function_call)throw Error('拒绝未经授权的模型动作')
      if(delta.content!=null){
        if(typeof delta.content!=='string'||(stopped&&delta.content))throw Error('本机模型答复格式错误')
        content.write(delta.content)
      }
      if(choice.finish_reason!=null){
        if(choice.finish_reason!=='stop')throw Error(choice.finish_reason==='length'?'本轮回答达到长度上限':'本机模型输出中断')
        stopped=true
      }
    }
    // A replacement character inside JSON could silently change an action
    // or its target. Preserve split UTF-8 sequences and reject corrupt ones.
    const decoder=new TextDecoder('utf-8',{fatal:true})
    function decode(chunk?:Buffer){
      try{return decoder.decode(chunk,{stream:!!chunk})}catch{throw Error('本机推理返回了无效数据')}
    }
    for await(const chunk of res){
      signal.throwIfAborted()
      received+=chunk.length
      if(received>8*1024*1024)throw Error('本机模型响应超出上限')
      buf+=decode(chunk)
      const lines=buf.split('\n')
      buf=lines.pop()!
      for(const line of lines){
        frame(line)
        if(done)break
      }
      if(done)break
    }
    signal.throwIfAborted()
    if(!done){
      buf+=decode()
      if(buf.trim())frame(buf)
    }
    if(!done&&!stopped)throw Error('本机推理流意外中断')
    const answer=content.end()
    if(jsonSchema){
      checkStructuredAnswer(answer,jsonSchema)
      onToken?.(answer)
    }
    signal.throwIfAborted()
    return answer
  }finally{res.destroy()}
}
