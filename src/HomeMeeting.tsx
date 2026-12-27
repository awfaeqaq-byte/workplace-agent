import {useMemo,useState,type MouseEvent} from 'react'
import type {Actor} from '../shared/flows.ts'
import {MeetingDesk} from './MeetingDesk.tsx'
import {chatMeeting} from './meeting-intent.ts'
import type {MeetingLeaveRef} from './meeting-leave.tsx'
import {HomeWatch} from './HomeWatch.tsx'
import {Overlay} from './ui.tsx'
import './home-meeting.css'

type Props={
  actor:Actor;sessionRev:number;goal:string;leaveRef?:MeetingLeaveRef
  onClose:()=>void;onUpdate:()=>void;onAsk:(text:string)=>void
}
type Review={id:string;goal:string;jobId?:string;meeting?:{notes:string;reviewAt?:string}}

// Keep links and speech permissions in the original meeting controls. Only
// the approved, scoped quote reaches a follow-up, never a chat model prompt.
export function HomeMeeting({actor,sessionRev,goal,leaveRef,onUpdate,onAsk}:Props){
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
  if(!entry)return <p role="status">请用「参加会议」或「整理会议纪要」打开会议工具。不要在对话里输入入会口令。</p>
  return <>
    <div className="hm-panel" onClickCapture={viewJob}>
      <MeetingDesk actor={actor} sessionRev={sessionRev} onDraft={draft}
        inline={{entry,refresh,onUpdate,leaveRef}}/>
    </div>
    {review&&<Overlay title={review.jobId?'会后跟进':'核对跟进计划'} close={()=>setReview(undefined)} wide>
      <HomeWatch key={review.id} actor={actor} sessionRev={sessionRev} goal={review.goal}
        jobId={review.jobId} meeting={review.meeting} onClose={()=>setReview(undefined)} onUpdate={updated}
        onAsk={text=>{setReview(undefined);onAsk(text)}}/>
    </Overlay>}
  </>
}
