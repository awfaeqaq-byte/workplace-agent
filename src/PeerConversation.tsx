import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowLeft,Bot,Check,CornerUpLeft,LoaderCircle,RefreshCw,Send,ShieldCheck,X} from 'lucide-react'
import type {PeerAutonomyCommand,PeerFollowUp} from '../shared/peer-autonomy.ts'
import type {PeerWork} from '../shared/peer-work.ts'
import {FollowChoice,FollowPreview,PeerAutonomyDialog,PeerProgress,peerAccess,peerReplyLabel,peerReplyState,type AccessBox,type WorkState} from './PeerAutonomy.tsx'
import {PeerAvatar} from './PeerAvatar.tsx'
import type {Ticket} from './PeerPanel.tsx'
import {peerKind,peerText} from './peer-intent.ts'
import {Overlay} from './ui.tsx'
import {containsPrivateGoal} from './workbench-intent.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import './peer-conversation.css'

type Props={name:string;self?:string;peerBinding?:string;closeLabel?:string;sessionRev:number;onClose:()=>void;onUpdate:()=>void}
type Command={op:'ask';as:string;to:string;id:string;question:string;followUp?:PeerFollowUp}|{op:'reply';as:string;id:string;answer:string}
type Box=AccessBox&{enabled:boolean;origin:string;name?:string;peerBinding?:string;offline?:boolean;revoked?:boolean;peers:string[];tickets:Ticket[];work?:PeerWork[]}
type Thread={self:string;origin:string;items:Ticket[];work:Map<string,WorkState>;access:ReturnType<typeof peerAccess>}
type Note={text:string;task:boolean;attempt?:string;followUp?:PeerFollowUp}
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
  return t.to===thread.self&&t.expires>Date.now()&&peerReplyState(t,false,thread.work.get(t.id),thread.access.tasks.get(t.id))==='manual'
}

