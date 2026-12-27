import {hasMeetingAccess} from '../shared/meeting-links.ts'
import {containsSecretLike,linkCarriesCredential} from '../server/upstream/orca/support.ts'
import {webTask} from '../shared/web-intent.ts'
import {chatMeeting} from './meeting-intent.ts'
import {unrecognizedPeriod,watchDraft} from './watch-intent.ts'
import {pendingDraft} from './workspace-intent.ts'

import {peerIntent} from './peer-intent.ts'
import {briefIntent} from './briefing-intent.ts'
import type {BriefPeriod} from '../shared/briefing-window.ts'

export type GoalChoice='auto'|'live'|'studio'
type RoomEntry=NonNullable<ReturnType<typeof chatMeeting>>
type GoalRoute=
  | {kind:'disabled';reason?:string}
  | {kind:'meeting';entry:RoomEntry}
  | {kind:'review';address:string}
  | {kind:'briefing';period:BriefPeriod}
  | {kind:'chat';web:boolean}
  | {kind:'live';draft:NonNullable<ReturnType<typeof watchDraft>>}
  | {kind:'studio'}

export const chatEntry=pendingDraft<{text:string}>()
export const reviewEntry=pendingDraft<{address:string}>()

export function containsPrivateGoal(value:string){
  return hasMeetingAccess(value)||containsSecretLike(value)||
    (value.match(/https?:\/\/[^\s，。；、！<>“”"'）]+/gi)??[]).some(linkCarriesCredential)
}

// Only a single explicit public address can be handed to the model-free
// reviewer. Never cut a longer command short or infer a query from history.
export function simpleReviewAddress(text:string){
  if(containsPrivateGoal(text))return
  const task=webTask(text.trim())
  if(task?.intent?.kind!=='open'||Object.keys(task).some(k=>k!=='intent'&&k!=='view'))return
  if(task.intent.target.length<=1200)return task.intent.target
}

export function planGoal(value:string,choice:GoalChoice,canChat:boolean):GoalRoute{
  const goal=value.trim()
  if(goal.length<2||goal.length>300)return {kind:'disabled'}
  const entry=chatMeeting(goal,'auto',false)
  if(hasMeetingAccess(goal)){
    if(choice==='auto'&&entry?.url)return {kind:'meeting',entry}
    return {kind:'disabled',reason:entry?.url?'选择「自动选择」后，可在会议管家核对邀请。':'请移除会议号或口令，或单独粘贴会议链接。'}
  }
  if(containsPrivateGoal(goal))return {kind:'disabled',reason:'请移除密钥、密码或带凭证的链接。'}
  if(choice==='studio')return {kind:'studio'}
  if(choice==='auto'&&canChat&&peerIntent(goal))return {kind:'chat',web:false}
  const period=choice==='auto'&&briefIntent(goal)
  if(period)return {kind:'briefing',period}
  const watch=watchDraft(goal)
  if(choice==='live'||watch)return {kind:'live',draft:watch??{goal,urls:[],...unrecognizedPeriod(goal,60)}}
  if(entry)return {kind:'meeting',entry}
  const web=webTask(goal)
  if(web?.intent){
    if(canChat)return {kind:'chat',web:true}
    const address=simpleReviewAddress(goal)
    return address?{kind:'review',address}:{kind:'disabled',reason:'该岗位可在浏览器工作区核阅单个公开网址。'}
  }
  // Writing and direct questions are drafts. A question about a meeting
  // or a request to explain a web command must never execute that command.
  const conversation=/^(?:请(?:你)?|麻烦(?:你)?|帮我|给我|能不能|可以|替我|\s)*(?:写(?:个|一|封|份|一下|邮件|信|稿)|起草|拟(?:一|个|份|稿|封)|润色|翻译|改写|解释|介绍一下|回答|讲讲|说说|什么是|为什么|如何|怎么|你好|早上好)/u
  if(canChat&&conversation.test(goal))return {kind:'chat',web:false}
  return {kind:'studio'}
}
