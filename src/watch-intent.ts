import type {Actor} from '../shared/flows.ts'
import {isDirectWatch} from '../shared/companion.ts'
import {pendingDraft} from './workspace-intent.ts'

// User-authored text only. A candidate cannot start work, contact the web,
// set an approval, or write a public search term. Leave those to the editor.
export function watchDraft(text:string){
  const goal=text.trim()
  const urls=[...new Set(goal.match(/https?:\/\/[^\s，。；、！？<>“”"'）]+/gi)||[])]
  if(goal.length<2||goal.length>300||!isDirectWatch(urls.reduce((s,u)=>s.replaceAll(u,'网页'),goal)))return
  if(urls.length>4||urls.some(u=>!URL.canParse(u)||!!new URL(u).username||!!new URL(u).password))return
  const minutes=goal.includes('每周')?10080:goal.includes('每天')?1440:60
  return {goal,urls,minutes}
}
type Draft=NonNullable<ReturnType<typeof watchDraft>>&{notes?:string;reviewAt?:string}
const pending=pendingDraft<{rev:number;actor:Actor;draft:Draft}>()
export function offerWatch(draft:Draft,rev:number,actor:Actor){
  pending.offer({draft,rev,actor})
  location.hash='/live'
}
export function takeWatch(rev:number,actor:Actor){
  const offered=pending.take()
  return offered?.rev===rev&&offered.actor===actor?offered.draft:undefined
}
