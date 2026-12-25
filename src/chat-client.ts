import type {ChatEvent,ChatView,Source,EditedText} from '../shared/chat.ts'
export async function call(path:string,rev:number,signal:AbortSignal,body?:unknown){
  const r=await fetch('/v1/chat/'+path,{signal,cache:'no-store',method:body===undefined?'GET':'POST',
    headers:{'x-session-revision':String(rev),...(body===undefined?{}:{'Content-Type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body)})
  if(!r.ok){
    const data=await r.json().catch(()=>({}))
    throw new Error(r.status===400?'请检查内容长度，去掉密钥、密码和特殊控制字符。':data.message||'当前身份无法执行此操作。')
  }
  return r
}
export async function converse(rev:number,signal:AbortSignal,thread:ChatView,text:string,source:Source,
  event:(ev:ChatEvent)=>void,edited?:EditedText,computer?:{client:string;id?:string}){
  const {id,rev:version,expired}=thread
  const route=computer?{source:'auto',computer}:{source,edited}
  const r=await call('send',rev,signal,{id,rev:version,text,expired,...route})
  if(!r.body)throw Error('对话流未连接，请重试。')
  const reader=r.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending=''
  try{
    for(;;){
      const {value,done}=await reader.read()
      if(done)throw Error('连接已中断，重新发送可以再试一次。')
      pending+=value
      let pos
      while((pos=pending.indexOf('\n'))>=0){
        const line=pending.slice(0,pos).trim()
        pending=pending.slice(pos+1)
        if(!line)continue
        const e:ChatEvent=JSON.parse(line)
        if(e.type==='failure')throw Error(e.message)
        if(e.type==='done')return e.view
        event(e)
      }
    }
  }finally{
    await reader.cancel().catch(()=>{})
  }
}
