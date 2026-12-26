import {workspaceFetch} from './workspace-intent.ts'
import {useEffect,useRef,useState} from 'react'
import {ArrowRight,ArrowLeftRight,Clock3,FileSearch,Inbox,LockKeyhole,RefreshCw,Send,ShieldCheck} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import {appendQuestion,correspondents,handoffLabels,handoffQuestions,type HandoffCommand,type HandoffState,type Ticket} from '../shared/handoff.ts'
import {HandoffReview} from './HandoffReview.tsx'
import './live.css'
import './handoff.css'

type Props={actor:Actor;sessionRev:number;onDraft?:(goal:string,notes:string)=>void}
type SendCommand=(command:HandoffCommand)=>Promise<HandoffState|undefined>
const role=(a:Actor,team:boolean)=>team?people[a][1]:people[a].join(' · ')
const empty=():HandoffState=>({jobs:[],tickets:[],recipients:[],team:true})
const time=(s:string)=>new Date(s).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const preselected=()=>new URLSearchParams(location.hash.split('?')[1]).get('job')||''
const linkedTicket=()=>new URLSearchParams(location.hash.split('?')[1]).get('ticket')||''

function Item({item:t,actor,jobs,send,busy,onDraft,team,available,selected,reply,setReply}:{
  item:Ticket;actor:Actor;jobs:HandoffState['jobs'];send:SendCommand;busy:boolean;onDraft:Props['onDraft'];team:boolean;available:boolean;selected:boolean
  reply:string;setReply:(value:string)=>void
}){
  const target=useRef<HTMLElement>(null)
  useEffect(()=>{
    if(!selected)return
    target.current?.focus({preventScroll:true})
    target.current?.scrollIntoView({block:'nearest'})
  },[selected])
  const [personal,setPersonal]=useState('')
  const [preview,setPreview]=useState(false)
  const inbound=actor===t.recipient
  const source=!inbound&&t.job?jobs.find(j=>j.id===t.job):undefined
  const stamp={id:t.id,rev:t.rev}
  const apply=(op:'accept'|'release'|'decline'|'withdraw'|'retract')=>void send({...stamp,op})
  const draft=async()=>{
    const result=await send({...stamp,op:'draft',personalJob:personal||undefined})
    if(result?.draft)onDraft?.(result.draft.goal,result.draft.notes)
  }
  return <article className="ho-item" tabIndex={-1} ref={target} aria-current={selected||undefined}>
    <div className="live-line">
      <strong>{inbound?'来自':'发往'} {role(inbound?t.sender:t.recipient,team)}</strong>
      <span className={'ho-tag '+t.status}>{handoffLabels[t.status]}</span>
    </div>
    {source&&<div className="ho-source"><FileSearch size={15} aria-hidden="true"/><span>{source.goal}</span></div>}
    <p className="ho-question">{t.question||'你已撤回本次委托，对方无法继续查阅。'}</p>
    {t.excerpt&&<blockquote><b>获准摘录</b>{t.excerpt}</blockquote>}
    {t.reply&&<blockquote className="ho-answer"><b>核查意见</b>{t.reply}</blockquote>}
    {!inbound&&t.reply&&<HandoffReview review={t.review}/>}
    <small className="ho-meta">
      <span>#{t.id.slice(0,8)}</span>
      <time dateTime={t.updated}>{time(t.updated)} 更新</time>
      <time dateTime={t.expires}><Clock3 size={13} aria-hidden="true"/>{time(t.expires)} 到期</time>
    </small>
    {!available&&['accepted','pending'].includes(t.status)&&<p className="live-fine">
      {inbound?'发起岗位暂无有效设备，恢复后可回传答复。':'接收岗位暂无有效设备。可撤回委托，或等待对方在到期前恢复授权。'}
    </p>}
    <fieldset disabled={busy}>
      {inbound&&t.status==='accepted'&&<>
        {!preview&&onDraft&&<div className="ho-draft">
          <div className="ho-tools">
            <select aria-label="选择本岗位资料" value={personal} onChange={e=>setPersonal(e.target.value)}>
              <option value="">新建时再添加材料</option>
              {jobs.filter(j=>j.hasNotes).map(j=><option key={j.id} value={j.id}>{j.goal}</option>)}
            </select>
            <button className="btn" onClick={()=>void draft()}><LockKeyhole size={14}/>生成私有调查草稿</button>
          </div>
          <small>带入问题和你选的本岗位资料。对方看不到调查过程。</small>
        </div>}
        {preview?<div className="ho-note"><b>仅下列意见会回传给 {role(t.sender,team)}</b><p>{reply.trim()}</p></div>:
          <label className="live-field">可披露的核查意见
            <textarea value={reply} onChange={e=>setReply(e.target.value)} maxLength={500} placeholder="只写可公开给发起岗位的结论，保留本部门底稿。"/>
          </label>}
      </>}
      <div className="ho-tools">
        {!inbound&&t.job&&<a className="text-button" href={'#/live?job='+t.job}>回到原职责 <ArrowRight size={14}/></a>}
        {inbound&&t.status==='pending'&&<button className="btn primary" onClick={()=>apply('accept')}>受理核查</button>}
        {inbound&&t.status==='accepted'&&(preview?<><button className="btn primary" disabled={!available}
          onClick={()=>void send({...stamp,op:'reply',confirmed:true,reply})}>确认答复</button>
          <button className="btn" onClick={()=>setPreview(false)}>返回修改</button></>:<>
          <button className="btn primary" disabled={!available||reply.trim().length<2} onClick={()=>setPreview(true)}>预览答复</button>
          <button className="btn" onClick={()=>apply('release')}>撤回受理</button></>)}
        {inbound&&!preview&&['pending','accepted'].includes(t.status)&&<button className="text-button" onClick={()=>apply('decline')}>拒绝核查</button>}
        {inbound&&t.status==='answered'&&<button className="text-button" onClick={()=>apply('retract')}>收回答复</button>}
        {!inbound&&t.status!=='withdrawn'&&<button className="text-button" onClick={()=>apply('withdraw')}>撤回委托</button>}
      </div>
    </fieldset>
  </article>
}

