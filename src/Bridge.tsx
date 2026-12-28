import {useEffect,useRef,useState} from 'react'
import {PlugZap,RefreshCw} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import type {BridgeState} from '../shared/bridge.ts'
import {onTaskChange} from './runtime-changes.ts'
import {workspaceFetch} from './workspace-intent.ts'
import {BridgeEvents,type AccessCommand} from './BridgeEvents.tsx'
import {Approval,approvable,Audit,Receipts,type ReceiptCommand} from './BridgeReceipts.tsx'
import {BridgeSend,type Draft,type Preview} from './BridgeSend.tsx'
import './live.css'
import './bridge.css'

type Props={actor:Actor;sessionRev:number}
type Command=AccessCommand|ReceiptCommand|Preview
const query=()=>new URLSearchParams(location.hash.split('?')[1])
const pages={send:'业务办理',events:'接收更新',audit:'审计记录'}
const initial=():Draft=>{
  const job=query().get('job')||''
  return {job,caseId:job?query().get('case')||'':'',target:'',text:''}
}

export function Bridge(props:Props){
  if(props.actor==='guest'||props.actor==='status')return <section className="panel br-panel">
    <h1>企业连接</h1><p>当前身份无企业连接权限。请切换到已获授权的岗位。</p>
  </section>
  return <Session key={props.actor+'-'+props.sessionRev} {...props}/>
}

