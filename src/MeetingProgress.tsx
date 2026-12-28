import {useEffect,useState} from 'react'
import {ArrowUpRight,ClipboardCheck,RefreshCw,UsersRound} from 'lucide-react'
import {people} from '../shared/flows.ts'
import type {MeetingProgressItem as Item,MeetingProgressView as View,MeetingTicket} from '../shared/meeting-progress.ts'
import {meetingRequest} from './meeting-audio.ts'
import {RecoveryNotice} from './RecoveryNotice.tsx'
import {reviewLink} from './review-link.ts'
import {Overlay} from './ui.tsx'
import {workspaceOwner} from './workspace-intent.ts'
import './meeting-progress.css'

const stamp=(at:string)=>new Date(at).toLocaleString('zh-CN',{hour12:false,dateStyle:'short',timeStyle:'short'})
const stages:Record<Item['state'],string>={
  checking:'正在复查',scheduled:'已安排提醒',tracking:'按周期跟进',due:'已到点，待核查',
  reviewed:'已到点复查，待凭证',failed:'复查失败',paused:'本岗已暂停',closed:'已登记凭证并办结'
}
const responses:Record<MeetingTicket['status'],string>={
  pending:'已发起，尚未接单',accepted:'已接单，待答复',declined:'已拒绝',answered:'已答复',sealed:'对方已收回答复'
}
const priority:Record<Item['state'],number>={failed:0,reviewed:1,due:1,checking:2,scheduled:3,tracking:4,paused:5,closed:6}
function compare(a:Item,b:Item){
  return priority[a.state]-priority[b.state]||(a.reviewAt&&b.reviewAt?a.reviewAt.localeCompare(b.reviewAt):0)||
    b.createdAt.localeCompare(a.createdAt)
}

// Only mount while the user has this panel open. Throw away the whole view
// on hide, an identity change, a failed request or the earliest ticket expiry.
function useReceipts(sessionRev:number){
  const [data,set]=useState<View>()
  const [error,warn]=useState('')
  const [retry,reload]=useState(0)
  useEffect(()=>{
    const owner=workspaceOwner()
    let request:AbortController|undefined
    let poll:number|undefined,expiry:number|undefined
    function clear(){
      request?.abort()
      clearTimeout(poll)
      clearTimeout(expiry)
    }
    function resume(){
      clear();set(undefined)
      if(!document.hidden)void load()
    }
    async function load(){
      if(document.hidden||workspaceOwner()!==owner)return
      const started=performance.now(),ctrl=new AbortController()
      request=ctrl
      const current=()=>!ctrl.signal.aborted&&workspaceOwner()===owner&&!document.hidden
      try{
        const result=await meetingRequest<View>(sessionRev,'meetings/progress',undefined,ctrl.signal,7000)
        if(!current())return
        // Use server time, conservatively counting the entire network round
        // trip. A slow response must not restore an already expired ticket.
        const now=Date.parse(result.now)+(performance.now()-started)
        let first=Infinity
        for(const item of result.rows){
          const visible=item.tickets.filter(t=>Date.parse(t.expires)>now)
          if(!visible.length&&item.tickets.length)item.ended=true
          item.tickets=visible
          for(const ticket of visible)first=Math.min(first,Date.parse(ticket.expires))
        }
        clearTimeout(expiry)
        if(Number.isFinite(first))expiry=window.setTimeout(resume,Math.max(0,first-now))
        warn('');set(result)
        poll=window.setTimeout(load,4000)
      }catch(e){
        if(!current())return
        clearTimeout(expiry)
        set(undefined)
        const code=(e as {status?:number}).status
        warn(code&&[401,403,404,409].includes(code)?'本岗权限已变化，进度已隐藏。请核对身份。':'暂时无法确认进度，已隐藏上次结果。请重试。')
      }
    }
    resume()
    document.addEventListener('visibilitychange',resume)
    return ()=>{clear();document.removeEventListener('visibilitychange',resume)}
  },[sessionRev,retry])
  return {data,error,refresh:()=>{set(undefined);warn('');reload(i=>i+1)}}
}

