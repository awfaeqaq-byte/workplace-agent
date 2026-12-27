import {useEffect,useRef,useState} from 'react'
import {ArrowRight,ChevronDown,CornerDownRight,Network,RefreshCw,Send} from 'lucide-react'
import {time} from './HandoffScope.tsx'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import type {Actor} from '../shared/flows.ts'
import {peerToStudio} from './studio-client.ts'
import type {PeerCommand,PeerDelegate,PeerWork} from '../shared/peer-work.ts'
import {Delegate,Investigation,OfflineWork,sources} from './PeerInvestigation.tsx'
import './peers.css'

export type Ticket={id:string;from:string;to:string;question:string;answer?:string
  status:'pending'|'answered'|'cancelled';created:number;expires:number}
type State={enabled:true;origin:string;name?:string;peers:string[];tickets:Ticket[];offline?:boolean;revoked?:boolean
  work?:PeerWork[];delegate?:PeerDelegate;permit?:{from:string;question:string;expires:number}}
type Command=PeerCommand|{op:'join';code:string}|{op:'ask';id:string;to:string;question:string}
  |{op:'reply';id:string;answer:string}|{op:'cancel';id:string}
  |{op:'permit';from:string;question:string;answer:string}|{op:'revoke'|'leave'}
type SendCommand=(cmd:Command)=>Promise<boolean>
export type Actions={send:SendCommand;busy:boolean}

type Transfer={item:Ticket;findings?:string}
type OpenStudio={openStudio:(value:Transfer)=>void}

