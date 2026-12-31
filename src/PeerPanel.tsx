import {useEffect,useRef,useState} from 'react'
import {ArrowRight,Bot,ChevronDown,CornerDownRight,Network,RefreshCw,Send} from 'lucide-react'
import {time} from './HandoffScope.tsx'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import type {Actor} from '../shared/flows.ts'
import {peerToStudio} from './studio-client.ts'
import type {PeerAttempt,PeerCommand,PeerDelegate,PeerWork} from '../shared/peer-work.ts'
import type {PeerAutonomy,PeerAutonomyItem,PeerFollowUp} from '../shared/peer-autonomy.ts'
import {FollowChoice,FollowPreview,OfflineAutonomy,PeerAutonomyDialog,PeerProgress,peerAccess,peerReplyLabel,peerReplyState} from './PeerAutonomy.tsx'
import {Delegate,Investigation,OfflineWork,sources,usePeerSubmission} from './PeerInvestigation.tsx'
import {Invite,Join,RequestInvite} from './PeerEnrollment.tsx'
import {PairLocal} from './PairLocal.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './peers.css'

export type Ticket={id:string;from:string;to:string;question:string;answer?:string
  status:'pending'|'answered'|'cancelled';created:number;expires:number}
type State={enabled:true;origin:string;name?:string;peerBinding?:string;peers:string[];tickets:Ticket[];offline?:boolean;revoked?:boolean;canInvite?:boolean;pending?:boolean
  replayed?:boolean;work?:PeerWork[];delegate?:PeerDelegate;permit?:{from:string;question:string;expires:number};autonomy?:PeerAutonomy}
type Command=PeerCommand|{op:'join';code:string;origin?:string}|{op:'ask';id:string;to:string;question:string;followUp?:PeerFollowUp}
  |{op:'reply';id:string;answer:string}|{op:'cancel';id:string}
  |{op:'permit';from:string;question:string;answer:string;attempt?:PeerAttempt}|{op:'revoke'|'leave'}
type SendCommand=(cmd:Command)=>Promise<boolean>
export type Actions={send:SendCommand;busy:boolean}

type Transfer={item:Ticket;findings?:string}
type OpenStudio={openStudio:(value:Transfer)=>void}

