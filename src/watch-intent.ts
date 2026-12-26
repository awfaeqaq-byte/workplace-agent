import type {Actor} from '../shared/flows.ts'
import {isDirectWatch,watchCadence,type CompanionOrigin} from '../shared/companion.ts'
import {pendingDraft} from './workspace-intent.ts'

// User-authored text only. A candidate cannot start work, contact the web,
// set an approval, or write a public search term. Leave those to the editor.
export function watchDraft(text:string){
  const goal=text.trim()
  const urls=[...new Set(goal.match(/https?:\/\/[^\s，。；、！？<>“”"'）]+/gi)||[])]
  if(goal.length<2||goal.length>300||!isDirectWatch(urls.reduce((s,u)=>s.replaceAll(u,'网页'),goal)))return
  if(urls.length>4||urls.some(u=>!URL.canParse(u)||!!new URL(u).username||!!new URL(u).password))return
  return {goal,urls,...watchCadence(urls.reduce((s,u)=>s.replaceAll(u,'网页'),goal))}
}
export type WatchDraft=NonNullable<ReturnType<typeof watchDraft>>&{notes?:string;reviewAt?:string;companion?:CompanionOrigin}
export const watchEntry=pendingDraft<{rev:number;actor:Actor;draft:WatchDraft}>()
export function offerWatch(draft:WatchDraft,rev:number,actor:Actor){
  watchEntry.offer({draft,rev,actor})
  location.hash='/live'
}