function stillApplies(thread:Thread,cmd:PeerAutonomyCommand,name:string,target?:Ticket){
  const {grant,once,tasks}=thread.access
  if(cmd.op==='stopAutonomy')return grant?.id===cmd.id||[...tasks.values()].some(t=>t.stopId===cmd.id)
  if(cmd.op==='stopFollowUp'){
    const task=tasks.get(cmd.id)
    return task?.state==='waiting'&&!task.nextId
  }
  if(cmd.from!==name||grant||once)return false
  if(!cmd.id)return true
  return target?.id===cmd.id&&!thread.work.has(cmd.id)&&thread.items.some(t=>t.id===target.id&&
    t.created===target.created&&t.question===target.question&&canReply(thread,t))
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
  const [settings,configure]=useState<{target?:Ticket}>()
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
    const notes=Object.fromEntries(Object.entries(next.notes).filter(([,n])=>n.text.trim()&&!containsPrivateGoal(n.text))
      .map(([id,n])=>[id,n.followUp&&!n.attempt?{text:n.text,task:n.task}:n]))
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
  function viewNext(item:Ticket){
    if(item.expires<=Date.now())return
    const el=list.current?.querySelector<HTMLElement>('[data-ticket="'+CSS.escape(item.id)+'"]')
    el?.focus({preventScroll:true})
    el?.scrollIntoView({block:'center'})
  }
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
  const content=peerText(note.text,!drafts.reply&&note.task?'task':'ask')
  const limit=drafts.reply?600:300
  const invalid=expired?'这条来信已无法答复，草稿未发送。':
    containsPrivateGoal(content)?'请移除密钥、会议凭据或受限链接。':
    content.length>limit?'请缩短消息后重试。':''
  const ready=!!thread&&!busy&&!invalid&&!!note.text.trim()&&content!=='【委托】'

  async function request(signal:AbortSignal,cmd?:Command|(PeerAutonomyCommand&{as:string})):Promise<Thread>{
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
    const work=new Map(box.work?.map(({id,status,mode})=>[id,{status,mode}]))
    return {self,origin:box.origin,items,work,access:peerAccess(box,name)}
  }

  async function sync(cmd?:Command|PeerAutonomyCommand){
    if(sending.current||active.current&&!cmd)return false
    active.current?.abort()
    const ctl=active.current=new AbortController()
    if(cmd){sending.current=true;wait(true);warn('')}
    try{
      // Re-read both members before a confirmed send. No body goes to an
      // unverified address. Lost responses can be reconciled without replay.
      let fresh=await request(ctl.signal)
      reconcileDrafts(fresh)
      if(cmd&&cmd.op!=='reply'&&cmd.op!=='ask'){
        if(!stillApplies(fresh,cmd,name,settings?.target)){
          show(fresh);throw Error('授权或协作进度已变化，请重新核对。')
        }
        fresh=await request(ctl.signal,{...cmd,as:fresh.self})
      }else if(cmd&&!receipt(fresh,cmd,name)){
        if(cmd.as!==fresh.self||cmd.op==='ask'&&cmd.to!==name)throw new Unavailable(changed)
        if(cmd.op==='reply'&&!fresh.items.some(t=>t.id===cmd.id&&t.question===reply?.question&&canReply(fresh,t))){
          show(fresh);throw Error('来信已变化，请重新核对。')
        }
        fresh=await request(ctl.signal,cmd)
        if(!receipt(fresh,cmd,name))throw new Unavailable(uncertain)
      }
      if(ctl.signal.aborted||workspaceOwner()!==owner)return false
      show(fresh);block('')
      const next=fresh.items.map(t=>t.id+'-'+peerReplyState(t,t.from===fresh.self,
        fresh.work.get(t.id),fresh.access.tasks.get(t.id))).join('/')
      if(signature.current!==undefined&&signature.current!==next)updating.current()
      signature.current=next
      if(cmd?.op==='ask'||cmd?.op==='reply'){
        const notes={...latest.current.notes}
        delete notes[slot]
        save({notes})
        warn('');preview(undefined);tell(cmd.op==='reply'?'答复已送达中继。':'消息已送达中继。')
        pinned.current=true
        focus()
      }
      return true
    }catch(e){
      if(ctl.signal.aborted)return false
      if(e instanceof Unavailable||!cmd||e instanceof TypeError||e instanceof DOMException||e instanceof SyntaxError){
        configure(undefined);show(undefined);block(e instanceof Unavailable?e.message:cmd?uncertain:offline)
      }else warn(e instanceof Error?e.message:uncertain)
      preview(undefined)
      return false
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
  const taskMessage=peerKind(content)==='task'
  const direct=!note.task&&!note.followUp&&!taskMessage
  function check(send=false){
    if(!thread||!ready||review||owner!==workspaceOwner())return
    const cmd:Command=reply?{op:'reply',as:thread.self,id:reply.id,answer:content}:
      {op:'ask',as:thread.self,to:name,id:note.attempt??crypto.randomUUID(),question:content,followUp:note.followUp}
    if(send&&direct)confirm(cmd)
    else preview(cmd)
  }
  function confirm(cmd:Command){
    if(!ready||sending.current)return
    if(cmd.op==='ask')update({...note,attempt:cmd.id})
    void sync(cmd)
  }
  const kind=drafts.reply?'答复':taskMessage?'委托':'问题'
  const pending=thread?.items.filter(t=>canReply(thread,t))??[]
  const grant=thread?.access.grant
  const handling=grant?.remaining?'自动答复授权剩余 '+grant.remaining+' 条':grant?.refillAt?'额度恢复后自动补处理未过期来信':thread?.access.once?.label??'新来信由我答复'
  if(workspaceOwner()!==owner)return <p className="pc-empty" role="alert">{changed}</p>
  return <section className="pc-thread" aria-label={'和 '+name+' 的对话'}>
    <header className="pc-header">
      <button className="icon" type="button" title={closeLabel} aria-label={closeLabel} onClick={onClose}><ArrowLeft size={19}/></button>
      <PeerAvatar name={name} size={36}/>
      <div className="pc-title"><h1>{name}</h1>
        <span title={thread&&thread.self+' · '+handling}>{thread?<>我 · {thread.self}<em> · {handling}</em></>:'小组管家'}</span></div>
      {!!pending.length&&<button type="button" className="pc-pending" onClick={()=>viewNext(pending[0])}>{pending.length} 条待我答复</button>}
      {thread&&<button type="button" className="pa-open" aria-haspopup="dialog" aria-description={handling} disabled={busy}
        data-enabled={!!thread.access.grant?.remaining||undefined} onClick={()=>configure({})}><Bot size={17}/>自主协作</button>}
      <button className="icon" aria-label="刷新对话" title="刷新对话" onClick={()=>void sync()} disabled={busy}><RefreshCw size={16}/></button>
    </header>
    <div ref={list} className="pc-log" role="log" aria-label="往来记录" tabIndex={0}
      onScroll={e=>{const el=e.currentTarget;pinned.current=el.scrollHeight-el.clientHeight-el.scrollTop<56}}>
      {!thread?<div className="pc-empty">
        {blocked?<><p role="alert">{blocked}</p><button className="btn" onClick={()=>void sync()}>重新连接</button>
          {blocked===offline&&<a className="text-button" href="#/handoff?peers=1" onClick={onClose}>到小组管家撤销授权或停止追问</a>}</>:
          <p role="status">正在核对小组身份…</p>}
      </div>:!thread.items.length?<div className="pc-empty">
        <PeerAvatar name={name} size={58}/>
        <h2>给 {name} 发一条消息</h2><p>对方可亲自回复，也可以授权管家自动答复。</p>
      </div>:<div className="pc-flow">
        {thread.items.map((t,i)=>{
          const own=t.from===thread.self
          const incoming=canReply(thread,t)
          const task=thread.access.tasks.get(t.id)
          const next=own&&task?.nextId&&thread.items.find(n=>n.id===task.nextId&&n.from===thread.self&&n.to===name&&
            n.status!=='cancelled'&&n.expires>Date.now())
          const work=thread.work.get(t.id)
          const status=peerReplyLabel(t,own,work,task)
          const details=work?.status==='ready'&&!own&&incoming?'核对草稿':work?'查看本机调查':
            own&&t.status==='pending'?'复核或撤回':incoming&&t.question.startsWith('【委托】')?'查看委托':''
          return <article key={t.id} data-pending={incoming||undefined} className="pc-exchange" tabIndex={-1} data-ticket={t.id}>
            {(!i||stamp(t.created)!==stamp(thread.items[i-1].created))&&<time dateTime={new Date(t.created).toISOString()}>{stamp(t.created)}</time>}
            {t.status==='cancelled'?<small>{own?'我':name}撤回了一条消息</small>:<>
              <div className={own?'pc-mine':'pc-theirs'}>
                <PeerAvatar name={t.from} size={31}/>
                <p dir="auto">{t.question}</p>
                <div className="pc-state">
                  {own&&<Check size={13}/>}{own&&t.status==='pending'&&'已送达中继 · '}{status}
                  {incoming&&<button type="button" disabled={busy} onClick={()=>select(t.id)}><CornerUpLeft size={14}/>答复</button>}
                  {incoming&&!t.question.startsWith('【委托】')&&!thread.work.has(t.id)&&!thread.access.grant&&!thread.access.once&&
                    <button type="button" disabled={busy} onClick={()=>configure({target:t})}><Bot size={14}/>交给管家</button>}
                  {details&&!busy&&<a href={'#/handoff?peers=1&ticket='+encodeURIComponent(t.id)} onClick={onClose}>{details}</a>}
                </div>
              </div>
              {t.status==='answered'&&t.answer&&<div className={own?'pc-theirs':'pc-mine'}>
                <PeerAvatar name={t.to} size={31}/>
                <p dir="auto">{t.answer}</p>
              </div>}
              {task&&<PeerProgress task={task} busy={busy} run={sync} viewNext={next?()=>viewNext(next):undefined}/>}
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
          {!note.task&&<FollowChoice value={note.followUp} change={followUp=>update({...note,followUp,attempt:undefined})} disabled={busy}/>}
        </div>}
        <textarea aria-label={'发给 '+name} rows={2} disabled={busy} value={note.text}
          placeholder={(drafts.reply?'答复 ':note.task?'委托 ':'向 ')+name+(drafts.reply||note.task?'…':' 提问…')}
          onChange={e=>update({task:note.task,text:e.target.value,followUp:note.followUp})}
          onKeyDown={e=>{
            if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229&&
              (!matchMedia('(pointer:coarse)').matches||e.ctrlKey||e.metaKey)){
              e.preventDefault();if(!e.repeat)check(e.metaKey||e.ctrlKey)
            }
          }}/>
        <div className="pc-tools">
          {invalid||error?<span role="alert">{invalid||error}</span>:<small role="status">{notice||(note.followUp?'发送前核对追问内容':note.task?'由对方安排处理':'仅发送本条消息')}</small>}
          <small>{content.length} / {limit}</small>
          {direct?<><button className="text-button" disabled={!ready} type="submit" aria-label="预览发送">预览</button>
            <button className="btn primary" disabled={!ready} type="button" title={'发送给 '+name+'（⌘ / Ctrl + Enter）'}
              onClick={()=>check(true)}><Send size={15}/>发送</button></>:
            <button className="btn primary" disabled={!ready} type="submit"><Send size={15}/>预览发送</button>}
        </div>
      </form>
      <p className="pc-privacy"><ShieldCheck size={13}/>中继管理员可读，消息最多保留 24 小时。</p>
    </div>}
    {thread&&settings&&<PeerAutonomyDialog self={thread.self} name={name} access={thread.access} target={settings.target}
      tickets={thread.items} busy={busy} run={sync} close={()=>configure(undefined)}/>}
    {thread&&review&&<Overlay title={'核对发给 '+name+' 的'+kind} sub={review.as+' → '+name} close={()=>{if(!busy)preview(undefined)}}>
      <div className="pc-review">
        {reply&&<blockquote>{reply.question}</blockquote>}
        <p dir="auto">{review.op==='ask'?review.question:review.answer}</p>
        {review.op==='ask'&&review.followUp&&<FollowPreview topic={review.followUp}/>}
        <small>通过 {thread.origin} 发送以上文字，不附带对话历史。中继管理员可读，最多保留 24 小时。
          {review.op==='ask'&&(taskMessage?'对方决定是否让管家协助调查。':'由对方本人或其授权管家答复。中继回执不代表已读。')}</small>
        {(invalid||error)&&<span role="alert">{invalid||error}</span>}
        <div className="actions-row end">
          <button className="btn" type="button" disabled={busy} onClick={()=>preview(undefined)}>返回编辑</button>
          <button className="btn primary" type="button" disabled={!ready} onClick={()=>confirm(review)}>
            {busy?<><LoaderCircle size={15} className="spin"/>正在发送</>:'确认发送'+kind}
          </button>
        </div>
      </div>
    </Overlay>}
  </section>
}