export function PeerPanel({actor,sessionRev,dedicated=false,ticket}:{actor:Actor;sessionRev:number;dedicated?:boolean;ticket?:string}){
  const [owner]=useState(workspaceOwner)
  const [linked,setLinked]=useState('')
  useEffect(()=>{
    if(ticket||!dedicated)return
    const update=()=>{
      const [path,query]=location.hash.split('?')
      const params=new URLSearchParams(query)
      setLinked(path==='#/handoff'&&params.get('peers')==='1'?params.get('ticket')||'':'')
    }
    update()
    window.addEventListener('hashchange',update)
    return ()=>window.removeEventListener('hashchange',update)
  },[ticket,dedicated])
  const [state,setState]=useState<State>()
  const [open,setOpen]=useState(dedicated)
  const [blocked,setBlocked]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [stale,setStale]=useState(false)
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
        headers:{'x-session-revision':String(sessionRev),...(cmd?{'content-type':'application/json'}:{}),
          ...(interactive&&state?.peerBinding?{'x-peer-binding':state.peerBinding}:{})},
        body:cmd?JSON.stringify(cmd.op==='join'?cmd:{...cmd,as:state?.name}):undefined,signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)])})
      if(request.signal.aborted)return false
      const data=await res.json()
      if(request.signal.aborted)return false
      if([401,403].includes(res.status)||!cmd&&[404,409].includes(res.status)){
        setState(undefined);setOpen(dedicated);setError('')
        setBlocked(data.message||'请回到已配对的原个人工作区。')
        return false
      }
      if(!res.ok){
        if(res.status===409)setStale(true)
        if(!cmd){setStale(true);setBlocked('暂时无法读取小组，请稍后重试。')}
        if(interactive)setError(data.message||'操作未完成，请刷新后重试。')
        return false
      }
      setStale(false)
      if(!data.enabled){
        setBlocked('请在本机的 Codex 个人工作区打开「小组管家」。')
        setState(undefined);setOpen(dedicated);setError('');return false
      }
      setBlocked('')
      setState(data)
      if(cmd)window.dispatchEvent(new Event('nexus-peers-changed'))
      if(transfer){
        // Verify again before copying. A revoked or stale ticket may still be visible
        // for a few seconds until the next poll.
        const {item,findings}=transfer
        const fresh=(data as State).tickets.find(t=>t.id===item.id)
        const result=(data as State).work?.find(w=>w.id===item.id&&['ready','sent'].includes(w.status))
        if(!fresh||data.offline||data.name!==state?.name||data.origin!==state?.origin||data.peerBinding!==state?.peerBinding||fresh.status==='cancelled'||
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
        if(!cmd){setStale(true);setBlocked('暂时无法读取小组，请稍后重试。')}
        if(transfer)setError('当前无法核验这条问答，未转交。请刷新后重试。')
        else if(cmd?.op==='join')setError('暂时无法确认加入结果，请刷新后用原邀请码重试。')
        else if(cmd)setError(['ask','investigate','delegate','permit'].includes(cmd.op)?
          '暂时无法确认结果。留在当前表单，用相同内容重试会沿用原编号。':'暂时无法确认结果，请刷新核对。')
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
    if(!open)return
    const refresh=()=>{if(!document.hidden)void load()}
    if(!dedicated)refresh()
    document.addEventListener('visibilitychange',refresh)
    const timer=setInterval(refresh,6000)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[open])
  if(!state)return dedicated?<section className="panel peer-blocked">
    <div><h2>{blocked?'小组暂不可用':'正在核对小组连接'}</h2><p role="status">{blocked||'正在核对本机小组身份…'}</p></div>
    <div className="peer-blocked-actions">
      {blocked==='请使用本机已配对的浏览器。'&&<PairLocal peers/>}
      {blocked&&<button className="btn" onClick={()=>{setBlocked('');void load()}}><RefreshCw size={15}/>重新检查</button>}
      {blocked&&<a className="btn ghost" href="#/team">查看工作区设置</a>}
    </div>
  </section>:null
  const received=state.tickets.filter(t=>t.to===state.name&&t.status==='pending'&&t.expires>Date.now()).length
  const binding=state.peerBinding??state.origin+' '+state.name
  const status=stale?'等待重新连接':state.revoked?'身份已失效':state.offline?'中继离线':state.pending?'加入待确认':!state.name?'使用邀请码加入':
    '已加入 · '+state.name+(received?' · '+received+' 条来信待答复':'')
  return <details open={open} className="panel peer-panel" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><Network size={18}/><b>{dedicated?state.name&&!stale?'我的小组':'连接小组':'小组管家 · 跨电脑'}</b><small>{status}</small><ChevronDown size={16}/></summary>
    <div className="peer-body">
      <div className="ho-line">
        <small>{state.origin&&!stale?'中继 '+state.origin:'与小组成员互发问题、委托和答复。'}</small>
        <div className="ho-tools">
          <button className="text-button" disabled={busy} onClick={()=>{setError('');void load()}}>
            <RefreshCw size={14}/>刷新小组</button>
          {open&&state.name&&state.canInvite&&!state.offline&&!state.revoked&&!stale&&
            <Invite key={binding} peerBinding={state.peerBinding} origin={state.origin} as={state.name} peers={state.peers} sessionRev={sessionRev} busy={busy}/>}
        </div>
      </div>
      {stale?<p role="alert" className="ho-error">暂时无法核验本机身份，已隐藏小组内容。请重新连接。</p>:
        state.revoked?<p role="status" className="ho-hint">身份已失效，请解绑本机管家后向管理员申请新的邀请码。</p>:
        state.offline&&<p role="status" className="ho-hint">暂时无法连接中继。请检查网络，恢复连接后再收发。</p>}
      {error&&<p ref={problem} tabIndex={-1} role="alert" className="ho-error">{error}</p>}
      {!busy&&!stale&&state.replayed&&<p role="status" className="ho-hint">本机已受理过这次操作，未重复调查或授权。</p>}
      <div hidden={stale}>
        <p className="live-fine">中继管理员可读取问答，消息最多保留 24 小时。只发送可共享的文字。</p>
        {state.name?<Members ticket={ticket||linked} key={binding} state={state} busy={busy} send={load} visible={!stale&&open}
          openStudio={value=>void load(undefined,value)}/>:
          open&&!stale&&<Join key={binding} origin={state.origin} pending={state.pending} busy={busy} send={load}/>}
      </div>
    </div>
  </details>
}

