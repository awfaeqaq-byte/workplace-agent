import {useEffect,useRef,useState} from 'react'
import {ArrowUpRight,Network,RefreshCw,Send} from 'lucide-react'
import {Overlay} from './ui.tsx'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {peerKind,peerRecipient,peerText,type PeerIntent,type PeerKind} from './peer-intent.ts'
import {containsPrivateGoal} from './workbench-intent.ts'
import './peer-chat.css'

type Ask={op:'ask';id:string;as:string;to:string;question:string}
type Directory={name:string;origin:string;peers:string[];peerBinding?:string}
type State=Directory&{enabled:boolean;offline?:boolean;revoked?:boolean
  tickets:{id:string;from:string;to:string;question:string;status:string}[]}
type Props={onGroup?:()=>void;intent:PeerIntent;owner:object;sessionRev:number;open:boolean
  close:()=>void;normal:()=>void;sent:(name:string,kind:PeerKind)=>void}

const link='#/handoff?peers=1'
const issue='暂时无法核对结果。请到小组查看，或用原编号重试。'
const different='本机身份或小组已变更，请返回对话重新核对。'

class Recheck extends Error{}
async function mailbox(owner:object,rev:number,signal:AbortSignal,peerBinding?:string,cmd?:Ask):Promise<State>{
  if(workspaceOwner()!==owner)throw Error(different)
  const res=await workspaceFetch('/v1/chat/peers',{method:cmd?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(rev),...(cmd?{'content-type':'application/json'}:{}),
      ...(peerBinding?{'x-peer-binding':peerBinding}:{})},
    body:cmd?JSON.stringify(cmd):undefined,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])})
  if(res.status===401||res.status===403)throw Error('请使用已配对的个人工作区。')
  const result=await res.json()
  if(workspaceOwner()!==owner)throw Error(different)
  if(res.status===409)throw new Recheck(result.message||different)
  if(!res.ok)throw Error(result.message||'小组请求未完成。')
  if(!result.enabled)throw Error('当前工作区尚未启用跨电脑小组。')
  if(!result.name||result.revoked)throw Error('请先打开「小组管家」，粘贴邀请并加入小组。')
  if(result.offline)throw Error(cmd?issue:'暂时无法连接小组中继。')
  return result
}

function receipt(data:State,cmd:Ask){
  return data.name===cmd.as&&data.tickets.some(t=>t.id===cmd.id&&t.from===cmd.as&&t.to===cmd.to&&
    t.question===cmd.question&&(t.status==='pending'||t.status==='answered'))
}