export function PeerPanel({actor,sessionRev}:{actor:Actor;sessionRev:number}){
  const [owner]=useState(workspaceOwner)
  const [state,setState]=useState<State>()
  const [open,setOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [stale,setStale]=useState(false)
  const panel=useRef<HTMLDetailsElement>(null)
  const problem=useRef<HTMLParagraphElement>(null)
  const pending=useRef<AbortController|undefined>(undefined)
  const sending=useRef(false)
  async function load(cmd?:Command,transfer?:Transfer){
    const interactive=!!cmd||!!transfer
    if(sending.current||(!interactive&&pending.current))return false
    pending.current?.abort()
    const request=new AbortController()
    pending.current=request
    if(interactive){sending.current=true;setBusy(true);setError('')}
    try{
      const res=await workspaceFetch('/v1/chat/peers',{method:cmd?'POST':'GET',cache:'no-store',
        headers:{'x-session-revision':String(sessionRev),...(cmd?{'content-type':'application/json'}:{})},
        body:cmd?JSON.stringify(cmd.op==='join'?cmd:{...cmd,as:state?.name}):undefined,signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)])})
      if(request.signal.aborted)return false
      if([401,403].includes(res.status)||!cmd&&[404,409].includes(res.status)){
        setState(undefined);setOpen(false);setError('')
        return false
      }
      const data=await res.json()
      if(request.signal.aborted)return false
      if(!res.ok){
        if(!cmd)setStale(true)
        if(interactive)setError(data.message||'操作未完成，请刷新后重试。')
        return false
      }
      setStale(false)
      if(!data.enabled){setState(undefined);setOpen(false);setError('');return false}
      setState(data)
      if(transfer){
        // Verify again before copying. A revoked or stale ticket may still be visible
        // for a few seconds until the next poll.
        const {item,findings}=transfer
        const fresh=(data as State).tickets.find(t=>t.id===item.id)
        const result=(data as State).work?.find(w=>w.id===item.id&&['ready','sent'].includes(w.status))
        if(!fresh||data.offline||data.name!==state?.name||data.origin!==state?.origin||fresh.status==='cancelled'||
          fresh.to!==item.to||fresh.from!==item.from||fresh.created!==item.created||fresh.expires<=Date.now()||
          fresh.question!==item.question||fresh.answer!==item.answer||fresh.status!==item.status||
          fresh.to!==data.name&&!result||findings!==undefined&&result?.findings!==findings){
          setError('小组问答或本机分析已变化，未转交。请核对后再试。')
          return false
        }
        if(!peerToStudio(owner,actor,sessionRev,fresh.question,fresh.answer,findings)){
          setError('工作区已变化或执行中心有待打开的草稿。请先核对。')
          return false
        }
      }
      return true
    }catch{
      if(!request.signal.aborted){
        if(!cmd)setStale(true)
        if(transfer)setError('当前无法核验这条问答，未转交。请刷新后重试。')
        else if(cmd)setError('暂时无法确认结果，请刷新核对。重试同一问题会沿用原编号。')
      }
      return false
    }finally{
      if(pending.current===request)pending.current=undefined
      if(interactive){sending.current=false;setBusy(false)}
    }
  }
  useEffect(()=>{
    void load()
    return ()=>{pending.current?.abort();pending.current=undefined}
  },[])
  useEffect(()=>{if(error)problem.current?.focus()},[error])
  useEffect(()=>{
    if(!state?.enabled)return
    const linked=()=>{
      if(new URLSearchParams(location.hash.split('?')[1]).get('peers')!=='1'||!panel.current)return
      panel.current.open=true
      panel.current.scrollIntoView({block:'start'})
    }
    linked()
    window.addEventListener('hashchange',linked)
    return ()=>window.removeEventListener('hashchange',linked)
  },[state?.enabled])
  useEffect(()=>{
    if(!open)return
    const refresh=()=>{if(!document.hidden)void load()}
    refresh()
    document.addEventListener('visibilitychange',refresh)
    const timer=setInterval(refresh,6000)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[open])
  if(!state)return null
  const received=state.tickets.filter(t=>t.to===state.name&&t.status==='pending'&&t.expires>Date.now()).length
  const status=stale?'等待重新连接':state.revoked?'身份已失效':state.offline?'中继离线':!state.name?'使用邀请码加入':
    received?received+' 条待答复':'已加入 · '+state.name
  return <details ref={panel} className="panel peer-panel" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><Network size={18}/><b>小组管家 · 跨电脑</b><small>{status}</small><ChevronDown size={16}/></summary>
    <div className="peer-body">
      <div className="ho-line">
        <small>{state.name&&!stale?'本机管家 '+state.name+' · ':''}中继 {state.origin}</small>
        <button className="text-button" disabled={busy} onClick={()=>{setError('');void load()}}>
          <RefreshCw size={14}/>刷新小组</button>
      </div>
      {stale?<p role="alert" className="ho-error">暂时无法核验本机身份，已隐藏小组内容。请重新连接。</p>:
        state.revoked?<p role="status" className="ho-hint">身份已失效，请解绑本机管家后向管理员申请新的邀请码。</p>:
        state.offline&&<p role="status" className="ho-hint">暂时无法连接中继。请检查网络，恢复连接后再收发。</p>}
      {error&&<p ref={problem} tabIndex={-1} role="alert" className="ho-error">{error}</p>}
      <div hidden={stale}>
        <p className="live-fine">中继管理员可读取问答，消息最多保留 24 小时。只发送可共享的文字。</p>
        {state.name?<Members key={state.origin+' '+state.name} state={state} busy={busy} send={load}
          openStudio={value=>void load(undefined,value)}/>:
          <Join key={state.origin} busy={busy} send={load}/>}
      </div>
    </div>
  </details>
}

function Join({send,busy}:Actions){
  const [code,setCode]=useState('')
  return <fieldset disabled={busy} className="peer-join">
    <label className="live-field">一次性邀请码
      <input type="password" autoComplete="off" value={code} spellCheck={false} maxLength={32}
        placeholder="向小组管理员获取 32 位邀请码" onChange={e=>setCode(e.target.value.trim())}/>
    </label>
    <button className="btn primary" disabled={!/^[A-Za-z0-9_-]{32}$/.test(code)}
      onClick={()=>void send({op:'join',code})}>加入小组</button>
  </fieldset>
}

