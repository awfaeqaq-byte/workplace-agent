import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowLeft,Check,CornerUpLeft,LoaderCircle,RefreshCw,Send,ShieldCheck,X} from 'lucide-react'
import type {PeerWork} from '../shared/peer-work.ts'
import {PeerAvatar} from './PeerAvatar.tsx'
import type {Ticket} from './PeerPanel.tsx'
import {peerText} from './peer-intent.ts'
import {Overlay} from './ui.tsx'
import {containsPrivateGoal} from './workbench-intent.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import './peer-conversation.css'

type Props={name:string;self?:string;peerBinding?:string;closeLabel?:string;sessionRev:number;onClose:()=>void;onUpdate:()=>void}
type Command={op:'ask';as:string;to:string;id:string;question:string}|{op:'reply';as:string;id:string;answer:string}
type Box={enabled:boolean;origin:string;name?:string;peerBinding?:string;offline?:boolean;revoked?:boolean;peers:string[];tickets:Ticket[];work?:PeerWork[]}
type Thread={self:string;origin:string;items:Ticket[];automatic:Set<string>}
type Note={text:string;task:boolean;attempt?:string}
type Drafts={reply?:string;notes:Record<string,Note>}
const blank:Note={text:'',task:false}

// Never persist a transcript or a permission. A draft can only be recovered
// after this exact workspace, local member, group and peer have been verified.
const memory=new WeakMap<object,Map<string,{at:number;drafts:Drafts}>>()
function draftsFor(owner:object){
  const entries=memory.get(owner)??new Map<string,{at:number;drafts:Drafts}>()
  for(const [key,draft] of entries)if(Date.now()-draft.at>900_000)entries.delete(key)
  memory.set(owner,entries)
  return entries
}

function receipt(thread:Thread,cmd:Command,name:string){
  return cmd.as===thread.self&&thread.items.some(t=>t.id===cmd.id&&(cmd.op==='ask'?
    t.from===cmd.as&&t.to===name&&t.question===cmd.question&&t.status!=='cancelled':
    t.from===name&&t.to===cmd.as&&t.status==='answered'&&t.answer===cmd.answer))
}
function canReply(thread:Thread,t:Ticket){
  return t.to===thread.self&&t.status==='pending'&&t.expires>Date.now()&&!thread.automatic.has(t.id)
}

const stamp=(ts:number)=>new Date(ts).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const changed='小组或本机身份已变化，请重新选择联系人。'
const offline='暂时无法连接小组。请检查网络后刷新对话。'
const uncertain='还未收到发送回执。请刷新对话核对，重试会沿用原编号。'
class Unavailable extends Error{}

export function PeerConversation(props:Props){
  return <Conversation key={props.sessionRev+'/'+props.self+'/'+props.name+'/'+props.peerBinding} {...props}/>
}

