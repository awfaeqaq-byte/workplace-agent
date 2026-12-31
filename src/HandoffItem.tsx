import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowRight,Clock3,LockKeyhole} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import {handoffLabels,type HandoffState,type Ticket} from '../shared/handoff.ts'
import {HandoffReview} from './HandoffReview.tsx'
import {Disclosure,role,time,type SendCommand} from './HandoffScope.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Props={
  item:Ticket;actor:Actor;state:HandoffState;send:SendCommand;busy:boolean;selected:boolean
  reply:string;setReply:(value:string)=>void;onDraft?:(goal:string,notes:string)=>void
}

const decisions={
  decline:['拒绝核查','拒绝后无法再答复这张工单，未发送的意见也会清除。','确认拒绝'],
  withdraw:['撤回委托','撤回后，工单正文、答复和复核建议会清除。对方此前另存的内容无法收回。','确认撤回'],
  retract:['收回答复','移除答复和复核建议后，原问题仍可见，无法再次答复。对方此前另存的内容无法收回。','确认收回'],
  draft:['生成私有调查草稿','离开这张工单会清空未发送的意见。确认要去主动调查吗？','前往私有调查']
} as const
type Decision=keyof typeof decisions

function NextStep({ticket:t,inbound}:{ticket:Ticket;inbound:boolean}){
  const hints={
    pending:inbound?'先受理，再填写可回传的意见。无需先创建自己的职责。':'已发给对方。受理后，这里会显示核查进度。',
    accepted:inbound?'':'对方正在核查。答复后可在这里查看意见和本岗复核结果。',
    answered:inbound?'发起岗位已可查阅你的意见。你的底稿未随答复发送。':'',
    declined:inbound?'你已拒绝这次核查。':'对方已拒绝核查。可以调整问题后重新发起。',
    sealed:inbound?'已移除答复。需要补充意见时，请对方重新发起。':'对方已收回答复。若仍需核实，请重新发起。',
    preview:'',withdrawn:''
  }
  return hints[t.status]?<p className="live-fine">{hints[t.status]}</p>:null
}