const filters=['all','manual','automatic','outgoing'] as const
const labels={all:'全部',manual:'待我答复',automatic:'管家处理中',outgoing:'等对方答复'}

function Members({state,send,busy,openStudio,ticket,visible}:Actions&OpenStudio&{state:State;ticket?:string;visible:boolean}){
  const [leaving,setLeaving]=useState(false)
  const [filter,chooseFilter]=useState<typeof filters[number]>('all')
  useEffect(()=>chooseFilter('all'),[ticket])
  const [tab,setTab]=useState<'ask'|'task'|'auto'>('ask')
  const [fixed,setFixed]=useState(false)
  const [settings,configure]=useState<{name:string;target?:Ticket}>()
  const waiting=busy||!!state.offline
  const current=Date.now()
  const permit=state.permit&&state.permit.expires>current?state.permit:undefined
  const delegate=state.delegate&&state.delegate.expires>current?state.delegate:undefined
  const connected=!state.offline&&!state.revoked
  const messages=connected?state.tickets.filter(t=>t.expires>current).sort((a,b)=>b.created-a.created):[]
  const work=new Map(state.work?.map(w=>[w.id,w]))
  const tasks=new Map(state.autonomy?.items.map(t=>[t.id,t]))
  const count={all:messages.length,manual:0,automatic:0,outgoing:0}
  const rows=messages.map(item=>{
    const own=item.from===state.name
    const job=work.get(item.id),task=tasks.get(item.id)
    const status=peerReplyState(item,own,job,task)
    if(status!=='answered'&&status!=='cancelled')count[status]++
    return {item,own,job,task,status}
  })
  const grants=state.autonomy?.grants.filter(g=>g.expires>current)??[]
  const available=state.peers.filter(n=>!grants.some(g=>g.from===n))
  const name=settings&&state.peers.includes(settings.name)?settings.name:''
  const showSettings=visible&&!state.offline&&!state.revoked&&!!state.peers.length
  useEffect(()=>{if(!showSettings)configure(undefined)},[showSettings])
  return <div className="peer-members">
    {connected&&!state.canInvite&&<RequestInvite joined/>}
    {showSettings&&<div className="pa-group">
      <button type="button" className="pa-open" disabled={busy} aria-haspopup="dialog" data-enabled={grants.length||undefined}
        onClick={()=>configure({name:state.peers.length===1?state.peers[0]:''})}><Bot size={17}/>自主协作</button>
      <small>授权我的管家处理来信。对方是否自动答复，由对方设置。</small>
      {grants.map(g=><button type="button" key={g.id} className="text-button" disabled={busy}
        onClick={()=>configure({name:g.from})}>{g.from} · 剩余 {g.remaining} 次 · {time(g.expires)} 到期</button>)}
    </div>}
    {showSettings&&settings&&(!settings.target||name)&&<PeerAutonomyDialog self={state.name!} name={name} busy={busy} run={send}
      choose={settings.target||state.peers.length===1?undefined:{names:state.peers,select:v=>configure({name:v})}}
      target={settings.target} access={peerAccess(state,name)} tickets={messages} close={()=>configure(undefined)}/>}
    {!!state.peers.length&&<div className="ho-tools ho-tabs nx-segmented" role="group" aria-label="小组互通方式" data-segment-count={3} data-segment-index={['ask','task','auto'].indexOf(tab)}>
      <button aria-pressed={tab==='ask'} onClick={()=>setTab('ask')}>向队友提问</button>
      <button aria-pressed={tab==='task'} onClick={()=>setTab('task')}>发起委托</button>
      <button aria-pressed={tab==='auto'} onClick={()=>setTab('auto')}>一次性答复</button>
    </div>}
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
    {state.offline&&state.autonomy&&<OfflineAutonomy data={state.autonomy} busy={busy} run={send}/>}
    {connected&&!state.peers.length&&<p className="peer-welcome">{state.canInvite?
      '小组里暂时只有你。点「邀请队友」，为每位队友生成一份邀请。队友加入后就可以互相提问、委托调查和设置自动答复。':
      '小组里暂时只有你。其他队友使用各自的邀请码加入后，就能互相提问和委托调查。'}</p>}
    {tab==='auto'&&!permit&&!delegate&&!!state.peers.length&&<div className="peer-auto">
      <div className="ho-tools nx-segmented" role="group" aria-label="自动答复方式" data-segment-count={2} data-segment-index={fixed?1:0}>
        <button className="btn" aria-pressed={!fixed} onClick={()=>setFixed(false)}>后台调查</button>
        <button className="btn" aria-pressed={fixed} onClick={()=>setFixed(true)}>固定答复</button>
      </div>
      {!available.length?<p>你已为所有联系人开启自主协作。请先撤销对应授权，再设置一次性答复。</p>:
        fixed?<Compose peers={available} kind="auto" send={send} busy={waiting}/>:
        <Delegate peers={available} send={send} busy={waiting}/>}
    </div>}
    <div hidden={tab!=='ask'}><Compose peers={state.peers} kind="ask" send={send} busy={waiting}/></div>
    <div hidden={tab!=='task'}><Compose peers={state.peers} kind="task" send={send} busy={waiting}/></div>
    {connected&&<div className="peer-mail">
      <strong>小组问答</strong>
      {!!messages.length&&<div role="group" className="peer-filter nx-segmented nx-segmented-mobile-grid" aria-label="按答复状态筛选" data-segment-count={4} data-segment-index={filters.indexOf(filter)}>
        {filters.map(key=><button key={key} type="button" aria-pressed={key===filter}
          onClick={()=>chooseFilter(key)}>{labels[key]} {count[key]}</button>)}
      </div>}
      {!!messages.length&&!count[filter]&&<p className="live-fine" role="status">暂无「{labels[filter]}」的消息。</p>}
      {!messages.length&&<p className="live-fine">暂无有效消息。队友上线后可接收尚未到期的提问。</p>}
      {ticket&&!messages.some(t=>t.id===ticket)&&<p className="ho-hint" role="status">当前列表中没有可查看的对应消息。</p>}
      {rows.map(({item:t,own,job,task,status})=><Message key={t.id} selected={t.id===ticket} item={t} work={job} own={own}
        hidden={filter!=='all'&&filter!==status} automatic={status==='automatic'}
        task={task} authorize={!t.question.startsWith('【委托】')&&!job&&available.includes(t.from)&&t.from!==permit?.from&&t.from!==delegate?.from?
          ()=>configure({name:t.from,target:t}):undefined}
        openStudio={openStudio} busy={waiting} send={send}/>)}
    </div>}
    <div className="ho-tools peer-leave">{leaving?<><small>本机解绑后将停止收发，不能删除对方已收到的内容。重新加入需向管理员申请新代号。</small>
      <button className="btn" disabled={busy} onClick={()=>setLeaving(false)}>保留连接</button>
      <button className="btn ho-danger" disabled={busy} onClick={()=>void send({op:'leave'})}>确认解绑</button>
    </>:<button className="text-button" disabled={busy} onClick={()=>setLeaving(true)}>解绑本机管家</button>}</div>
  </div>
}

