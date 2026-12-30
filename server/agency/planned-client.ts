import {object} from './json.ts'

// Both validate() and reviewIssue() enforce this limit on the structured text.
export const proposalLimit=32768

/** Transport only. No action is exposed until a complete proposal can be
 * passed to the same validation and independent review as a JSON response. */
export async function readPlannedResponse(response:Response,refresh:()=>void):Promise<unknown>{
  const reader=response.body!.getReader()
  const stream=response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let bytes=0,buffer='',content='',finished=false,done=false
  function consume(line:string){
    if(!line.startsWith('data:'))return
    const payload=line.slice(5).trim()
    if(!payload)return
    if(payload==='[DONE]'){done=true;return}
    const event:unknown=JSON.parse(payload)
    if(!object(event)||event.error||!Array.isArray(event.choices))throw Error()
    if(!event.choices.length)return // optional usage-only frame
    const choice=event.choices[0]
    if(finished||event.choices.length!==1||!object(choice)||choice.index!==undefined&&choice.index!==0)throw Error()
    const delta=choice.delta??choice.message??{}
    if(!object(delta)||delta.function_call||delta.refusal||
       delta.tool_calls!=null&&(!Array.isArray(delta.tool_calls)||delta.tool_calls.length))throw Error()
    // Ignore reasoning and metadata. Only assistant content can be a proposal.
    if(delta.content!=null){
      if(typeof delta.content!=='string'||content.length+delta.content.length>proposalLimit)throw Error()
      content+=delta.content
    }
    if(choice.finish_reason!=null){
      if(choice.finish_reason!=='stop')throw Error()
      finished=true
    }
  }
  try{
    while(!done){
      const chunk=await reader.read()
      if(chunk.done)break
      if(!chunk.value.byteLength)continue
      refresh()
      bytes+=chunk.value.byteLength
      if(bytes>(stream?16:1)*1024*1024)throw Error()
      buffer+=decoder.decode(chunk.value,{stream:true})
      if(stream){
        const lines=buffer.split('\n')
        buffer=lines.pop()!
        for(const line of lines){
          consume(line)
          if(done)break
        }
        if(buffer.length>1024*1024)throw Error()
      }
    }
    buffer+=decoder.decode()
    if(!stream){
      const data:unknown=JSON.parse(buffer)
      if(!object(data)||data.error||!Array.isArray(data.choices)||data.choices.length!==1)throw Error()
      return data
    }
    if(!done&&buffer.trim())consume(buffer)
    if(!finished)throw Error()
    return {choices:[{finish_reason:'stop',message:{content}}]}
  }finally{await reader.cancel().catch(()=>{})}
}