function Receipt({row,team}:{row:Item;team:boolean}){
  const id=encodeURIComponent(row.id)
  const active=row.state!=='closed'&&row.state!=='paused'
  const sent=row.tickets.length>0
  return <article className="mprog-card" data-state={row.state}>
    <div className="meet-line">
      <h3>{row.title}</h3>
      <b>{stages[row.state]}</b>
    </div>
    <div className="mprog-times">
      <span>登记 {stamp(row.createdAt)}</span>
      {row.closedAt?<span>办结 {stamp(row.closedAt)}</span>:row.reviewAt&&
        <span>{active?'约定核查':'暂停前约定'} {stamp(row.reviewAt)}</span>}
    </div>
    {row.recovery&&<RecoveryNotice job={row.recovery}/>}
    <div className="mprog-actions">
      <a className="text-button" href={'#/live?job='+id}>{active&&row.state!=='checking'&&row.state!=='failed'?'查看职责与登记凭证':'查看原职责'}<ArrowUpRight size={14}/></a>
      {row.checkedAt&&<a className="text-button" href={reviewLink({area:'live',id:row.id,at:row.checkedAt})}>查看到点复查记录<ArrowUpRight size={14}/></a>}
    </div>
    <div className="mprog-tickets">
      {sent?row.tickets.map(ticket=><div key={ticket.id} className="meet-line">
        <span>{people[ticket.recipient][team?1:0]} · {responses[ticket.status]}<small>工单有效至 {stamp(ticket.expires)}</small></span>
        <a className="text-button" href={'#/handoff?ticket='+encodeURIComponent(ticket.id)}>查看协作工单<ArrowUpRight size={14}/></a>
      </div>):<div className="meet-line">
        <span>{row.ended?'暂无有效协作工单':'未发起正式协作'}</span>
        {active&&<a className="text-button" href={'#/handoff?job='+id}>请其他岗位核查<ArrowUpRight size={14}/></a>}
      </div>}
    </div>
  </article>
}

export default function MeetingProgress({sessionRev,job,close}:{sessionRev:number;job:string;close:()=>void}){
  const {data,error,refresh}=useReceipts(sessionRev)
  const [focus,filter]=useState(job)
  const [limit,extend]=useState(8)
  const rows=(data?.rows??[]).filter(item=>!focus||item.id===focus).sort(compare)
  return <Overlay title="会后进度" sub="本岗已登记的会议职责 · 本机时间" close={close} wide>
    <div className="mprog">
      <div className="meet-line">
        {focus?<button className="text-button" onClick={()=>filter('')}>查看本岗全部事项</button>:
          <strong><ClipboardCheck size={16}/>本岗跟进{data?' · '+rows.length+' 项':''}</strong>}
        <button className="text-button" disabled={!data&&!error} onClick={refresh}><RefreshCw size={14}/>刷新进度</button>
      </div>
      {error?<p className="meet-warning" role="alert">{error}</p>:!data?<p role="status">正在核对本岗权限和进度…</p>:<>
        <small>受邀参会不会自动接单。跨岗核查需另选岗位并确认披露内容。收到答复后仍需核实凭证。</small>
        {!data.team&&<small>当前是本机演练。切换到接收岗位即可处理模拟工单。</small>}
        {!rows.length&&<p className="mprog-empty">{focus?'这项职责已变更或不再可见。请核对当前岗位。':
          '暂无已登记的会后事项。在纪要中核对跟进，确认职责草稿并点击「开始调查」后即可在这里查看。'}</p>}
        {rows.slice(0,limit).map(row=><Receipt key={row.id} row={row} team={data.team}/>)}
        {rows.length>limit&&<button className="btn" onClick={()=>extend(n=>n+8)}>显示更多（剩余 {rows.length-limit} 项）</button>}
        <div className="meet-line mprog-inbox">
          <small>仅显示有效工单。收到的核查含其他业务事项。</small>
          <a className="text-button" href="#/handoff"><UsersRound size={15}/>岗位协作{data.incoming?' · '+data.incoming+' 项待处理':''}</a>
        </div>
      </>}
    </div>
  </Overlay>
}