function Members({state,send,busy,openStudio}:Actions&OpenStudio&{state:State}){
  const [leaving,setLeaving]=useState(false)
  const [tab,setTab]=useState<'ask'|'task'|'auto'>('ask')
  const [fixed,setFixed]=useState(false)
  const waiting=busy||!!state.offline
  const current=Date.now()
  const permit=state.permit&&state.permit.expires>current?state.permit:undefined
  const delegate=state.delegate&&state.delegate.expires>current?state.delegate:undefined
  const messages=state.tickets.filter(t=>t.expires>current).sort((a,b)=>b.created-a.created)
  const work=new Map(state.work?.map(w=>[w.id,w]))
  return <div className="peer-members">
    <div className="ho-tools ho-tabs" role="group" aria-label="小组互通方式">
      <button aria-pressed={tab==='ask'} onClick={()=>setTab('ask')}>向队友提问</button>
      <button aria-pressed={tab==='task'} onClick={()=>setTab('task')}>发起委托</button>
      <button aria-pressed={tab==='auto'} onClick={()=>setTab('auto')}>自动答复</button>
    </div>
    {permit&&<div className="ho-preview">
      <div className="ho-line"><b>已授权自动答复 {permit.from} 一次</b>
        <button className="text-button ho-danger" disabled={busy} onClick={()=>void send({op:'revoke'})}>撤销自动答复</button>
      </div><p>{permit.question}</p><small>{time(permit.expires)} 到期，撤销无法收回已发出的答复。</small>
    </div>}
    {delegate&&<div className="ho-preview">
      <div className="ho-line"><b>已授权调查 {delegate.from} 的下一条问题</b>
        <button className="text-button ho-danger" disabled={busy} onClick={()=>void send({op:'undelegate',id:delegate.id})}>撤销后台调查</button>
      </div><p>{sources[delegate.source]} · {delegate.mode==='receipt'?'自动回传统计':'仅留草稿'}</p>
      <small>{time(delegate.expires)} 到期。已开始的调查请在对应问题下取消。</small>
    </div>}
    {state.offline&&state.work&&<OfflineWork work={state.work} busy={busy} send={send}/>}
    {!state.offline&&!state.peers.length&&<p className="ho-hint">暂时没有其他成员。请队友在自己的电脑上使用独立邀请码加入同一小组。</p>}
    {tab==='auto'&&!permit&&!delegate&&!!state.peers.length&&<div className="peer-auto">
      <div className="ho-tools" role="group" aria-label="自动答复方式">
        <button className="btn" aria-pressed={!fixed} onClick={()=>setFixed(false)}>后台调查</button>
        <button className="btn" aria-pressed={fixed} onClick={()=>setFixed(true)}>固定答复</button>
      </div>
      {fixed?<Compose peers={state.peers} kind="auto" send={send} busy={waiting}/>:
        <Delegate peers={state.peers} send={send} busy={waiting}/>}
    </div>}
    <div hidden={tab!=='ask'}><Compose peers={state.peers} kind="ask" send={send} busy={waiting}/></div>
    <div hidden={tab!=='task'}><Compose peers={state.peers} kind="task" send={send} busy={waiting}/></div>
    <div className="peer-mail">
      <strong>小组问答</strong>
      {!messages.length&&<p className="live-fine">暂无有效消息。队友上线后可接收尚未到期的提问。</p>}
      {messages.map(t=><Message key={t.id} item={t} work={work.get(t.id)} own={t.from===state.name}
        openStudio={openStudio} busy={waiting} send={send}/>)}
    </div>
    <div className="ho-tools peer-leave">{leaving?<><small>本机解绑后将停止收发，不能删除对方已收到的内容。重新加入需向管理员申请新代号。</small>
      <button className="btn" disabled={busy} onClick={()=>setLeaving(false)}>保留连接</button>
      <button className="btn ho-danger" disabled={busy} onClick={()=>void send({op:'leave'})}>确认解绑</button>
    </>:<button className="text-button" disabled={busy} onClick={()=>setLeaving(true)}>解绑本机管家</button>}</div>
  </div>
}

