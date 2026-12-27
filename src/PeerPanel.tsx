import {useEffect,useRef,useState} from 'react'
import {ArrowRight,ChevronDown,Network,RefreshCw,Send} from 'lucide-react'
import {time} from './HandoffScope.tsx'
import {workspaceFetch} from './workspace-intent.ts'
import './peers.css'

type Ticket={id:string;from:string;to:string;question:string;answer?:string
  status:'pending'|'answered'|'cancelled';created:number;expires:number}
type State={enabled:true;origin:string;name?:string;peers:string[];tickets:Ticket[];offline?:boolean;revoked?:boolean
  permit?:{from:string;question:string;expires:number}}
type Command={op:'join';code:string}|{op:'ask';id:string;to:string;question:string}
  |{op:'reply';id:string;answer:string}|{op:'cancel';id:string}
  |{op:'permit';from:string;question:string;answer:string}|{op:'revoke'|'leave'}
type SendCommand=(cmd:Command)=>Promise<boolean>
type Actions={send:SendCommand;busy:boolean}

export function PeerPanel({sessionRev}:{sessionRev:number}){
  const [state,setState]=useState<State>()
  const [open,setOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [stale,setStale]=useState(false)
  const pending=useRef<AbortController|undefined>(undefined)
  const sending=useRef(false)
  async function load(cmd?:Command){
    if(sending.current||(!cmd&&pending.current))return false
    pending.current?.abort()
    const request=new AbortController()
    pending.current=request
    if(cmd){sending.current=true;setBusy(true);setError('')}
    try{
      const res=await workspaceFetch('/v1/chat/peers',{method:cmd?'POST':'GET',cache:'no-store',
        headers:{'x-session-revision':String(sessionRev),...(cmd?{'content-type':'application/json'}:{})},
        body:cmd?JSON.stringify(cmd):undefined,signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)])})
      if(request.signal.aborted)return false
      if([401,403].includes(res.status)||!cmd&&[404,409].includes(res.status)){
        setState(undefined);setOpen(false);setError('')
        return false
      }
      const data=await res.json()
      if(request.signal.aborted)return false
      if(!res.ok){
        if(!cmd)setStale(true)
        if(cmd)setError(data.message||'操作未完成，请刷新后重试。')
        return false
      }
      setStale(false)
      if(!data.enabled){setState(undefined);setOpen(false);setError('');return false}
      setState(data)
      return true
    }catch{
      if(!request.signal.aborted){
        if(!cmd)setStale(true)
        else setError('暂时无法确认结果，请刷新核对。重试同一问题会沿用原编号。')
      }
      return false
    }finally{
      if(pending.current===request)pending.current=undefined
      if(cmd){sending.current=false;setBusy(false)}
    }
  }
  useEffect(()=>{
    void load()
    return ()=>{pending.current?.abort();pending.current=undefined}
  },[])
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
  return <details className="panel peer-panel" onToggle={e=>setOpen(e.currentTarget.open)}>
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
      {error&&<p role="alert" className="ho-error">{error}</p>}
      <div hidden={stale}>
        <p className="live-fine">问题和答复会经中继服务器转交给指定管家。只发送可共享的文字。管家不会自动读取文件或调用模型。</p>
        {state.name?<Members key={state.origin+' '+state.name} state={state} busy={busy} send={load}/>:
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

function Members({state,send,busy}:Actions&{state:State}){
  const [leaving,setLeaving]=useState(false)
  const [auto,setAuto]=useState(false)
  const waiting=busy||!!state.offline
  const current=Date.now()
  const permit=state.permit&&state.permit.expires>current?state.permit:undefined
  const messages=state.tickets.filter(t=>t.expires>current).sort((a,b)=>b.created-a.created)
  return <div className="peer-members">
    <div className="ho-tools ho-tabs" role="group" aria-label="小组互通方式">
      <button aria-pressed={!auto} onClick={()=>setAuto(false)}>向队友提问</button>
      <button aria-pressed={auto} onClick={()=>setAuto(true)}>自动答复{permit?' · 已授权':''}</button>
    </div>
    {auto&&permit&&<div className="ho-preview">
      <div className="ho-line"><b>已授权自动答复 {permit.from} 一次</b>
        <button className="text-button ho-danger" disabled={busy} onClick={()=>void send({op:'revoke'})}>撤销自动答复</button>
      </div><p>{permit.question}</p><small>{time(permit.expires)} 到期，撤销无法收回已发出的答复。</small>
    </div>}
    {!state.offline&&!state.peers.length&&!(auto&&permit)&&<p className="ho-hint">暂时没有其他成员。请队友在自己的电脑上使用独立邀请码加入同一小组。</p>}
    <div hidden={auto}><Compose peers={state.peers} auto={false} send={send} busy={waiting}/></div>
    {auto&&!permit&&<Compose peers={state.peers} auto send={send} busy={waiting}/>}
    <div className="peer-mail">
      <strong>小组问答</strong>
      {!messages.length&&<p className="live-fine">暂无有效消息。队友离线时，问题会在中继上等待，最长保留 24 小时。</p>}
      {messages.map(t=><Message key={t.id} item={t} own={t.from===state.name} busy={waiting} send={send}/>)}
    </div>
    <div className="ho-tools peer-leave">{leaving?<><small>本机解绑后将停止收发，不能删除对方已收到的内容。重新加入需向管理员申请新代号。</small>
      <button className="btn" disabled={busy} onClick={()=>setLeaving(false)}>保留连接</button>
      <button className="btn ho-danger" disabled={busy} onClick={()=>void send({op:'leave'})}>确认解绑</button>
    </>:<button className="text-button" disabled={busy} onClick={()=>setLeaving(true)}>解绑本机管家</button>}</div>
  </div>
}

function Compose({peers,auto,send,busy}:Actions&{peers:string[];auto:boolean}){
  const [peer,setPeer]=useState('')
  const [question,setQuestion]=useState('')
  const [answer,setAnswer]=useState('')
  const attempt=useRef<Extract<Command,{op:'ask'}>|undefined>(undefined)
  const selected=peers.includes(peer)?peer:''
  async function submit(){
    if(!selected)return
    const text=question.trim()
    let ok
    if(auto)ok=await send({op:'permit',from:selected,question:text,answer:answer.trim()})
    else{
      // A lost response must not turn a manual retry into a second question.
      if(attempt.current?.to!==selected||attempt.current.question!==text)
        attempt.current={op:'ask',id:crypto.randomUUID(),to:selected,question:text}
      ok=await send(attempt.current)
    }
    if(ok){setQuestion('');setAnswer('');attempt.current=undefined}
  }
  if(!peers.length)return null
  return <fieldset disabled={busy}>
    <label className="live-field">{auto?'允许谁提问':'收件管家'}
      <select value={selected} onChange={e=>{setPeer(e.target.value);setQuestion('');setAnswer('')}}>
        <option value="">选择队友的管家</option>
        {peers.map(p=><option key={p} value={p}>{p}</option>)}
      </select>
    </label>
    {auto&&<p className="live-fine">接下来 8 小时内，仅对指定队友新发来的完全相同的问题答复一次。其他问题留给你。关闭网页后，本机 Nexus 仍需运行。</p>}
    {selected&&<>
      <label className="live-field">{auto?'指定问题原文':'要发给 '+selected+' 的问题'}
        <textarea rows={2} maxLength={300} value={question} onChange={e=>setQuestion(e.target.value)}
          placeholder={auto?'请与队友约定好问题原文':'问题将发往中继，只填写可共享的文字'}/>
      </label>
      {auto&&<label className="live-field">允许管家原样发送的答复
        <textarea rows={2} maxLength={600} value={answer} placeholder="仅保存在本机，匹配后经中继发送"
          onChange={e=>setAnswer(e.target.value)}/>
      </label>}
      <button className="btn primary" disabled={!question.trim()||auto&&!answer.trim()} onClick={()=>void submit()}>
        {!auto&&<Send size={15}/>}{auto?'授权自动答复一次':'发送问题'}</button>
    </>}
  </fieldset>
}

function Message({item,own,busy,send}:Actions&{item:Ticket;own:boolean}){
  const [answer,setAnswer]=useState('')
  const pending=item.status==='pending'
  return <article className="ho-item">
    <div className="ho-line">
      <div className="ho-tools"><b>{own?'我':item.from}</b><ArrowRight size={14} aria-label="发送给"/>
        <b>{own?item.to:'我'}</b>
        <span className={'ho-tag '+item.status}>{pending?(own?'等待对方答复':'待我答复'):item.status==='answered'?'已答复':'已撤回'}</span>
      </div><small>{time(item.created)} · {time(item.expires)} 到期</small>
    </div>
    {item.status!=='cancelled'&&<p className="ho-question">{item.question}</p>}
    {item.status==='answered'&&<div className="ho-answer"><b>{own?item.to:'我'} 的答复</b><p>{item.answer}</p></div>}
    {pending&&(own?<button className="text-button ho-danger" disabled={busy}
      onClick={()=>void send({op:'cancel',id:item.id})}>撤回问题</button>:
      <fieldset disabled={busy}>
        <label className="live-field">答复给 {item.from}
          <textarea rows={2} maxLength={600} value={answer} placeholder="答复将发往中继，只填写可共享的文字" onChange={e=>setAnswer(e.target.value)}/>
        </label>
        <button className="btn" disabled={!answer.trim()} onClick={()=>void send({op:'reply',id:item.id,answer:answer.trim()})}>发送答复</button>
      </fieldset>)}
  </article>
}
