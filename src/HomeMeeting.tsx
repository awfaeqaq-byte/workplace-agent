import {useMemo,useState,type MouseEvent} from 'react'
import type {Actor} from '../shared/flows.ts'
import {MeetingGuests,useMeetingGuests} from './MeetingGuests.tsx'
import {MeetingDesk} from './MeetingDesk.tsx'
import {chatMeeting} from './meeting-intent.ts'
import type {MeetingLeaveRef} from './meeting-leave.tsx'
import {HomeWatch} from './HomeWatch.tsx'
import {Overlay} from './ui.tsx'
import './home-meeting.css'

type Props={
  actor:Actor;sessionRev:number;goal:string;invitation?:string;leaveRef?:MeetingLeaveRef
  onClose:()=>void;onUpdate:()=>void;onAsk:(text:string)=>void
}
type Review={id:string;goal:string;jobId?:string;meeting?:{notes:string;reviewAt?:string}}

function Invitation({id,sessionRev,onDraft}:{id:string;sessionRev:number;onDraft:(goal:string,notes:string)=>void}){
  const state=useMeetingGuests(sessionRev,undefined,id)
  const {view,error,message}=state
  return <>
    {!view&&!error&&<p role="status">正在核对本设备的邀请权限…</p>}
    {view&&!view.incoming.length&&!error&&!message&&<p role="status">本次邀请已失效或不在本设备的授权范围内。</p>}
    <MeetingGuests state={state} sessionRev={sessionRev} onDraft={onDraft}/>
  </>
}

// Keep links and speech permissions in the original meeting controls. Only
// the approved, scoped quote reaches a follow-up, never a chat model prompt.
export function HomeMeeting({actor,sessionRev,goal,invitation,leaveRef,onUpdate,onAsk}:Props){
  const entry=useMemo(()=>chatMeeting(goal,'auto',false),[goal])
  const [review,setReview]=useState<Review>()
  const [refresh,change]=useState(0)
  const updated=()=>{change(n=>n+1);onUpdate()}
  function draft(goal:string,notes:string,reviewAt?:string){
    setReview({id:crypto.randomUUID(),goal,meeting:notes?{notes,reviewAt}:undefined})
  }
  function viewJob(event:MouseEvent<HTMLDivElement>){
    if(event.defaultPrevented||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return
    const link=event.target instanceof Element&&event.target.closest<HTMLAnchorElement>('a[href^="#/"]')
    if(!link)return
    const id=/^#\/live\?job=([a-f\d-]{36})$/i.exec(link.hash)?.[1]
    if(id){
      event.preventDefault()
      setReview({id,goal:'',jobId:id})
    }else{
      // Advanced cross-role work stays separate; preserve this conversation.
      link.target='_blank'
      link.rel='noopener noreferrer'
    }
  }
  if(!entry&&!invitation)return <p role="status">请用「参加会议」或「整理会议纪要」打开会议工具。不要在对话里输入入会口令。</p>
  return <>
    <div className="hm-panel" onClickCapture={viewJob}>
      {invitation?<Invitation key={invitation} id={invitation} sessionRev={sessionRev} onDraft={draft}/>:
        entry&&<MeetingDesk actor={actor} sessionRev={sessionRev} onDraft={draft}
          inline={{entry,refresh,onUpdate,leaveRef}}/>}
    </div>
    {review&&<Overlay title={review.jobId?'会后跟进':'核对跟进计划'} close={()=>setReview(undefined)} wide>
      <HomeWatch key={review.id} actor={actor} sessionRev={sessionRev} goal={review.goal}
        jobId={review.jobId} meeting={review.meeting} onClose={()=>setReview(undefined)} onUpdate={updated}
        onAsk={text=>{setReview(undefined);onAsk(text)}}/>
    </Overlay>}
  </>
}