// Keep the original ID across a network retry, including follow-up questions.
function useAsk(send:SendCommand){
  const attempt=useRef<Extract<Command,{op:'ask'}>|undefined>(undefined)
  return async(to:string,question:string)=>{
    if(attempt.current?.to!==to||attempt.current.question!==question)
      attempt.current={op:'ask',id:crypto.randomUUID(),to,question}
    if(!await send(attempt.current))return false
    attempt.current=undefined
    return true
  }
}

function Compose({peers,kind,send,busy}:Actions&{peers:string[];kind:'auto'|'task'|'ask'}){
  const [peer,setPeer]=useState('')
  const [question,setQuestion]=useState('')
  const [answer,setAnswer]=useState('')
  const ask=useAsk(send)
  const auto=kind==='auto',task=kind==='task'
  const prefix=task?'【委托】':''
  const selected=peers.includes(peer)?peer:''
  async function submit(){
    if(!selected)return
    const text=question.trim()
    const ok=auto?await send({op:'permit',from:selected,question:text,answer:answer.trim()}):await ask(selected,prefix+text)
    if(ok){setQuestion('');setAnswer('')}
  }
  if(!peers.length)return null
  return <fieldset disabled={busy}>
    <label className="live-field">{auto?'允许谁提问':task?'委托给':'收件管家'}
      <select value={selected} onChange={e=>{setPeer(e.target.value);setQuestion('');setAnswer('')}}>
        <option value="">选择队友的管家</option>
        {peers.map(p=><option key={p} value={p}>{p}</option>)}
      </select>
    </label>
    {auto&&<p className="live-fine">接下来 8 小时内，仅对指定队友新发来的完全相同的问题答复一次。其他问题留给你。关闭网页后，本机 Nexus 仍需运行。</p>}
    {task&&<p className="live-fine">发给对方一条标有「委托」的问题。对方决定是否调用管家、核查哪些资料和如何答复。</p>}
    {selected&&<>
      <label className="live-field">{auto?'指定问题原文':task?'委托内容':'要发给 '+selected+' 的问题'}
        <textarea rows={task?3:2} maxLength={300-prefix.length} value={question} onChange={e=>setQuestion(e.target.value)}
          placeholder={auto?'请与队友约定好问题原文':task?'请核对接口联调进度，列出还有哪些阻塞项。':'问题将发往中继，只填写可共享的文字'}/>
      </label>
      {auto&&<label className="live-field">允许管家原样发送的答复
        <textarea rows={2} maxLength={600} value={answer} placeholder="仅保存在本机，匹配后经中继发送"
          onChange={e=>setAnswer(e.target.value)}/>
      </label>}
      <button className="btn primary" disabled={!question.trim()||auto&&!answer.trim()} onClick={()=>void submit()}>
        {!auto&&<Send size={15}/>}{auto?'授权自动答复一次':task?'发送委托':'发送问题'}</button>
    </>}
  </fieldset>
}

function Message({item,work,own,busy,send,openStudio}:Actions&OpenStudio&{item:Ticket;work?:PeerWork;own:boolean}){
  const pending=item.status==='pending'
  const complete=work?.status==='ready'||work?.status==='sent'
  const automatic=work?.mode==='receipt'&&['queued','running','sending'].includes(work.status)
  return <article className="ho-item">
    <div className="ho-line">
      <div className="ho-tools"><b>{own?'我':item.from}</b><ArrowRight size={14} aria-label="发送给"/>
        <b>{own?item.to:'我'}</b>
        <span className={'ho-tag '+item.status}>{pending?(own?'等待对方答复':'待我答复'):item.status==='answered'?'已答复':'已撤回'}</span>
      </div><small>{time(item.created)} · {time(item.expires)} 到期</small>
    </div>
    {item.status!=='cancelled'&&<>
      <p className="ho-question">{item.question}</p>
      {item.status==='answered'&&<div className="ho-answer"><b>{own?item.to:'我'} 的答复</b><p>{item.answer}</p></div>}
      <Investigation item={item} work={work} own={own} busy={busy} send={send}/>
      {pending&&own&&<button className="text-button ho-danger" disabled={busy}
        onClick={()=>void send({op:'cancel',id:item.id})}>撤回问题</button>}
      {pending&&!own&&!automatic&&<Reply item={item} work={work} busy={busy} send={send}/>}
      {own&&!pending&&<Follow item={item} work={work} busy={busy} send={send}/>}
      {(!own||complete)&&<ToStudio key={item.status+'-'+work?.updated} item={item} findings={complete?work.findings:undefined}
        openStudio={openStudio} busy={busy}/>}
    </>}
  </article>
}

