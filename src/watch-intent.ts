import type {Actor} from '../shared/flows.ts'
import {isDirectWatch,watchCadence,type CompanionOrigin} from '../shared/companion.ts'
import {calendarCandidate} from '../shared/calendar-intent.ts'
import type {CalendarSchedule} from '../shared/live-calendar.ts'
import {pendingDraft} from './workspace-intent.ts'

export type WatchPlan={minutes:number;calendar?:CalendarSchedule;cadenceNote?:string}
export function watchPlan(goal:string,timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone):WatchPlan{
  const candidate=calendarCandidate(goal,timeZone)
  if(candidate?.kind==='manual')return {minutes:0,cadenceNote:candidate.reason}
  if(candidate?.kind==='calendar')return {minutes:1440,calendar:candidate.calendar}
  return watchCadence(goal)
}

// An explicitly opened editor can still receive a sentence that was not
// eligible for automatic routing. Do not invent a default interval for a
// rejected calendar, and never transfer a URL or infer a speaker here.
export function unrecognizedPeriod(goal:string,fallback:number):WatchPlan{
  const hint=watchPlan(goal)
  if(hint.cadenceNote)return hint
  if(hint.calendar)return {minutes:0,cadenceNote:'请手动核对原话中的周期和时刻。'}
  return {minutes:fallback}
}

// User-authored text only. A candidate cannot start work, contact the web,
// set an approval, or write a public search term. Leave those to the editor.
export function watchDraft(text:string){
  const goal=text.trim()
  const urls=[...new Set(goal.match(/https?:\/\/[^\s，。；、！？<>“”"'）]+/gi)||[])]
  if(goal.length<2||goal.length>300||!isDirectWatch(urls.reduce((s,u)=>s.replaceAll(u,'网页'),goal)))return
  if(urls.length>4||urls.some(u=>!URL.canParse(u)||!!new URL(u).username||!!new URL(u).password))return
  return {goal,urls,...watchPlan(urls.reduce((s,u)=>s.replaceAll(u,'网页'),goal))}
}
export type WatchDraft=NonNullable<ReturnType<typeof watchDraft>>&{
  notes?:string;reviewAt?:string;companion?:CompanionOrigin
  /** Selection hint only. Never transfer file grants, web access or a model. */
  studio?:{fileHint?:{name:string;version:string}}
}
export const watchEntry=pendingDraft<{rev:number;actor:Actor;draft:WatchDraft}>()
export function offerWatch(draft:WatchDraft,rev:number,actor:Actor){
  watchEntry.offer({draft,rev,actor})
  location.hash='/live'
}
