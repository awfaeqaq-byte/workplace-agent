import {workspaceFetch} from './workspace-intent.ts'
import {sources,type ChatEvent,type ChatView,type Source,type EditedText,type Engine,type Ref,type Step,type Turn,type ChatGrant} from '../shared/chat.ts'

export class ChatIssue extends Error {
  uncertain:boolean
  expired:boolean
  constructor(message:string,{uncertain=false,expired=false}:{uncertain?:boolean;expired?:boolean}={}){
    super(message)
    this.uncertain=uncertain
    this.expired=expired
  }
}
const unknownResult=()=>new ChatIssue('连接中断，暂时无法确认结果。请先核对记录，避免重复执行。',{uncertain:true})

// The stream may be truncated even after the server commits the turn.
// Guard the fields rendered in the live pane and never replay a damaged event.
const isStep=(s:Step)=>typeof s?.title==='string'&&typeof s.detail==='string'
const isRef=(r:Ref)=>typeof r?.id==='string'&&typeof r.title==='string'&&typeof r.quote==='string'
const isArtifact=(kind:string)=>['answer','document','mail'].includes(kind)
const isDesk=(key:string)=>key!=='auto'&&Object.hasOwn(sources,key)
function isTurn(t:Turn){
  return typeof t?.key==='string'&&typeof t.text==='string'&&typeof t.output==='string'&&
    typeof t.title==='string'&&Number.isFinite(t.elapsed)&&isArtifact(t.kind)&&isDesk(t.desk)&&
    Array.isArray(t.steps)&&t.steps.every(isStep)&&Array.isArray(t.refs)&&t.refs.every(isRef)&&
    (!t.saved||typeof t.saved.content==='string'&&Number.isFinite(t.saved.version))
}
export function isEngine(value:Engine):boolean{
  return ['cold','starting','ready','generating','error','missing'].includes(value?.state)&&
    (value.provider===undefined||value.provider==='codex'||value.provider==='agency'&&
      (value.state==='missing'||!!value.profile&&typeof value.profile==='string')&&
      (!value.presentation||typeof value.presentation.pin==='string'&&Array.isArray(value.presentation.labels)&&
        value.presentation.labels.every(label=>typeof label==='string'))&&
      !!value.computer&&value.computer.provider===undefined&&isEngine(value.computer))&&
    typeof value.model==='string'&&typeof value.detail==='string'
}
export function readChat(value:unknown){
  const v=value as ChatView
  if(typeof v?.id!=='string'||!Number.isSafeInteger(v.rev)||!isEngine(v.engine)||!Array.isArray(v.turns)||
    (v.expired&&v.turns.length)||!v.turns.every(isTurn)){
    throw unknownResult()
  }
  return v
}
function validProgress(e:ChatEvent){
  switch(e?.type){
    case 'browser':return Object.keys(e).length===1
    case 'step':return isStep(e.step)
    case 'refs':return Array.isArray(e.refs)&&e.refs.every(isRef)
    case 'start':return isArtifact(e.kind)&&typeof e.title==='string'
    case 'token':return typeof e.text==='string'
    default:return false
  }
}

export async function call(path:string,rev:number,signal:AbortSignal,body?:unknown){
  const r=await workspaceFetch('/v1/chat'+(path?'/'+path:''),{signal,cache:'no-store',method:body===undefined?'GET':'POST',
    headers:{'x-session-revision':String(rev),...(body===undefined?{}:{'Content-Type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body)})
  if(!r.ok){
    const data=await r.json().catch(()=>({}))
    const expired=[401,403,404,409].includes(r.status)
    const message=r.status===400?'请检查内容长度，去掉密钥、密码和特殊控制字符。':
      (typeof data?.message==='string'&&data.message)||(expired?'当前身份或对话已变更，请核对后再试。':'暂时无法完成操作，请稍后再试。')
    throw new ChatIssue(message,{expired,uncertain:r.status>=500})
  }
  return r
}
type DeskTarget={client:string;id?:string}
export async function converse(rev:number,signal:AbortSignal,thread:ChatView,text:string,source:Source,
  event:(ev:ChatEvent)=>void,edited?:EditedText,computer?:DeskTarget,autoBrowser?:DeskTarget,agency?:ChatGrant):Promise<ChatView>{
  const {id,rev:version,expired}=thread
  const optional=source==='auto'&&!edited&&!computer&&!expired?autoBrowser:undefined
  const route=computer?{source:'auto',computer}:{source,edited,autoBrowser:optional,agency}
  const r=await call('send',rev,signal,{id,rev:version,text,expired,...route})
  if(!r.body)throw unknownResult()
  const reader=r.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending=''
  try{
    for(;;){
      const {value,done}=await reader.read()
      signal.throwIfAborted()
      // Process a complete final record even if a proxy stripped its trailing LF.
      pending+=done?'\n':value
      let pos
      while((pos=pending.indexOf('\n'))>=0){
        const line=pending.slice(0,pos).trim()
        pending=pending.slice(pos+1)
        if(!line)continue
        let e:ChatEvent
        try{e=JSON.parse(line)}catch{throw unknownResult()}
        if(e?.type==='failure'&&typeof e.message==='string')throw new ChatIssue(e.message,{expired:!!e.expired})
        if(e?.type==='done'){
          const view=readChat(e.view)
          if(view.id!==id||view.rev<=version)throw unknownResult()
          return view
        }
        if(!validProgress(e)||e.type==='browser'&&!computer&&!optional)throw unknownResult()
        event(e)
      }
      if(done)throw unknownResult()
    }
  }finally{
    await reader.cancel().catch(()=>{})
  }
}
