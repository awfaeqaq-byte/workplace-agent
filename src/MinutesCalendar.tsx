import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {CalendarPlus,Download} from 'lucide-react'
import {calendarFile,calendarTitle,calendarUid,localCalendarTime,type CalendarTarget} from './meeting-calendar.ts'

export type CalendarPreview=ReturnType<typeof localCalendarTime>&{target:CalendarTarget;requested?:boolean}
export type CalendarAction={target:CalendarTarget;preview?:CalendarPreview}

// A local file only. Never launch webcal:, an OS calendar, or an invitation.
export function downloadCalendar(owner:object,target:CalendarTarget){
  const content=calendarFile(target.at,calendarUid(owner,target))
  const link=document.createElement('a')
  link.download=calendarTitle+'.ics'
  link.href=URL.createObjectURL(new Blob([content],{type:'text/calendar;charset=utf-8'}))
  try{
    document.body.append(link)
    link.click()
  }finally{
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(link.href),1500)
  }
}

type Props={target:CalendarTarget;preview?:CalendarPreview;busy:boolean;check:(action:CalendarAction)=>void;cancel:()=>void}
export default function MinutesCalendar({target,preview,busy,check,cancel}:Props){
  const [expired,expire]=useState(false)
  const panel=useRef<HTMLDivElement>(null)
  const button=useRef<HTMLButtonElement>(null)
  const restore=useRef(false)
  useEffect(()=>{
    let timer:number
    const checkTime=()=>{
      window.clearTimeout(timer)
      const left=Date.parse(target.at)-Date.now()
      if(left<=0)expire(true)
      else timer=window.setTimeout(checkTime,Math.min(left,2_147_000_000))
    }
    checkTime()
    document.addEventListener('visibilitychange',checkTime)
    return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',checkTime)}
  },[target.at])
  useLayoutEffect(()=>{
    if(preview){
      panel.current?.focus({preventScroll:true})
      panel.current?.scrollIntoView({block:'nearest'})
    }else if(restore.current){
      button.current?.focus()
      restore.current=false
    }
  },[preview])
  if(expired)return preview?<small role="status">核查时间已到，快照已失效。请核对原职责。</small>:null
  if(!preview)return <button className="text-button ma-calendar-open" ref={button} disabled={busy}
    onClick={()=>check({target})}><CalendarPlus size={15}/>存到日历</button>
  function close(){restore.current=true;cancel()}
  return <div className="ma-calendar" role="group" aria-label="日历快照" tabIndex={-1} ref={panel}
    onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close()}}}>
    <div className="ma-inline"><CalendarPlus size={16}/><strong>{calendarTitle}</strong><small>单次 · 私人</small></div>
    <div><time dateTime={target.at}>{preview.date}</time> <small>{preview.zone}</small></div>
    <small>本地 .ics 快照只含此标题和核查时间，下载后请自行导入。管家不会联网、同步、发通知或邀请他人。</small>
    <small>日历应用可能按自身设置同步或提醒。改期、办结或撤权后请手动处理旧副本，重复导入可能产生多条日程。</small>
    {preview.requested&&<strong role="status">已请求下载，请在浏览器中查看文件。</strong>}
    <div className="ma-inline">
      <button className="btn" onClick={close}>{preview.requested?'收起':'取消'}</button>
      {!preview.requested&&<button className="btn primary" disabled={busy} onClick={()=>check({target,preview})}>
        <Download size={15}/>下载 .ics</button>}
    </div>
  </div>
}
