import type {Source,Turn} from '../shared/chat.ts'
import {unrecognizedPeriod,watchDraft} from './watch-intent.ts'
import {hasMeetingAccess,meetingIntent} from '../shared/meeting-links.ts'

export type ChatMode='chat'|'watch'|'studio'
export const limits={chat:2000,watch:300,studio:600} as const
export type ComposerDraft={text:string;source:Source;mode:ChatMode;minutes?:number;computer:boolean}
export function sameDraft(a:ComposerDraft,b:ComposerDraft){
  return a.text===b.text&&a.mode===b.mode&&a.source===b.source&&a.computer===b.computer&&
    (a.mode!=='watch'||a.minutes===b.minutes)
}

// A transient GET failure can unmount the page while the user is composing.
// Keep only the unfinished work in this JS context, never a transcript, token
// or an executable action. The object identity also changes on device switches.
type Unfinished=Omit<ComposerDraft,'computer'>&{
  edits:ReadonlyMap<string,string>;interrupted?:string;held?:ComposerDraft
  failure?:{recover:ComposerDraft;check:boolean}
}
const drafts=new WeakMap<object,{scope:string;time:number;draft:Unfinished}>()
export function keepDraft(owner:object,scope:string,draft?:Unfinished){
  if(draft&&hasMeetingAccess(draft.text))draft={...draft,text:''}
  if(draft?.held&&hasMeetingAccess(draft.held.text))draft={...draft,held:undefined}
  if(draft?.interrupted&&hasMeetingAccess(draft.interrupted))draft={...draft,interrupted:undefined}
  if(draft?.failure&&hasMeetingAccess(draft.failure.recover.text))draft={...draft,failure:undefined}
  if(draft&&(draft.text||draft.edits.size||draft.interrupted||draft.held||draft.failure))drafts.set(owner,{scope,draft,time:Date.now()})
  else drafts.delete(owner)
}
export function readDraft(owner:object,scope:string){
  const item=drafts.get(owner)
  if(!item||item.scope!==scope)return
  const age=Date.now()-item.time
  if(age>=0&&age<15*60_000)return item.draft
  drafts.delete(owner)
}

// Drafts only. Service integrations, chat history, model output, and file contents
// must never silently become sources for another task.
export function watchInput(text:string,minutes?:number){
  const goal=text.trim()
  if(goal.length<2||goal.length>limits.watch)return
  const recognized=watchDraft(goal)
  if(minutes===undefined)return recognized??{goal,urls:[],...unrecognizedPeriod(goal,1440)}
  return {goal,urls:recognized?.urls??[],minutes}
}

export function draftIssue(mode:ChatMode,text:string){
  const length=text.trim().length
  if(length>limits[mode])return '超过 '+limits[mode]+' 字，请删减 '+(length-limits[mode])+' 字后继续。'
  if(hasMeetingAccess(text)&&(mode!=='chat'||!meetingIntent(text)?.url))
    return '检测到入会链接、会议号或口令。请移除入会信息，或在会议管家单独打开会议链接。'
  if(length===1&&mode!=='chat')return '请用至少两个字描述任务。'
  return ''
}

export function messageText(turn:Turn,edits:ReadonlyMap<string,string>){
  return turn.saved?.content??edits.get(turn.key)??turn.output
}

// Count matching rounds instead of exposing a synthetic index into streamed text.
// Only the currently authorized view participates, never cached turns or a hidden draft.
export function findRounds(turns:Turn[],edits:ReadonlyMap<string,string>,query:string){
  const term=query.trim().toLowerCase()
  if(!term)return []
  return turns.filter(turn=>[turn.text,messageText(turn,edits)].some(s=>s.toLowerCase().includes(term))).map(t=>t.key)
}
