import {useLayoutEffect,useRef} from 'react'
import {ArrowRight,FileCheck2,LockKeyhole,MessagesSquare,Send} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import type {HandoffCommand,HandoffState,Ticket} from '../shared/handoff.ts'

export type SendCommand=(command:HandoffCommand)=>Promise<HandoffState|undefined>
export const role=(a:Actor,team:boolean)=>team?people[a][1]:people[a].join(' · ')
export const time=(s:string|number)=>new Date(s).toLocaleString('zh-CN',{
  month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false
})
export const confirmBy=(ticket:Ticket)=>Date.parse(ticket.updated)+10*60*1000

export function Guide(){
  return <ol className="ho-guide" aria-label="核查流程">
    <li><Send size={17}/><div><b>你选定要发的内容</b><p>关联调查，选接收岗位，预览后再发送。</p></div></li>
    <li><MessagesSquare size={18}/><div><b>对方在本岗核实</b><p>对方可用自己的资料调查，只回传获准的意见。</p></div></li>
    <li><FileCheck2 size={18}/><div><b>你核对答复</b><p>在「我发起的」看答复和本岗复核建议，再决定下一步。</p></div></li>
  </ol>
}

export function GettingStarted({invite,compact=false}:{invite:boolean;compact?:boolean}){
  return <div className={'ho-intro'+(compact?' ho-compact':'')}>
    <div>
      <h2>请其他岗位核实一件事</h2>
      <p>从一项调查开始。对方能看到你的问题和你选的摘录，原职责和调查底稿留在本岗。</p>
      <a className="btn primary" href="#/live">前往主动调查 <ArrowRight size={16}/></a>
      <small>开始调查后，点「请其他岗位核查」返回。</small>
      {invite&&<p className="ho-invite">还没有可接收的岗位。请管理员在<a href="#/team">成员与设备</a>邀请同事。</p>}
    </div>
    {!compact&&<Guide/>}
  </div>
}

// Render exactly the text on the preview ticket supplied by the server.
// Never derive a disclosure from a private job, its notes, or its suggestions.
export function Disclosure({ticket,team,reply}:{ticket:Ticket;team:boolean;reply?:string}){
  const preview=useRef<HTMLElement>(null)
  const answering=reply!==undefined
  useLayoutEffect(()=>{
    const node=preview.current
    node?.focus({preventScroll:true})
    node?.scrollIntoView({block:'nearest'})
  },[])
  return <section ref={preview} tabIndex={-1} className="ho-preview"
    aria-label={answering?'发起岗位可见范围':'接收岗位可见范围'}>
    <div className="ho-path">
      <strong>{role(answering?ticket.recipient:ticket.sender,team)}</strong>
      <ArrowRight size={16} aria-label="发给"/>
      <strong>{role(answering?ticket.sender:ticket.recipient,team)}</strong>
    </div>
    <dl>
      <dt>{answering?'回传意见':'核查问题'}</dt><dd>{answering?reply.trim():ticket.question}</dd>
      {!answering&&<><dt>获准摘录</dt><dd>{ticket.excerpt||'未附摘录'}</dd></>}
      <dt>双方可见的工单信息</dt>
      <dd className="ho-facts">岗位、工单号、状态和时间<br/><time dateTime={ticket.expires}>{time(ticket.expires)} 到期</time></dd>
    </dl>
    <div className="ho-private"><LockKeyhole size={15}/>
      <span>{answering?'你的调查底稿和过程留在本岗。':'原职责、未摘录的资料和复核建议留在本岗。'}</span>
    </div>
  </section>
}