function ToStudio({item,findings,openStudio,busy}:Transfer&OpenStudio&{busy:boolean}){
  const [include,setInclude]=useState(false)
  return <div className="peer-studio">
    <div className="ho-tools">
      <button className="text-button" disabled={busy}
        onClick={()=>openStudio({item,findings:include?findings:undefined})}>转到执行中心 <ArrowRight size={15}/></button>
      {findings&&<label><input type="checkbox" disabled={busy} checked={include}
        onChange={e=>setInclude(e.target.checked)}/>附上本机分析</label>}
    </div>
    <small>将{item.answer?'这条问答':'这条来信'}带入对接清单草稿，核对后再执行。</small>
  </div>
}

function Reply({item,work,busy,send}:Actions&{item:Ticket;work?:PeerWork}){
  const [edited,setEdited]=useState<string>()
  const [preview,setPreview]=useState<{text:string;updated:number}>()
  const draft=work?.status==='ready'?work.draft:undefined
  // Background completion must never replace a human reply already in progress.
  const text=edited??draft??''
  if(preview&&preview.updated===work?.updated&&draft)return <div className="ho-preview">
    <b>即将答复 {item.from}</b>
    <p>{preview.text}</p>
    <div className="ho-tools">
      <button className="btn" disabled={busy} onClick={()=>{setEdited(preview.text);setPreview(undefined)}}>返回编辑</button>
      <button className="btn primary" disabled={busy} onClick={()=>void send({op:'reply',id:item.id,answer:preview.text})}>确认发送答复</button>
    </div>
  </div>
  return <fieldset disabled={busy}>
    <label className="live-field">答复给 {item.from}
      <textarea rows={draft?4:2} maxLength={600} value={text} placeholder="可直接答复，也可先请管家调查"
        onChange={e=>setEdited(e.target.value)}/>
    </label>
    <div className="ho-line">
      <button className="btn" disabled={!text.trim()} onClick={()=>draft&&work?setPreview({text:text.trim(),updated:work.updated}):
        void send({op:'reply',id:item.id,answer:text.trim()})}>{draft?'预览答复':'发送答复'}</button>
      {draft&&edited!==undefined&&edited!==draft&&<button className="text-button" onClick={()=>setEdited(undefined)}>恢复管家草稿</button>}
    </div>
  </fieldset>
}

function Follow({item,work,busy,send}:Actions&{item:Ticket;work?:PeerWork}){
  const [text,setText]=useState<string>()
  const ask=useAsk(send)
  if(text===undefined)return <button className="text-button" disabled={busy} onClick={()=>{
    const title=item.question.replace(/^【(委托|追问)】/,'').split('\n')[0]
    const topic=Array.from(title).slice(0,24).join('')
    setText('【追问】'+topic+(topic===title?'':'…')+'\n'+(work?.followup??''))
  }}><CornerDownRight size={15}/>{work?.followup?'查看建议追问':'继续追问'}</button>
  return <fieldset disabled={busy} className="peer-follow">
    <label className="live-field">追问 {item.to} · 仅发送下方文字
      <textarea rows={3} maxLength={300} value={text} onChange={e=>setText(e.target.value)}/>
    </label>
    <div className="ho-tools"><button className="btn primary" disabled={!text.trim()||text.length>300}
      onClick={async()=>{if(await ask(item.to,text.trim()))setText(undefined)}}>发送追问</button>
      <button className="text-button" onClick={()=>setText(undefined)}>取消追问</button></div>
  </fieldset>
}