// Keep the original ID across a network retry, including follow-up questions.
function useAsk(send:SendCommand){
  const attempt=useRef<Extract<Command,{op:'ask'}>|undefined>(undefined)
  return async(to:string,question:string,followUp?:PeerFollowUp)=>{
    if(attempt.current?.to!==to||attempt.current.question!==question||attempt.current.followUp!==followUp)
      attempt.current={op:'ask',id:crypto.randomUUID(),to,question,followUp}
    if(!await send(attempt.current))return false
    attempt.current=undefined
    return true
  }
}

function Compose({peers,kind,send,busy}:Actions&{peers:string[];kind:'auto'|'task'|'ask'}){
  const [peer,setPeer]=useState('')
  const [question,setQuestion]=useState('')
  const [answer,setAnswer]=useState('')
  const [followUp,setFollowUp]=useState<PeerFollowUp>()
  const ask=useAsk(send)
  const permit=usePeerSubmission(send)
  const auto=kind==='auto',task=kind==='task'
  const prefix=task?'【委托】':''
  const selected=peers.includes(peer)?peer:''
  async function submit(){
    if(!selected)return
    const text=question.trim()
    const ok=auto?await permit({op:'permit',from:selected,question:text,answer:answer.trim()}):await ask(selected,prefix+text,followUp)
    if(ok){setQuestion('');setAnswer('');setFollowUp(undefined)}
  }
  if(!peers.length)return null
  return <fieldset disabled={busy}>
    <label className="live-field">{auto?'允许谁提问':task?'委托给':'收件管家'}
      <NexusSelect value={selected} onChange={e=>{setPeer(e.target.value);setQuestion('');setAnswer('');setFollowUp(undefined)}}>
        <NexusOption value="">选择队友的管家</NexusOption>
        {peers.map(p=><NexusOption key={p} value={p}>{p}</NexusOption>)}
      </NexusSelect>
    </label>
    {auto&&<p className="live-fine">接下来 8 小时内，仅对指定队友新发来的完全相同的问题答复一次。
      若队友先撤回来信，原文已清空，无法核对时会结束授权。关闭网页后，请保持本机 Nexus 运行。</p>}
    {task&&<p className="live-fine">对方决定是否调用管家、核查哪些资料和如何答复。</p>}
    {selected&&<>
      <label className="live-field">{auto?'指定问题原文':task?'委托内容':'要发给 '+selected+' 的问题'}
        <textarea rows={task?3:2} maxLength={300-prefix.length} value={question} onChange={e=>setQuestion(e.target.value)}
          placeholder={auto?'请与队友约定好问题原文':task?'请核对接口联调进度，列出还有哪些阻塞项。':'问题将发往中继，只填写可共享的文字'}/>
      </label>
      {auto&&<label className="live-field">允许管家原样发送的答复
        <textarea rows={2} maxLength={600} value={answer} placeholder="仅保存在本机，匹配后经中继发送"
          onChange={e=>setAnswer(e.target.value)}/>
      </label>}
      {!auto&&!task&&<FollowChoice value={followUp} change={setFollowUp} disabled={busy}/>}
      {followUp&&<FollowPreview topic={followUp}/>}
      <button className="btn primary" disabled={!question.trim()||auto&&!answer.trim()} onClick={()=>void submit()}>
        {!auto&&<Send size={15}/>}{auto?'授权自动答复一次':followUp?'确认发送并授权追问':task?'发送委托':'发送问题'}</button>
    </>}
  </fieldset>
}

