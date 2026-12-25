import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUp,ArrowUpRight,ChevronDown,Database,FileCheck2,Mail,MessagesSquare,RefreshCw,ShieldCheck,Square,SquarePen,TrendingUp,X} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import {sources,type ChatView,type Engine,type Source,type Turn} from '../shared/chat.ts'
import {Overlay,Confirm} from './ui.tsx'
import {ChatTurn,mark,type Live} from './ChatTurn.tsx'
import {call,converse} from './chat-client.ts'
import './chat.css'

const suggestions=[
  {icon:Mail,title:'跟进老客户',label:'核对历史询价，起草回访邮件',prompt:'查一下远川设备二号线的历史询价，帮我写一封简短的回访邮件。'},
  {icon:FileCheck2,title:'整理会议待办',label:'按负责人梳理任务和截止时间',prompt:'把交期评审整理成一份按人分工的待办清单，标出最后确认的时间。'},
  {icon:TrendingUp,title:'核对一笔毛利',label:'查运价和成本，解释计算过程',prompt:'乙线毛利为什么只有 800 元？帮我核对一下计算过程。'},
]
function followUps(last?:Turn){
  if(!last)return []
  if(last.kind==='mail')return ['口语一点，缩成三句','改成一条微信，不用落款','有哪些依据？']
  if(last.kind==='document')return ['再短一点，保留关键信息','改成适合发在工作群里的一段话']
  if(last.desk==='sales')return ['查一下历史询价，帮我起草回访邮件','还缺哪些信息？']
  if(last.desk==='meeting')return ['按人整理待办清单','谁改过期限？']
  if(last.desk==='pricing')return ['整理成简短的内部说明','核对一下计算过程']
  return ['再具体一点','用一句话总结']
}
const errMsg=(e:unknown)=>e instanceof TypeError?'本机服务连接中断，请稍后重试。':e instanceof Error?e.message:'请稍后再试。'
type Props={data:ChatView;sessionRev:number;actor:Actor;reload:()=>void}
type Review={turn:Turn;content:string;rev:number;id:string}
export function Chat({data,sessionRev,actor,reload}:Props){
  const [override,setOverride]=useState<ChatView>()
  const view=override&&override.rev>data.rev?override:data
  const [engine,setEngine]=useState<Engine>(data.engine)
  const [retry,setRetry]=useState(0)
  const [text,setText]=useState('')
  const [source,setSource]=useState<Source>('auto')
  const [live,setLive]=useState<Live>()
  const [operation,setOperation]=useState<'save'|'reset'|'send'>()
  const [sendRev,setSendRev]=useState<number>()
  const [review,setReview]=useState<Review>()
  const [reset,setReset]=useState(false)
  const [notice,setNotice]=useState('')
  const active=useRef<AbortController|null>(null)
  const input=useRef<HTMLTextAreaElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const pinned=useRef(true)
  const composing=useRef(false)
  const edits=useRef(new Map<string,string>())
  const empty=!view.turns.length&&!live
  const last=view.turns.at(-1)
  const latestMail=view.turns.findLast(t=>t.kind==='mail'&&t.desk==='sales')
  const pending=live&&sendRev===view.rev?live:undefined
  const doc=view.turns.findLast(t=>t.kind!=='answer')
  const disabled=!!operation
  const modelMissing=engine.state==='missing'
  const hasIssue=modelMissing||engine.state==='error'
  const warming=engine.state==='starting'||engine.state==='cold'
  const max=2000
  const focus=()=>{requestAnimationFrame(()=>{input.current?.focus({preventScroll:true})})}

  useEffect(()=>{
    const startup=new AbortController()
    let poll:number
    async function status(begin=false){
      try{
        const result=await call(begin?'start':'status',sessionRev,startup.signal,begin?{}:undefined)
        const value:Engine=await result.json()
        if(startup.signal.aborted)return
        setEngine(value)
        poll=window.setTimeout(()=>void status(),['starting','generating'].includes(value.state)?1300:11000)
      }catch{
        if(!startup.signal.aborted)poll=window.setTimeout(()=>void status(),4500)
      }
    }
    void status(true)
    return ()=>{clearTimeout(poll);startup.abort()}
  },[sessionRev,retry])
  useEffect(()=>()=>{active.current?.abort();active.current=null},[])
  useEffect(()=>{if(data.rev>=view.rev)setOverride(undefined)},[data.rev])
  useEffect(()=>{
    for(const id of edits.current.keys())if(!view.turns.some(t=>t.key===id&&!t.saved))edits.current.delete(id)
  },[view.id,view.rev,view.expired])
  useEffect(()=>{
    if(view.expired||review&&(review.rev!==view.rev||review.id!==view.id))setReview(undefined)
  },[view.expired,view.id,view.rev])
  useLayoutEffect(()=>{
    const el=input.current
    if(el){el.style.height='auto';el.style.height=Math.min(184,el.scrollHeight+1)+'px'}
  },[text,empty])
  useLayoutEffect(()=>{
    const el=list.current
    if(pinned.current&&el)el.scrollTop=el.scrollHeight
  },[live,view.rev,empty,notice])
  const fill=(prompt:string,auto=false)=>{
    if(auto)setSource('auto')
    setText(prompt)
    setNotice('')
    focus()
  }
  const stop=()=>{active.current?.abort()}
  async function send(prompt:string){
    const q=prompt.trim()
    if(!q||q.length>max||active.current||modelMissing)return
    const modified=doc&&!doc.saved?edits.current.get(doc.key)?.trim():undefined
    const edited=doc&&modified&&modified!==doc.output?{key:doc.key,content:modified}:undefined
    const req=new AbortController()
    active.current=req;pinned.current=true
    setOperation('send');setSendRev(view.rev);setNotice('');setText('')
    setLive({text:q,steps:[],refs:[],output:'',title:'',kind:'answer'})
    try{
      const complete=await converse(sessionRev,req.signal,view,q,source,e=>{
        if(req.signal.aborted)return
        setLive(prev=>{
          if(!prev)return prev
          switch(e.type){
            case 'step':return {...prev,steps:[...prev.steps,e.step]}
            case 'refs':return {...prev,refs:e.refs}
            case 'start':return {...prev,title:e.title,kind:e.kind}
            case 'token':return {...prev,output:prev.output+e.text}
            default:return prev
          }
        })
      },edited)
      if(!req.signal.aborted){setOverride(complete);setEngine(complete.engine)}
    }catch(e){
      if(active.current===req){
        setText(t=>t||q)
        setNotice(req.signal.aborted?'已停止生成。已启动的后台核查仍可能完成，未保存私稿。':errMsg(e))
        reload()
      }
    }finally{
      if(active.current===req){active.current=null;setOperation(undefined);setLive(undefined);if(matchMedia('(pointer:fine)').matches)focus()}
    }
  }
  async function change(type:'reset'|'save'){
    if(active.current)return
    const req=new AbortController()
    active.current=req
    setOperation(type);setNotice('');setReset(false);setReview(undefined)
    try{
      const body=type==='save'&&review?
        {id:review.id,rev:review.rev,key:review.turn.key,content:review.content,confirmed:true}:
        {id:view.id,rev:view.rev}
      const result=await call(type,sessionRev,req.signal,body)
      const changed=await result.json() as ChatView
      if(!req.signal.aborted){
        setOverride(changed)
        if(type==='reset'){setText('');setSource('auto');pinned.current=true}
        focus()
      }
    }catch(e){
      if(!req.signal.aborted){setNotice(errMsg(e));reload()}
    }finally{
      if(active.current===req){active.current=null;setOperation(undefined)}
    }
  }
  const composer=<div className="nx-editor">
    {notice&&<div role="alert" className="nx-alert">{notice}<button aria-label="关闭提示" onClick={()=>setNotice('')}><X size={15}/></button></div>}
    {hasIssue&&<div className="nx-alert" role="status">{engine.detail}<button onClick={()=>setRetry(n=>n+1)}><RefreshCw size={14}/>重试</button></div>}
    <form className="nx-box" onSubmit={e=>{e.preventDefault();void send(text)}}>
      <textarea aria-label="给管家发消息" placeholder={empty?'交代一件事，或粘贴一段文字让我帮你改…':'继续追问，或告诉我要改哪里…'}
        ref={input} rows={1} value={text} maxLength={max} onChange={e=>setText(e.target.value)}
        onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}}
        onKeyDown={e=>{
          if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&!composing.current&&e.nativeEvent.keyCode!==229&&!matchMedia('(pointer:coarse)').matches){
            e.preventDefault();void send(text)
          }
        }}/>
      <div className="nx-controls">
        <label className="nx-source" title="限制本轮使用的资料范围">
          {source==='general'?<MessagesSquare size={15}/>:<Database size={15}/>} {sources[source]} <ChevronDown size={13}/>
          <select aria-label="选择资料来源" value={source} onChange={e=>setSource(e.target.value as Source)} disabled={disabled}>
            {Object.entries(sources).map(([id,name])=><option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <div className="nx-right">
          {text.length>max-300?<small>{text.length} / {max}</small>:<small className="nx-shortcut">Shift + Enter 换行</small>}
          {live?<button type="button" onClick={e=>{e.preventDefault();stop()}} className="nx-send nx-stop" aria-label="停止生成" title="停止生成"><Square size={14} fill="currentColor"/></button>:
            <button type="submit" className="nx-send" disabled={disabled||!text.trim()||modelMissing} aria-label="发送消息" title="发送消息"><ArrowUp size={21}/></button>}
        </div>
      </div>
    </form>
  </div>
  return <section className={'nx-chat'+(empty?' nx-empty':'')} aria-label="Nexus 对话">
    <div className="nx-toolbar">
      <div className={'nx-engine '+engine.state} title={engine.model+' · '+engine.detail}>
        <i/><b>Qwen3-4B</b><span>{warming?engine.state==='cold'?'按需加载':engine.detail:hasIssue?'暂不可用':live?'本机处理中':'本机就绪'}</span>
      </div>
      {view.turns.length>0&&<button onClick={()=>setReset(true)} disabled={disabled} className="nx-reset"><SquarePen size={15}/>新对话</button>}
    </div>
    {empty?<div className="nx-welcome">
      <div className="nx-center">
        <div className="nx-hello">{mark(41)}<h1>今天想让我帮你做什么？</h1></div>
        {view.expired&&<p className="nx-expired">引用的资料或授权已更新，旧对话已隐藏。可以按最新资料重新提问。</p>}
        {composer}
        <div className="nx-examples">{suggestions.map(({icon:Icon,prompt,label,title})=>
          <button key={title} onClick={()=>fill(prompt,true)} title="填入输入框，可编辑后发送">
            <span><Icon size={18}/><b>{title}</b><ArrowUpRight size={15}/></span><small>{label}</small>
          </button>)}
        </div>
      </div>
    </div>:<>
      <div className="nx-thread" ref={list} onScroll={e=>{const el=e.currentTarget;pinned.current=el.scrollHeight-el.scrollTop-el.clientHeight<115}}>
        <div className="nx-center">
          {view.turns.map(t=><ChatTurn key={t.key} turn={t} disabled={disabled} canSave={latestMail?.key===t.key}
            onEdit={s=>edits.current.set(t.key,s)} latest={doc?.key===t.key}
            save={(turn,content)=>setReview({turn,content,id:view.id,rev:view.rev})}/>)}
          {pending&&<ChatTurn turn={pending} key="active" disabled canSave={false} save={()=>{}}/>}
          {!live&&last&&<div className="nx-prompts">{followUps(last).map(q=><button key={q} disabled={disabled} onClick={()=>fill(q)}>{q}</button>)}</div>}
        </div>
      </div>
      <div className="nx-dock"><div className="nx-center">{composer}</div></div>
    </>}
    <p className="nx-foot"><ShieldCheck size={14}/><span>本机合成资料{actor==='director'?' · 跟进可推进演示时钟':''} · 确认才存私稿，不外发</span></p>
    {reset&&<Confirm title="开始新对话？" copy="将清空当前身份的对话记录。已保存的客户私稿和各工作台进度会保留。" ok="清空并开始" onConfirm={()=>void change('reset')} close={()=>setReset(false)}/>}
    {review&&!view.expired&&review.id===view.id&&review.rev===view.rev&&<Overlay title={review.turn.proposal?.replaces?'更新客户跟进里的私稿？':'保存到客户跟进？'} close={()=>setReview(undefined)} sub="远川设备 · 林岚的私有草稿箱">
      <p className="confirm-text">{review.turn.proposal?.replaces?'确认后将用以下内容更新现有私稿，并重新标记为待复核。':'确认后以下内容会成为待复核的私稿。'}不会发送给客户。</p>
      <div className="nx-preview">{review.content}</div>
      <div className="actions-row end"><button className="btn" onClick={()=>setReview(undefined)}>返回修改</button><button className="btn primary" onClick={()=>void change('save')}>确认保存私稿</button></div>
    </Overlay>}
  </section>
}