function Conversation({name,self:expected,peerBinding,closeLabel='返回我的管家',sessionRev,onClose,onUpdate}:Props){
  const [owner]=useState(workspaceOwner)
  const [thread,show]=useState<Thread>()
  const [blocked,block]=useState('')
  const [error,warn]=useState('')
  const [busy,wait]=useState(false)
  const [drafts,edit]=useState<Drafts>({notes:{}})
  const latest=useRef(drafts)
  const [review,preview]=useState<Command>()
  const [notice,tell]=useState('')
  const input=useRef<HTMLTextAreaElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const pinned=useRef(true)
  const scope=useRef('')
  const binding=useRef(peerBinding)
  const signature=useRef<string|undefined>(undefined)
  const active=useRef<AbortController|null>(null)
  const sending=useRef(false)
  const updating=useRef(onUpdate)
  updating.current=onUpdate

  function save(next:Drafts){
    if(!scope.current||workspaceOwner()!==owner)return
    latest.current=next
    edit(next)
    const notes=Object.fromEntries(Object.entries(next.notes).filter(([,n])=>n.text.trim()&&!containsPrivateGoal(n.text)))
    const entries=draftsFor(owner)
    if(Object.keys(notes).length)entries.set(scope.current,{at:Date.now(),drafts:{reply:next.reply,notes}})
    else entries.delete(scope.current)
  }
  function reconcileDrafts(fresh:Thread){
    // An offline mailbox proves nothing. Once it is verified, remove drafts
    // tied to closed or withdrawn tickets without clearing unrelated questions.
    const open=new Set(fresh.items.filter(t=>t.to===fresh.self&&t.status==='pending').map(t=>t.id))
    const current=latest.current
    const keep=(id:string)=>id==='new'||open.has(id)
    const removed=current.reply&&!open.has(current.reply)
    if(!removed&&Object.keys(current.notes).every(keep))return
    const notes=Object.fromEntries(Object.entries(current.notes).filter(([id])=>keep(id)))
    save({reply:removed?undefined:current.reply,notes})
    if(removed){
      preview(undefined)
      warn('')
      tell('原来信已撤回、到期或已有答复，已移除对应的答复草稿。')
    }
  }
  function focus(){requestAnimationFrame(()=>input.current?.focus({preventScroll:true}))}
  function select(reply?:string){
    save({...drafts,reply});warn('');tell('');focus()
  }
  const slot=drafts.reply??'new'
  const note=drafts.notes[slot]??blank
  function update(next:Note){
    save({...drafts,notes:{...drafts.notes,[slot]:next}})
    warn('');tell('')
  }
  const reply=thread?.items.find(t=>t.id===drafts.reply)
  const expired=!!drafts.reply&&(!reply||!thread||!canReply(thread,reply))
  const content=!drafts.reply&&note.task?peerText(note.text):note.text.trim()
  const limit=drafts.reply?600:300
  const invalid=expired?'这条来信已无法答复，草稿未发送。':
    containsPrivateGoal(content)?'请移除密钥、会议凭据或受限链接。':
    content.length>limit?'请缩短消息后重试。':''
  const ready=!!thread&&!busy&&!invalid&&!!note.text.trim()&&content!=='【委托】'

  async function request(signal:AbortSignal,cmd?:Command):Promise<Thread>{
    if(owner!==workspaceOwner())throw new Unavailable(changed)
    const res=await workspaceFetch('/v1/chat/peers',{method:cmd?'POST':'GET',cache:'no-store',
      headers:{'x-session-revision':String(sessionRev),...(cmd?{'content-type':'application/json'}:{}),
        ...(binding.current?{'x-peer-binding':binding.current}:{})},
      body:cmd?JSON.stringify(cmd):undefined,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])})
    const data=await res.json()
    signal.throwIfAborted()
    if(owner!==workspaceOwner())throw new Unavailable(changed)
    if(!res.ok){
      if([401,403,409].includes(res.status)||!cmd&&res.status===404)throw new Unavailable(data.message||changed)
      if(cmd&&res.status<500)throw Error(data.message||'发送未完成，请重新核对。')
      throw new Unavailable(cmd?uncertain:offline)
    }
    const box=data as Box
    if(box.revoked)throw new Unavailable('本机的小组身份已失效，请重新加入小组。')
    if(box.offline)throw new Unavailable(cmd?uncertain:offline)
    if(!box.enabled||!box.name)throw new Unavailable('请先在小组管家中加入小组。')
    if(expected&&box.name!==expected||binding.current&&binding.current!==box.peerBinding)throw new Unavailable(changed)
    if(name===box.name||!box.peers.includes(name))throw new Unavailable('当前小组已找不到这位管家。')
    const self=box.name
    const key=JSON.stringify([sessionRev,box.origin,self,name,box.peerBinding])
    if(scope.current&&key!==scope.current)throw new Unavailable(changed)
    if(!scope.current){
      scope.current=key
      binding.current=box.peerBinding
      const saved=draftsFor(owner).get(key)
      if(saved){latest.current=saved.drafts;edit(saved.drafts)}
    }
    const items=box.tickets.filter(t=>t.expires>Date.now()&&
      (t.from===name&&t.to===self||t.from===self&&t.to===name)).sort((a,b)=>a.created-b.created)
    const automatic=new Set(box.work?.filter(w=>w.mode==='receipt'&&['queued','running','confirming','sending'].includes(w.status)).map(w=>w.id))
    return {self,origin:box.origin,items,automatic}
  }

  async function sync(cmd?:Command){
    if(sending.current||active.current&&!cmd)return
    active.current?.abort()
    const ctl=active.current=new AbortController()
    if(cmd){sending.current=true;wait(true);warn('')}
    try{
      // Re-read both members before a confirmed send. No body goes to an
      // unverified address. Lost responses can be reconciled without replay.
      let fresh=await request(ctl.signal)
      reconcileDrafts(fresh)
      if(cmd&&!receipt(fresh,cmd,name)){
        if(cmd.as!==fresh.self||cmd.op==='ask'&&cmd.to!==name)throw new Unavailable(changed)
        if(cmd.op==='reply'&&!fresh.items.some(t=>t.id===cmd.id&&t.question===reply?.question&&canReply(fresh,t))){
          show(fresh);throw Error('来信已变化，请重新核对。')
        }
        fresh=await request(ctl.signal,cmd)
        if(!receipt(fresh,cmd,name))throw new Unavailable(uncertain)
      }
      if(ctl.signal.aborted||workspaceOwner()!==owner)return
      show(fresh);block('')
      const next=fresh.items.map(t=>t.id+'-'+t.status).join('/')
      if(signature.current!==undefined&&signature.current!==next)updating.current()
      signature.current=next
      if(cmd){
        const notes={...latest.current.notes}
        delete notes[slot]
        save({notes})
        warn('');preview(undefined);tell('消息已送达中继。')
        pinned.current=true
        focus()
      }
    }catch(e){
      if(ctl.signal.aborted)return
      if(e instanceof Unavailable||!cmd||e instanceof TypeError||e instanceof DOMException||e instanceof SyntaxError){
        show(undefined);block(e instanceof Unavailable?e.message:cmd?uncertain:offline)
      }else warn(e instanceof Error?e.message:uncertain)
      preview(undefined)
    }finally{
      if(active.current===ctl)active.current=null
      if(cmd){sending.current=false;if(!ctl.signal.aborted)wait(false)}
    }
  }
  useEffect(()=>{
    void sync()
    const refresh=()=>{if(!document.hidden)void sync()}
    const timer=setInterval(refresh,6000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      clearInterval(timer);document.removeEventListener('visibilitychange',refresh)
      active.current?.abort();active.current=null
    }
  },[])
  useLayoutEffect(()=>{
    const el=list.current
    if(el&&pinned.current)el.scrollTop=el.scrollHeight
  },[thread,drafts.reply])
  function check(){
    if(!thread||!ready||review||owner!==workspaceOwner())return
    if(reply)preview({op:'reply',as:thread.self,id:reply.id,answer:content})
    else{
      const id=note.attempt??crypto.randomUUID()
      preview({op:'ask',as:thread.self,to:name,id,question:content})
    }
  }
  function confirm(){
    if(!review||!ready||sending.current)return
    if(review.op==='ask')update({...note,attempt:review.id})
    void sync(review)
  }
  const kind=drafts.reply?'答复':note.task?'委托':'问题'
  const pending=thread?.items.filter(t=>canReply(thread,t))??[]
  if(workspaceOwner()!==owner)return <p className="pc-empty" role="alert">{changed}</p>
  return <section className="pc-thread" aria-label={'和 '+name+' 的对话'}>
    <header className="pc-header">
      <button className="icon" type="button" title={closeLabel} aria-label={closeLabel} onClick={onClose}><ArrowLeft size={19}/></button>
      <PeerAvatar name={name} size={36}/>
      <div className="pc-title"><h1>{name}</h1>
        <span>{thread?'我的管家 · '+thread.self:'小组管家'}</span></div>
      {!!pending.length&&<button type="button" className="pc-pending" onClick={()=>{
        list.current?.querySelector('[data-pending]')?.scrollIntoView({block:'center'})
      }}>{pending.length} 条待答复</button>}
      <button className="icon" aria-label="刷新对话" title="刷新对话" onClick={()=>void sync()} disabled={busy}><RefreshCw size={16}/></button>
    </header>
    <div ref={list} className="pc-log" role="log" aria-label="往来记录" tabIndex={0}
      onScroll={e=>{const el=e.currentTarget;pinned.current=el.scrollHeight-el.clientHeight-el.scrollTop<56}}>
      {!thread?<div className="pc-empty">
        {blocked?<><p role="alert">{blocked}</p><button className="btn" onClick={()=>void sync()}>重新连接</button></>:
          <p role="status">正在核对小组身份…</p>}
      </div>:!thread.items.length?<div className="pc-empty">
        <PeerAvatar name={name} size={58}/>
        <h2>给 {name} 发一条消息</h2><p>可以直接提问，也可以委托对方的管家调查。</p>
      </div>:<div className="pc-flow">
        {thread.items.map((t,i)=>{
          const own=t.from===thread.self
          const incoming=canReply(thread,t)
          const status=t.status==='answered'?'已答复':own?'待对方答复':incoming?'待我答复':'管家正在答复'
          return <article key={t.id} data-pending={incoming||undefined} className="pc-exchange">
            {(!i||stamp(t.created)!==stamp(thread.items[i-1].created))&&<time dateTime={new Date(t.created).toISOString()}>{stamp(t.created)}</time>}
            {t.status==='cancelled'?<small>{own?'我':name}撤回了一条消息</small>:<>
              <div className={own?'pc-mine':'pc-theirs'}>
                <PeerAvatar name={t.from} size={31}/>
                <p dir="auto">{t.question}</p>
                <div className="pc-state">
                  {own&&<Check size={13}/>}{status}
                  {incoming&&<button type="button" disabled={busy} onClick={()=>select(t.id)}><CornerUpLeft size={14}/>答复</button>}
                </div>
              </div>
              {t.status==='answered'&&t.answer&&<div className={own?'pc-theirs':'pc-mine'}>
                <PeerAvatar name={t.to} size={31}/>
                <p dir="auto">{t.answer}</p>
              </div>}
            </>}
          </article>
        })}
      </div>}
    </div>
    {thread&&<div className="pc-footer">
      <form className="pc-compose" onSubmit={e=>{e.preventDefault();check()}}>
        {drafts.reply?<div className="pc-quote"><CornerUpLeft size={15}/><span>{reply?.question||'原消息已失效'}</span>
          <button type="button" className="icon" aria-label="退出答复" disabled={busy} onClick={()=>select()}><X size={15}/></button>
        </div>:<div className="pc-modes" role="group" aria-label="消息类型">
          {[false,true].map(task=><button type="button" key={String(task)} aria-pressed={note.task===task} disabled={busy}
            onClick={()=>{if(task!==note.task)update({text:note.text,task});focus()}}>{task?'委托':'提问'}</button>)}
        </div>}
        <textarea aria-label={'发给 '+name} rows={2} disabled={busy} value={note.text}
          placeholder={(drafts.reply?'答复 ':note.task?'委托 ':'向 ')+name+(drafts.reply||note.task?'…':' 提问…')}
          onChange={e=>update({task:note.task,text:e.target.value})}
          onKeyDown={e=>{
            if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229&&
              (!matchMedia('(pointer:coarse)').matches||e.ctrlKey||e.metaKey)){
              e.preventDefault();if(!e.repeat)check()
            }
          }}/>
        <div className="pc-tools">
          {invalid||error?<span role="alert">{invalid||error}</span>:<small role="status">{notice||'仅发送本条消息'}</small>}
          <small>{content.length} / {limit}</small>
          <button className="btn primary" disabled={!ready} type="submit"><Send size={15}/>预览发送</button>
        </div>
      </form>
      <p className="pc-privacy"><ShieldCheck size={13}/>中继管理员可读，消息最多保留 24 小时。</p>
    </div>}
    {thread&&review&&<Overlay title={'核对发给 '+name+' 的'+kind} sub={review.as+' → '+name} close={()=>{if(!busy)preview(undefined)}}>
      <div className="pc-review">
        {reply&&<blockquote>{reply.question}</blockquote>}
        <p dir="auto">{review.op==='ask'?review.question:review.answer}</p>
        <small>通过 {thread.origin} 发送以上文字，不附带对话历史。中继管理员可读，最多保留 24 小时。对方可能已授权其管家处理来信。</small>
        {(invalid||error)&&<span role="alert">{invalid||error}</span>}
        <div className="actions-row end">
          <button className="btn" type="button" disabled={busy} onClick={()=>preview(undefined)}>返回编辑</button>
          <button className="btn primary" type="button" disabled={!ready} onClick={confirm}>
            {busy?<><LoaderCircle size={15} className="spin"/>正在发送</>:'确认发送'+kind}
          </button>
        </div>
      </div>
    </Overlay>}
  </section>
}