function Message({item,work,own,busy,send,openStudio,selected,task,authorize,hidden,automatic}:Actions&OpenStudio&{
  item:Ticket;work?:PeerWork;own:boolean;selected:boolean;task?:PeerAutonomyItem;authorize?:()=>void;hidden:boolean;automatic:boolean
}){
  const target=useRef<HTMLElement>(null)
  useEffect(()=>{
    if(!selected||hidden)return
    target.current?.focus({preventScroll:true})
    target.current?.scrollIntoView({block:'center'})
  },[selected,hidden])
  const pending=item.status==='pending'
  const complete=work?.status==='ready'||work?.status==='sent'
  // Keep mounted editors and retry IDs while a user filters the mailbox.
  return <article className="ho-item" hidden={hidden} ref={target} tabIndex={-1} aria-current={selected||undefined}>
    <div className="ho-line">
      <div className="ho-tools"><b>{own?'我':item.from}</b><ArrowRight size={14} aria-label="发送给"/>
        <b>{own?item.to:'我'}</b>
        <span className={'ho-tag '+item.status}>{peerReplyLabel(item,own,work,task)}</span>
      </div><small>{time(item.created)} · {time(item.expires)} 到期</small>
    </div>
    {item.status!=='cancelled'&&<>
      <p className="ho-question">{item.question}</p>
      {item.status==='answered'&&<div className="ho-answer"><b>{own?item.to:'我'} 的答复</b><p>{item.answer}</p></div>}
      {task&&<PeerProgress task={task} busy={busy} run={send}/>}
      {pending&&!own&&!automatic&&authorize&&<button className="text-button" disabled={busy} type="button" onClick={authorize}>
        <Bot size={16}/>交给管家</button>}
      {(work||task?.state!=='thinking')&&<Investigation item={item} work={work} own={own} busy={busy} send={send}/>}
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