// Keep drafts and an uncertain operation ID in memory only, until the source
// message or personal workspace changes. Opening the preview is always read-only.
export function PeerChat({onGroup,intent,sessionRev,owner,open,close,normal,sent}:Props){
  const [directory,setDirectory]=useState<Directory>()
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  const [to,setTo]=useState('')
  const [body,setBody]=useState(intent.body)
  const [sending,setSending]=useState(false)
  const initial=useRef<Pick<Directory,'name'|'origin'|'peerBinding'>|undefined>(undefined)
  const attempt=useRef<Ask|undefined>(undefined)
  const posting=useRef<AbortController|undefined>(undefined)
  const onSent=useRef(sent)
  onSent.current=sent
  useEffect(()=>{
    if(!open)return
    const controller=new AbortController()
    setError('')
    setDirectory(undefined)
    void mailbox(owner,sessionRev,controller.signal,initial.current?.peerBinding).then(data=>{
      if(controller.signal.aborted)return
      const {name,origin,peers,peerBinding}=data
      if(initial.current&&(initial.current.name!==name||initial.current.origin!==origin||initial.current.peerBinding!==peerBinding))throw Error(different)
      if(attempt.current&&receipt(data,attempt.current))return onSent.current(attempt.current.to,peerKind(attempt.current.question))
      if(!peers.length)throw Error('小组中暂无其他管家。请等队友加入后再试。')
      if(!initial.current)setTo(peerRecipient(intent,peers))
      initial.current={name,origin,peerBinding}
      setDirectory({name,origin,peers,peerBinding})
    }).catch(e=>{
      if(!controller.signal.aborted)setError(e instanceof Error&&e.name==='Error'?e.message:'暂时无法读取小组成员。')
    })
    return ()=>{controller.abort();posting.current?.abort()}
  },[open,owner,sessionRev,retry,intent.target])
  if(!open)return null
  const question=peerText(body,intent.kind)
  const task=peerKind(question)==='task'
  const label=task?'委托':'问题'
  const selected=directory?.peers.includes(to)?to:''
  const invalid=!question||question==='【委托】'?'请填写'+label+'内容。':question.length>300?'请缩短'+label+'内容。':
    containsPrivateGoal(question)?'请移除密钥、会议凭据或受限链接。':''
  const repeat=attempt.current?.to===selected&&attempt.current.question===question
  async function send(){
    if(!directory||posting.current||invalid||!selected||owner!==workspaceOwner())return
    const cmd:Ask=repeat&&attempt.current?attempt.current:
      {op:'ask',as:directory.name,id:crypto.randomUUID(),to:selected,question}
    const controller=new AbortController()
    attempt.current=cmd
    posting.current=controller
    setSending(true);setError('')
    try{
      const data=await mailbox(owner,sessionRev,controller.signal,directory.peerBinding,cmd)
      if(controller.signal.aborted)return
      if(!receipt(data,cmd))throw Error(issue)
      sent(cmd.to,peerKind(cmd.question))
    }catch(e){
      if(!controller.signal.aborted&&e instanceof Recheck)setDirectory(undefined)
      if(!controller.signal.aborted)setError(e instanceof Error&&e.name==='Error'?e.message:issue)
    }finally{
      posting.current=undefined
      if(!controller.signal.aborted)setSending(false)
    }
  }
  return <Overlay title={task?'核对小组委托':'核对小组提问'} sub="跨电脑 · 小组管家" close={()=>{if(!posting.current)close()}}>
    <div className="nx-peer-review">
      {directory?<><div className="nx-peer-path"><Network size={16}/><b>{directory.name}</b><span>经 {directory.origin}</span></div>
        <label>收件管家
          <select value={selected} disabled={sending} onChange={e=>setTo(e.target.value)}>
            <option value="">选择「{intent.target}」对应的队友</option>
            {directory.peers.map(p=><option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label><span>{label}内容 <small>{task&&'含【委托】标记共 '}{question.length} / 300 字</small></span>
          <textarea rows={4} value={body} disabled={sending} aria-invalid={!!invalid} onChange={e=>setBody(e.target.value)}/>
        </label>
        {invalid&&<span role="alert">{invalid}</span>}
        <p>{task?'由对方决定是否让管家协助调查。':'由对方本人或其授权管家答复。'}只发送这条{label}，不附带聊天记录。中继管理员可读，最多保留 24 小时。队友可能授权 Codex 处理来信。请先移除敏感信息。</p>
      </>:!error&&<p role="status">正在核对本机身份和小组成员…</p>}
      {error&&<div className="nx-peer-error" role="alert">{error}
        <div className="actions-row"><button type="button" onClick={()=>setRetry(n=>n+1)}><RefreshCw size={14}/>重新核对</button>
          {onGroup?<button type="button" onClick={onGroup}>查看小组</button>:<a href={link}>查看小组<ArrowUpRight size={15}/></a>}</div>
      </div>}
      <div className="actions-row end">
        <button type="button" className="btn" disabled={sending} onClick={normal}>改为仅对话</button>
        {directory&&<button type="button" className="btn primary" disabled={!!invalid||!selected||sending}
          onClick={()=>void send()}><Send size={15}/>{sending?'正在发送':repeat?'按原编号重试':'确认发送'+label}</button>}
      </div>
    </div>
  </Overlay>
}
