import {pendingDraft} from './workspace-intent.ts'
import {hasMeetingAccess,meetingIntent,type MeetingIntent,type MeetingMethod} from '../shared/meeting-links.ts'
import type {Source} from '../shared/chat.ts'

export const meetingEntry=pendingDraft<MeetingIntent&{raw?:string}>()
export function meetingSource(entry:MeetingIntent|undefined,macDesktop:boolean):MeetingMethod{
  if(entry?.preferred==='tab')return 'tab'
  if(entry?.platform==='腾讯会议'||entry?.preferred==='mac')return macDesktop?'mac':'tab'
  return entry?.url?'tab':entry?.preferred??'room'
}
export function chatMeeting(text:string,source:Source,computer:boolean){
  const intent=meetingIntent(text)
  if(!intent||!intent.url&&(hasMeetingAccess(text)||!computer&&source!=='auto'))return null
  if(intent.mode==='minutes'){
    const raw=text.match(/(?:纪要|会议记录|会议总结|会议|转写|录音)[^：:\n]{0,14}[：:\n]\s*([\s\S]+)$/)?.[1]?.trim()
    if(raw)return {...intent,raw}
  }
  return {...intent,raw:undefined}
}
