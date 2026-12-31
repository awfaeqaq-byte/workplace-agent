import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowRight,ChevronRight,Lightbulb,LockKeyhole,Send} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import {appendQuestion,handoffQuestions,type HandoffState,type Ticket} from '../shared/handoff.ts'
import {confirmBy,Disclosure,role,time,type SendCommand} from './HandoffScope.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Props={state:HandoffState;busy:boolean;initialJob:string;send:SendCommand;questionOnly?:boolean}
type Preview={ticket:Ticket;revision:number}

export function HandoffCompose({state,busy,initialJob,send,questionOnly=false}:Props){
  const {jobs,recipients,team}=state
  const [job,setJob]=useState(initialJob)
  const [recipient,setRecipient]=useState<Actor|''>('')
  const [question,setQuestion]=useState('')
  const [excerpt,setExcerpt]=useState('')
  const [offer,setOffer]=useState('')
  const [hours,setHours]=useState(24)
  const [preview,setPreview]=useState<Preview>()
  const [notice,setNotice]=useState('')
  const questionBox=useRef<HTMLTextAreaElement>(null)
  const returnToQuestion=useRef(false)
  const selected=jobs.find(j=>j.id===job)
  const available=!!recipient&&recipients.includes(recipient)
  const card=!questionOnly&&available?state.offers?.find(o=>o.owner===recipient&&Date.parse(o.expires)>Date.now()):undefined
  const suggestions=selected&&available?handoffQuestions(selected.topics??[],recipient).filter(text=>!question.includes(text)):[]
  const showing=preview&&selected?.rev===preview.revision&&recipient===preview.ticket.recipient&&available&&
    confirmBy(preview.ticket)>Date.now()?preview.ticket:undefined

  const clearText=(message:string)=>{
    setQuestion('');setExcerpt('');setPreview(undefined);setOffer('')
    setNotice(message)
  }
  // Restore focus when the field remounts, before a fast next Tab or text
  // insertion. A delayed animation frame can undo the user's next choice.
  useLayoutEffect(()=>{
    if(!preview&&returnToQuestion.current){
      returnToQuestion.current=false
      questionBox.current?.focus()
    }
  },[preview])
  useEffect(()=>{
    if(job&&!selected){
      setJob('')
      clearText('暂时无法使用这项职责，请重新选择。')
    }else if(recipient&&!available){
      setRecipient('')
      clearText('接收岗位已没有有效设备，请重新选择并核对内容。')
    }else if(preview&&selected?.rev!==preview.revision){
      clearText('职责已更新，先核对最新资料，再重新填写。')
    }
  },[job,selected?.rev,recipient,available,preview])
  useEffect(()=>{
    if(offer&&offer!==card?.id)clearText('该授权已失效。可重新填写问题，请对方人工答复。')
  },[offer,card?.id])
  useEffect(()=>{
    if(!preview)return
    const timer=setTimeout(()=>{
      setPreview(undefined)
      setNotice('预览已超过 10 分钟，请重新核对后再预览。')
    },Math.max(0,confirmBy(preview.ticket)-Date.now()))
    return ()=>clearTimeout(timer)
  },[preview])
  async function prepare(){
    if(!selected||!available||question.trim().length<2)return
    const result=await send({op:'preview',job:selected.id,revision:selected.rev,question,excerpt,recipient,hours,offer:offer||undefined})
    if(result?.preview){
      setPreview({ticket:result.preview,revision:selected.rev})
      setNotice('')
    }
  }
  async function confirm(ticket:Ticket){
    if(confirmBy(ticket)<=Date.now())return
    const result=await send({op:'send',id:ticket.id,rev:ticket.rev,confirmed:true})
    if(result){
      clearText('')
      setRecipient('')
    }
  }
  return <section className="panel live-form ho-compose" aria-label="发起核查">
    <div className="ho-line"><h2><Send size={17}/>{showing?'确认对方可见的内容':'发起核查'}</h2>
      <span>{showing?'预览 · 尚未发送':'填写问题'}</span>
    </div>
    {notice&&<p className="ho-hint" role="status">{notice}</p>}
    {showing?<fieldset disabled={busy}>
      <Disclosure team={team} ticket={showing}/>
      {showing.automatic&&<small>由对方管家按授权答复一次。若授权失效，工单将转为人工核查。</small>}
      <small>请在 {time(confirmBy(showing))} 前确认。{team?'接收岗位的授权设备均可查看。':'这是本机演练。切换到接收岗位即可查看。'}</small>
      <div className="ho-tools">
        <button className="btn primary" onClick={()=>void confirm(showing)}>确认发送</button>
        <button className="btn" onClick={()=>{returnToQuestion.current=true;setPreview(undefined)}}>返回修改</button>
      </div>
    </fieldset>:<fieldset disabled={busy}>
      {questionOnly?<div className="ho-scope-job"><small>仅本人可见的关联调查</small><p>{selected?.goal}</p></div>:
      <label className="live-field">关联我的职责
        <NexusSelect value={selected?.id||''} onChange={e=>{
          if(job)clearText(question||excerpt?'已更换职责，原问题和摘录已清除。':'')
          setJob(e.target.value)
        }}>
          <NexusOption value="">选择一项职责</NexusOption>
          {jobs.map(j=><NexusOption key={j.id} value={j.id}>{j.goal}</NexusOption>)}
        </NexusSelect>
      </label>}
      <div className="ho-fields">
        <label className="live-field">接收岗位<NexusSelect aria-label="接收岗位" value={recipient} disabled={!recipients.length} onChange={e=>{
          if(recipient)clearText(question||excerpt?'已更换接收岗位，原问题和摘录已清除。':'')
          setRecipient(e.target.value as Actor|'')
        }}>
          <NexusOption value="">{recipients.length?'请选择':'暂无可接收岗位'}</NexusOption>
          {recipients.map(a=><NexusOption key={a} value={a}>{role(a,team)}</NexusOption>)}
        </NexusSelect></label>
        <label className="live-field">有效期<NexusSelect value={hours} onChange={e=>setHours(Number(e.target.value))}>
          {[1,8,24,72,168].map(h=><NexusOption key={h} value={h}>{h<24?h+' 小时':h/24+' 天'}</NexusOption>)}
        </NexusSelect></label>
      </div>
      {team&&!recipients.length&&<p className="ho-invite">请管理员在<a href="#/team">成员与设备</a>邀请同事。对方加入并有有效设备后，就能选择岗位。</p>}
      {card&&<div className="ho-suggestions">
        <small><Lightbulb size={15}/>对方管家可答 · {time(card.expires)} 前有效</small>
        {offer?<><p>{card.question}</p><button onClick={()=>clearText('')}>改为人工核查</button></>:
          <button disabled={!!question||!!excerpt} onClick={()=>{setOffer(card.id);setQuestion(card.question);setNotice('')}}>{card.question}<ChevronRight size={15}/></button>}
        {!offer&&(question||excerpt)&&<small>清空问题与摘录后可选择自动答复。</small>}
      </div>}
      {!offer&&<>
      {suggestions.length>0&&<div className="ho-suggestions" role="group" aria-label="核查问题建议">
        <small><Lightbulb size={15}/>{question?'可追加的问句':'可选问句'} · 不带入原文</small>
        {suggestions.map(text=><button key={text} type="button" disabled={appendQuestion(question,text)===question}
          onClick={()=>{
            setNotice('')
            setQuestion(current=>appendQuestion(current,text))
            questionBox.current?.focus()
          }}>{text}<ChevronRight size={15}/></button>)}
        {suggestions.some(text=>appendQuestion(question,text)===question)&&
          <small>追加后会超过 260 字，请先精简问题。</small>}
      </div>}
      <label className="live-field"><span className="ho-line">要请对方核实什么？<span aria-hidden="true">{question.length} / 260</span></span>
        <textarea ref={questionBox} rows={3} maxLength={260} value={question} onChange={e=>{setQuestion(e.target.value);setNotice('')}}
          aria-label="要请对方核实什么？" placeholder="只写核查目的和必需的业务信息。"/>
      </label>
      {questionOnly?<p className="ho-private"><LockKeyhole size={15}/>只提交问题与工单信息。不会自动附上原表、报告或模型的回答。请核对问题中有无敏感内容。</p>:<>
      <label className="live-field"><span className="ho-line">获准摘录 · 可选<span aria-hidden="true">{excerpt.length} / 160</span></span>
        <textarea rows={2} maxLength={160} value={excerpt} onChange={e=>{setExcerpt(e.target.value);setNotice('')}}
          placeholder="可粘贴本机资料或最近一轮原文中的一句话。"/>
      </label>
      <p className="ho-private"><LockKeyhole size={15}/>只发送问题、摘录和工单信息。更换职责或接收岗位会清空文字。</p></>}
      </>}
      <button className="btn primary" disabled={!selected||!available||question.trim().length<2} onClick={()=>void prepare()}>
        预览对方可见内容 <ArrowRight size={15}/>
      </button>
    </fieldset>}
  </section>
}