export function Handoff(props:Props){
  if(!correspondents.some(a=>a===props.actor))return <section className="panel ho-unavailable">当前身份没有跨岗位收发正文的权限。</section>
  return <Board key={props.actor+'-'+props.sessionRev} {...props}/>
}

function Board({actor,sessionRev,onDraft}:Props){
  const [state,setState]=useState<HandoffState>(empty)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [job,setJob]=useState(preselected)
  const [recipient,setRecipient]=useState<Actor|''>('')
  const [question,setQuestion]=useState('')
  const [excerpt,setExcerpt]=useState('')
  const [hours,setHours]=useState(24)
  const [preview,setPreview]=useState<Ticket>()
  // One in-memory text slot per accepted ticket revision. A failed read must
  // hide the ticket, but a brief disconnect need not destroy an unsent reply.
  // Neither the disclosure preview nor a private source selection is restored.
  const [replies,setReplies]=useState<Record<string,string>>({})
  const [folder,setFolder]=useState<'in'|'out'>('in')
  const [target,setTarget]=useState(linkedTicket)
  const [highlight,setHighlight]=useState('')
  const active=useRef(false)
  const generation=useRef(0)
  const jobs=state.jobs
  const selected=jobs.find(j=>j.id===job)
  const suggestions=selected&&recipient&&state.recipients.includes(recipient)?handoffQuestions(selected.topics??[],recipient):[]
  const tickets=state.tickets.filter(t=>Date.parse(t.expires)>Date.now())
  const visible=tickets.filter(t=>folder==='in'?t.recipient===actor:t.sender===actor)
  const incoming=tickets.filter(t=>t.recipient===actor).length
  async function load(cmd?:HandoffCommand){
    if(active.current)return
    if(cmd){active.current=true;setBusy(true);setError('')}
    const n=++generation.current
    try{
      const res=await workspaceFetch('/v1/live/handoffs',{method:cmd?'POST':'GET',cache:'no-store',
        headers:{'x-session-revision':String(sessionRev),...(cmd?{'content-type':'application/json'}:{})},
        body:cmd?JSON.stringify(cmd):undefined,signal:AbortSignal.timeout(12000)})
      const data=await res.json()
      if(generation.current!==n)return
      if(!res.ok){
        if([401,403,404,409].includes(res.status))setReplies({})
        if(!cmd||[401,403,404,409].includes(res.status)){setState(empty());setPreview(undefined)}
        setError(data.message||'已无权查看或记录已过期，请刷新。')
        return
      }
      const result=data as HandoffState
      const valid=new Set(result.tickets.filter(t=>t.status==='accepted'&&t.recipient===actor&&
        Date.parse(t.expires)>Date.now()).map(t=>t.id+'-'+t.rev))
      setReplies(prev=>Object.keys(prev).every(k=>valid.has(k))?prev:
        Object.fromEntries(Object.entries(prev).filter(([key])=>valid.has(key))))
      setState({jobs:result.jobs,tickets:result.tickets,recipients:result.recipients,team:result.team})
      if(result.preview)setPreview(result.preview)
      if(cmd?.op==='send'){setFolder('out');setHighlight(cmd.id);setTarget('');setPreview(undefined);setQuestion('');setExcerpt('');setRecipient('')}
      if(!cmd)setError(old=>old.startsWith('暂时')?'':old)
      return result
    }catch{
      if(generation.current===n){
        setState(empty());setPreview(undefined)
        setError('暂时无法核验访问权限，已隐藏协作内容。')
      }
    }finally{if(cmd){active.current=false;setBusy(false)}}
  }
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden)void load()}
    const changing=()=>{
      setTarget(linkedTicket())
      setHighlight('')
      if(linkedTicket())return
      setJob(preselected());setPreview(undefined);setExcerpt('');setQuestion('')
    }
    void load()
    const timer=setInterval(refresh,4000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('hashchange',changing)
    return ()=>{generation.current++;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);window.removeEventListener('hashchange',changing)}
  },[])
  // Resolve the hash against the existing authorized list only. Do not look
  // up a ticket by ID, or steal focus again every time polling completes.
  useEffect(()=>{
    if(!target)return
    const t=state.tickets.find(x=>x.id===target&&Date.parse(x.expires)>Date.now())
    if(!t)return
    setFolder(t.recipient===actor?'in':'out')
    setHighlight(t.id)
    setTarget('')
  },[target,state.tickets,actor])
  useEffect(()=>{
    if(recipient&&!state.recipients.includes(recipient)){
      setRecipient('')
      setPreview(undefined)
      setError(old=>old||'接收岗位已没有有效设备，请重新选择。')
    }
  },[state.recipients,recipient])
  useEffect(()=>{
    const expires=state.tickets.map(t=>Date.parse(t.expires))
    if(!expires.length)return
    const timer=setTimeout(()=>setState(old=>({...old,tickets:old.tickets.filter(t=>Date.parse(t.expires)>Date.now())})),
      Math.max(0,Math.min(...expires)-Date.now()+20))
    return ()=>clearTimeout(timer)
  },[state.tickets])
  return <div className="live-page ho-page">
    <div className="page-header"><h1 className="live-with-icon"><ArrowLeftRight size={22}/>岗位协作</h1>
      <div className="ho-tools"><span className="live-fine">{role(actor,state.team)}</span><button className="btn" disabled={busy} onClick={()=>{setError('');void load()}}><RefreshCw size={14}/>刷新</button></div>
    </div>
    {error&&<div role="alert" className="ho-error">{error}</div>}
    <div className={'ho-columns'+(preselected()&&!highlight?' ho-writing':'')}>
      <section className="panel live-form">
        <h2><Send size={18}/>发起核查</h2>
        {!jobs.length?<div className="ho-empty"><p>先建立一项可跟进的职责，再请其他岗位协助核查。</p><a className="text-button" href="#/live">前往主动调查 <ArrowRight size={15}/></a></div>:
        preview&&selected?<fieldset disabled={busy}>
          <div className="ho-note">
            <b>发给 {role(preview.recipient,state.team)}</b>
            <p>{preview.question}</p>
            {preview.excerpt&&<blockquote><b>获准摘录</b>{preview.excerpt}</blockquote>}
            <small>截至 {time(preview.expires)}。请在十分钟内确认。</small>
          </div>
          <p className="live-fine">对方只会看到上面的问题、摘录、发起身份与工单时间。确认前请核对披露权限。</p>
          <div className="ho-tools"><button className="btn primary" disabled={!state.recipients.includes(preview.recipient)} onClick={()=>void load({op:'send',id:preview.id,rev:preview.rev,confirmed:true})}>确认发送</button>
          <button className="btn" onClick={()=>setPreview(undefined)}>返回修改</button></div>
        </fieldset>:<fieldset disabled={busy}>
          <label className="live-field">关联我的职责
            <select value={selected?.id||''} onChange={e=>{setJob(e.target.value);setExcerpt('');if(job)setQuestion('');setPreview(undefined)}}>
              <option value="">选择一项职责</option>
              {jobs.map(j=><option key={j.id} value={j.id}>{j.goal}</option>)}
            </select>
          </label>
          <div className="ho-fields">
            <label className="live-field">接收岗位<select aria-label="接收岗位" value={recipient} disabled={!state.recipients.length} onChange={e=>setRecipient(e.target.value as Actor)}>
              <option value="">{state.recipients.length?'请选择':'暂无可接收岗位'}</option>
              {state.recipients.map(a=><option key={a} value={a}>{role(a,state.team)}</option>)}
            </select></label>
            <label className="live-field">有效期<select value={hours} onChange={e=>setHours(Number(e.target.value))}>
              {[1,8,24,72,168].map(h=><option key={h} value={h}>{h<24?h+' 小时':h/24+' 天'}</option>)}
            </select></label>
          </div>
          {state.team&&<p className="live-fine">{state.recipients.length
            ?'只列出已加入且有有效设备的岗位。对方关闭网页后仍可接收。'
            :<>还没有其他可接收的岗位。请在<a className="text-button" href="#/team">团队空间</a>邀请同事，并等对方加入。</>}</p>}
          <label className="live-field">要请对方核实什么？
            <textarea rows={3} maxLength={260} value={question} onChange={e=>setQuestion(e.target.value)} placeholder="只写核查目的和必需的业务信息。"/>
          </label>
          {suggestions.length>0&&<div className="ho-draft" role="group" aria-label="核查问题建议">
            <small>{question?'点击追加到问题末尾':'点击填入问题'} · 仅使用通用问句，不带入原文</small>
            {suggestions.map(text=><button key={text} type="button" className="text-button"
              style={{textAlign:'left',whiteSpace:'normal'}} disabled={appendQuestion(question,text)===question}
              onClick={()=>setQuestion(current=>appendQuestion(current,text))}>{text}</button>)}
            {suggestions.some(text=>!question.includes(text)&&appendQuestion(question,text)===question)&&
              <small>追加后会超过 260 字，请先精简问题。</small>}
          </div>}
          <label className="live-field">获准摘录 · 可选
            <textarea maxLength={160} value={excerpt} onChange={e=>setExcerpt(e.target.value)} placeholder="如有披露权限，可粘贴本机资料或最近一轮原文中的一句话。"/>
          </label>
          <button className="btn primary" disabled={!selected||!recipient||!state.recipients.includes(recipient)||question.trim().length<2}
            onClick={()=>selected&&recipient&&void load({op:'preview',job:selected.id,revision:selected.rev,question,excerpt,recipient,hours})}>
            预览对方可见内容 <ArrowRight size={15}/>
          </button>
        </fieldset>}
        <div className="ho-policy"><ShieldCheck size={18}/><span>答复后，本岗管家核对原职责资料。对方看不到本岗复核结果。原职责撤权或删除后，工单随即关闭。</span></div>
      </section>
      <section className="panel ho-inbox">
        <div className="ho-tools ho-tabs">
          <button aria-pressed={folder==='in'} onClick={()=>{setFolder('in');setTarget('');setHighlight('')}}><Inbox size={17}/>收到的核查<span aria-hidden="true">{incoming}</span></button>
          <button aria-pressed={folder==='out'} onClick={()=>{setFolder('out');setTarget('');setHighlight('')}}><Send size={16}/>我发起的<span aria-hidden="true">{tickets.length-incoming}</span></button>
        </div>
        {!visible.length?<div className="ho-empty"><Inbox size={28}/><strong>{folder==='in'?'暂无待查阅的工单':'暂无有效委托'}</strong>
          <p>{folder==='in'?'其他岗位邀请你核查时，问题会显示在这里。':'发出后可以在这里跟踪受理状态，查看核查意见。'}</p></div>:
          visible.map(t=><Item key={t.id+'-'+t.rev} item={t} actor={actor} jobs={jobs} send={load} busy={busy} selected={highlight===t.id}
            reply={replies[t.id+'-'+t.rev]??''} setReply={value=>setReplies(prev=>({...prev,[t.id+'-'+t.rev]:value}))}
            team={state.team} available={state.recipients.includes(t.recipient===actor?t.sender:t.recipient)} onDraft={onDraft}/>)}
      </section>
    </div>
  </div>
}