function Session({actor,sessionRev}:Props){
  const [state,setState]=useState<BridgeState>()
  const [draft,edit]=useState<Draft>(initial)
  const [selection,select]=useState(()=>({id:query().get('action')||''}))
  const [secret,setSecret]=useState<BridgeState['issued']>()
  const [page,setPage]=useState<keyof typeof pages>('send')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [confirm,setConfirm]=useState<{id:string;rev:number}>()
  const marked=useRef<HTMLElement>(null)
  const eventsTab=useRef<HTMLButtonElement>(null)
  const warning=useRef<HTMLParagraphElement>(null)
  const serial=useRef(0)
  const navigation=useRef(0)
  const locked=useRef(false)
  const reading=useRef(false)
  const change=(next:keyof typeof pages)=>{
    navigation.current++
    setPage(next);setSecret(undefined);setConfirm(undefined);setError('')
  }
  async function load(command?:Command){
    if(locked.current)return
    const token=++serial.current
    const route=navigation.current
    let recheck=false
    if(command){locked.current=true;setBusy(true);setError('');setConfirm(undefined)}
    else reading.current=true
    try{
      const res=await workspaceFetch('/v1/bridge',{method:command?'POST':'GET',cache:'no-store',body:command?JSON.stringify(command):undefined,
        headers:{'x-session-revision':String(sessionRev),...(command?{'Content-Type':'application/json'}:{})},
        signal:AbortSignal.timeout(22000)})
      const data=await res.json()
      if(token!==serial.current)return
      if(!res.ok){
        if(!command||[401,403,404,409].includes(res.status)){setState(undefined);setSecret(undefined);setConfirm(undefined)}
        recheck=!!command&&res.status===409
        setError(data.message||'操作已失效，请刷新。')
        return
      }
      const {issued,...view}=data as BridgeState
      setState(view)
      setSecret(prev=>{
        const key=issued&&route===navigation.current?issued:prev
        return view.keys.some(k=>k.id===key?.id&&Date.parse(k.expires)>Date.now())?key:undefined
      })
      if(!command)setError(e=>e.startsWith('连接暂时')?'':e)
      if(!command||route!==navigation.current)return
      if(command.op==='preview'){
        // The server deduplicates by service, kind, target and message.
        // Never assume the newest record is ours if another device was active.
        const match=view.outbox.find(a=>a.currentService&&a.status==='preview'&&a.kind===command.kind&&
          a.target===command.target&&a.message===command.message&&(a.job||undefined)===command.job)
        if(match)select({id:match.id})
        edit(old=>({...old,text:'',report:undefined,forTarget:undefined,sourceRev:undefined}))
      }else if(command.op==='approve'||command.op==='cancel'||command.op==='check')select({id:command.id})
    }catch{
      if(token===serial.current){
        setState(undefined);setSecret(undefined);setConfirm(undefined)
        setError('连接暂时中断。请刷新后核对办理结果和原动作号，避免重复提交。')
      }
    }finally{
      if(token===serial.current)reading.current=false
      if(command){locked.current=false;setBusy(false)}
      if(recheck&&token===serial.current)void load()
    }
  }
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden&&!reading.current)void load()}
    const changing=()=>{
      const actionId=query().get('action')||''
      select({id:actionId})
      change('send')
      // A receipt link must never reassign a draft to another job or report.
      if(!actionId)edit(initial())
    }
    void load()
    const unsubscribe=onTaskChange('work',refresh,()=>reading.current||locked.current)
    const interval=setInterval(refresh,5000)
    window.addEventListener('hashchange',changing)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{unsubscribe();serial.current++;clearInterval(interval);window.removeEventListener('hashchange',changing);document.removeEventListener('visibilitychange',refresh)}
  },[])
  useEffect(()=>{
    if(!state)return
    const times=[...state.keys,...state.outbox.filter(a=>a.status==='preview'&&a.previewReady)].map(x=>Date.parse(x.expires))
    if(!times.length)return
    // Local expiry must also close a dialog while the next poll is delayed.
    const timer=setTimeout(()=>{
      const now=Date.now()
      setState(old=>old&&({...old,keys:old.keys.filter(k=>Date.parse(k.expires)>now),
        outbox:old.outbox.map(a=>a.previewReady&&Date.parse(a.expires)<=now?{...a,previewReady:false}:a)}))
      setSecret(old=>state.keys.some(k=>k.id===old?.id&&Date.parse(k.expires)<=now)?undefined:old)
    },Math.max(0,Math.min(...times)-Date.now()+10))
    return ()=>clearTimeout(timer)
  },[state])
  const available=!!selection.id&&!!state?.outbox.some(a=>a.id===selection.id)
  useEffect(()=>{
    if(page!=='send'||!available||!marked.current)return
    marked.current.focus({preventScroll:true})
    marked.current.scrollIntoView({block:'nearest'})
  },[page,selection,available])
  useEffect(()=>{if(error)warning.current?.focus()},[error])
  const entry=confirm&&state?.outbox.find(a=>a.id===confirm.id&&a.rev===confirm.rev&&approvable(a))
  useEffect(()=>{
    if(confirm&&!entry){
      setConfirm(undefined)
      setError('原预览已失效或有变化。请核对最新记录。')
    }
  },[confirm,entry])
  const events=()=>{change('events');eventsTab.current?.focus()}
  const alone=!state?.service&&!state?.outbox.length&&!selection.id
  return <div className="live-page br-page">
    <div className="page-header">
      <h1 className="live-with-icon"><PlugZap size={22}/>企业连接</h1>
      <div className="br-line"><small>{people[actor][actor==='director'?0:1]}</small>
        <button className="btn" disabled={busy} onClick={()=>{setError('');void load()}}><RefreshCw size={14}/>刷新</button>
      </div>
    </div>
    <nav className="br-tabs" aria-label="连接与对账">{(Object.keys(pages) as (keyof typeof pages)[]).map(k=>
      <button key={k} disabled={busy} ref={k==='events'?eventsTab:undefined}
        aria-pressed={page===k} onClick={()=>change(k)}>{pages[k]}</button>)}</nav>
    {error&&<p ref={warning} tabIndex={-1} className="br-alert" role="alert">{error}</p>}
    {!state?!error&&<p className="panel br-panel" role="status">正在核实当前岗位权限…</p>:
      page==='audit'?<Audit state={state} reopen={id=>{change('send');select({id})}}/>:
      page==='events'?<BridgeEvents state={state} initialJob={draft.job} busy={busy} secret={secret}
        hide={()=>setSecret(undefined)} send={cmd=>void load(cmd)}/>:
      <div className={'br-layout'+(alone?' br-alone':'')}>
        <BridgeSend state={state} sessionRev={sessionRev} busy={busy} draft={draft} edit={edit} events={events} preview={cmd=>void load(cmd)}/>
        {!alone&&<Receipts state={state} busy={busy} selected={selection.id} marked={marked}
          review={a=>setConfirm({id:a.id,rev:a.rev})} send={cmd=>void load(cmd)} events={events}/>}
      </div>}
    {entry&&state?.service&&<Approval entry={entry} service={state.service.name}
      close={()=>setConfirm(undefined)} submit={cmd=>void load(cmd)}/>}
  </div>
}