export function HandoffItem({item:t,actor,state,send,busy,onDraft,selected,reply,setReply}:Props){
  const {jobs,team,recipients}=state
  const [personal,setPersonal]=useState('')
  const [preview,setPreview]=useState(false)
  const [decision,setDecision]=useState<Decision>()
  const target=useRef<HTMLElement>(null)
  const replyBox=useRef<HTMLTextAreaElement>(null)
  const cancel=useRef<HTMLButtonElement>(null)
  const action=useRef<HTMLButtonElement>(null)
  const startDraft=useRef<HTMLButtonElement>(null)
  const returnFocus=useRef<'reply'|'draft'|'action'|undefined>(undefined)
  const inbound=actor===t.recipient
  const other=inbound?t.sender:t.recipient
  const available=recipients.includes(other)
  const source=!inbound&&t.job?jobs.find(j=>j.id===t.job):undefined
  const pending=t.status==='pending',accepted=t.status==='accepted'
  const stamp={id:t.id,rev:t.rev}

  useLayoutEffect(()=>{
    if(!selected)return
    const field=replyBox.current??target.current
    field?.focus({preventScroll:true})
    field?.scrollIntoView({block:'nearest'})
  },[selected])
  useLayoutEffect(()=>{
    if(decision)cancel.current?.focus()
    else if(returnFocus.current){
      const field=returnFocus.current==='reply'?replyBox:returnFocus.current==='draft'?startDraft:action
      returnFocus.current=undefined
      field.current?.focus()
    }
  },[decision,preview])
  useEffect(()=>{
    if(!available)setPreview(false)
    if(personal&&!jobs.some(j=>j.id===personal&&j.hasNotes))setPersonal('')
  },[available,jobs,personal])

  const draft=async()=>{
    const result=await send({...stamp,op:'draft',personalJob:personal||undefined})
    if(result?.draft)onDraft?.(result.draft.goal,result.draft.notes)
  }
  const risky:Decision|undefined=!inbound?t.status==='withdrawn'?undefined:'withdraw':
    pending||accepted?'decline':t.status==='answered'?'retract':undefined
  const cancelDecision=()=>{
    returnFocus.current=decision==='draft'?'draft':'action'
    setDecision(undefined)
  }
  return <article className="ho-item" tabIndex={-1} ref={target} aria-current={selected||undefined}>
    <div className="live-line">
      <strong>{inbound?'来自':'发往'} {role(other,team)}</strong>
      <span className={'ho-tag '+t.status}>{t.automatic?(t.reply?'管家已自动答复':'等待管家答复'):handoffLabels[t.status]}</span>
    </div>
    {source&&<div className="ho-private"><LockKeyhole size={14}/><span>本岗职责 · {source.goal}</span></div>}
    <p className="ho-question">{t.question||'你已撤回本次委托，对方无法继续查阅。'}</p>
    {t.excerpt&&<blockquote><b>获准摘录</b>{t.excerpt}</blockquote>}
    {t.reply&&<blockquote className="ho-answer"><b>{inbound?'我的答复':role(other,team)+' 的答复'}{t.automatic?' · 已使用一次授权':''}</b>{t.reply}</blockquote>}
    {!inbound&&t.reply&&<HandoffReview review={t.review} job={t.job}/>}
    <small className="ho-meta">
      <span>#{t.id.slice(0,8)}</span>
      <time dateTime={t.updated}>{time(t.updated)} 更新</time>
      <time dateTime={t.expires}><Clock3 size={13}/>{time(t.expires)} 到期</time>
    </small>
    {!available&&(accepted||pending)?<p className="ho-hint">
      {inbound?'发起岗位暂无有效设备，恢复后请重新预览并答复。':'接收岗位暂无有效设备。可撤回委托，或等待对方在到期前恢复授权。'}
    </p>:t.automatic&&pending?<p className="live-fine">管家正在核对授权。人工受理后将停止自动答复。</p>:<NextStep ticket={t} inbound={inbound}/>}
    <fieldset disabled={busy}>
      {inbound&&accepted&&(preview&&available?<Disclosure ticket={t} team={team} reply={reply}/>:<>
        <label className="live-field"><span className="ho-line">可披露的核查意见<span aria-hidden="true">{reply.length} / 500</span></span>
          <textarea ref={replyBox} rows={3} value={reply} onChange={e=>setReply(e.target.value)} maxLength={500}
            placeholder="只写可以回传的结论，不要附内部底稿。"/>
        </label>
        <small>预览并确认后才会发给 {role(other,team)}。离开页面或撤回受理会清空未发送的意见。</small>
      </>)}
      {decision?<div className="ho-decision" role="group" aria-label={decisions[decision][0]}
        onKeyDown={e=>{if(e.key==='Escape'&&!busy)cancelDecision()}}>
        <p>{decisions[decision][1]}</p>
        <div className="ho-tools">
          <button ref={cancel} className="btn" onClick={cancelDecision}>取消</button>
          <button className="btn live-danger" onClick={()=>decision==='draft'?void draft():void send({...stamp,op:decision})}>{decisions[decision][2]}</button>
        </div>
      </div>:<div className="ho-tools">
        {!inbound&&t.job&&<a className="btn" href={'#/live?job='+encodeURIComponent(t.job)}>回到原职责 <ArrowRight size={14}/></a>}
        {inbound&&pending&&<button className="btn primary" onClick={()=>void send({...stamp,op:'accept'})}>受理核查</button>}
        {inbound&&accepted&&(preview&&available?<><button className="btn primary"
          onClick={()=>void send({...stamp,op:'reply',confirmed:true,reply})}>确认答复</button>
          <button className="btn" onClick={()=>{returnFocus.current='reply';setPreview(false)}}>返回修改</button></>:<>
          <button className="btn primary" disabled={!available||reply.trim().length<2} onClick={()=>setPreview(true)}>预览答复</button>
          <button className="btn" onClick={()=>void send({...stamp,op:'release'})}>撤回受理</button></>)}
        {risky&&!preview&&<button className="text-button ho-danger" ref={action} onClick={()=>setDecision(risky)}>{decisions[risky][0]}</button>}
      </div>}
      {inbound&&accepted&&!decision&&!preview&&onDraft&&<div className="ho-draft">
        <div className="ho-private"><LockKeyhole size={15}/><span>需要先调查？可带入问题和本岗资料，调查过程仅本岗可见。</span></div>
        <div className="ho-tools">
          <NexusSelect aria-label="选择本岗位资料" value={personal} onChange={e=>setPersonal(e.target.value)}>
            <NexusOption value="">新建时再添加材料</NexusOption>
            {jobs.filter(j=>j.hasNotes).map(j=><NexusOption key={j.id} value={j.id}>{j.goal}</NexusOption>)}
          </NexusSelect>
          <button className="btn" ref={startDraft} onClick={()=>reply.trim()?setDecision('draft'):void draft()}>生成私有调查草稿</button>
        </div>
      </div>}
    </fieldset>
  </article>
}
