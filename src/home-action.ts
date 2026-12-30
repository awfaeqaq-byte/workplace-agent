import {chatMeeting} from './meeting-intent.ts'
import {watchDraft} from './watch-intent.ts'
import {peerIntent} from './peer-intent.ts'
import {containsPrivateGoal} from './workbench-intent.ts'
import {briefIntent} from './briefing-intent.ts'
import type {BriefPeriod} from '../shared/briefing-window.ts'
import {webTask} from '../shared/web-intent.ts'

export type HomeWork={
  kind:'watch'|'studio'|'calculation'|'receipt'|'meeting'|'peers'|'handoff'|'progress'|'brief'|'desktop'
  goal:string
  minutes?:number
  record?:string
  period?:BriefPeriod
}

export const workNames={
  desktop:'云电脑',calculation:'持续复算',receipt:'企业回执',
  watch:'持续跟进',studio:'执行任务',meeting:'会议管家',peers:'小组管家',handoff:'岗位协作',progress:'我的事项',brief:'工作简报'
}

// A standalone progress check opens the current user's records. Never
// extract a command from a longer instruction, a quotation or a meeting.
export function runtimeQuery(input:string){
  if(input.length>64)return false
  const q=input.trim().replace(/[？?!！。]+$/u,'').replace(/^(?:请你|请|麻烦你|麻烦)?(?:帮我|给我)?/u,'')
  const target=q.replace(/^(?:看看|看一?下|查一?下|打开|列出|查看|显示)/u,'')
  if(/^(?:现在|目前|刚刚|刚才)?你(?:现在|目前|刚刚|刚才)?(?:正在|在|都在|在后台)?(?:忙|做|做了|处理|跑)(?:什么|啥)(?:任务|呢|了)?$/u.test(target))return true
  return /^(?:我的|现在|目前|当前的?)?(?:有哪些|有什么|还有哪些)?(?:后台|我的|进行中的|正在(?:执行|运行)的|最近的)?任务(?:进度|记录|状态|正在运行|在跑|在运行|在执行|列表)?(?:怎么样了?|到哪了|如何了?|完成了吗)?$/u.test(target)
}

export const runtimeLabels={tasks:'任务进度',pending:'未办结事项',cooperation:'管家协作',recall:'我的记忆'} as const
export type RuntimeView=keyof typeof runtimeLabels
export function runtimeView(input:string):RuntimeView|undefined{
  if(runtimeQuery(input))return 'tasks'
  if(input.length>64)return
  const q=input.trim().replace(/[？?!！。]+$/u,'').replace(/^(?:请你|请|麻烦你|麻烦)?(?:帮我|给我)?(?:看看|看一?下|查一?下|打开|列出|查看|显示)?/u,'')
  if(/^(?:(?:我)?还有(?:哪些|什么|啥)(?:事|事情|事项|任务)?(?:还)?(?:没|没有|未)(?:做完?|完成|处理完?|办完|办结)|(?:我的)?未办结事项)$/u.test(q))return 'pending'
  if(/^(?:谁(?:给我回了消息|回复了我|回我了)|(?:我的)?(?:协作|管家协作|(?:小组)?委托)(?:进度|记录|状态)?)$/u.test(q))return 'cooperation'
  if(/^(?:我的(?:长期)?记忆|你(?:还|都)?(?:记得|记住了)(?:我|我的)?(?:什么|哪些事?)(?:呢)?)$/u.test(q))return 'recall'
}

// Only the current user message can open a local form. Keep meeting access
// information out of the model, preserve negations and never start a job here.
export function homeAction(input:string,planned=false):HomeWork|undefined{
  const goal=input.trim()
  if(!goal||goal.length>2000)return
  if(peerIntent(goal))return
  const period=briefIntent(goal)??(/^(?:打开|查看|看看)?(?:我的)?工作简报[。？！!?]*$/u.test(goal)?'recent':undefined)
  if(period)return {kind:'brief',goal,period}
  if(chatMeeting(goal,'auto',false))return {kind:'meeting',goal}
  if(containsPrivateGoal(goal))return
  const direct=goal.replace(/[。？！!?]+$/u,'').replace(/^(?:请你|请|麻烦你|麻烦|帮我|给我|替我|最近|这几天|接下来|\s)+/u,'')
  if(/^(?:看看|看一?下|查一?下|打开|列出|查看|显示|汇总|我有)?(?:我的|我|今天的?|当前的?|所有的?)?(?:有哪些|还有哪些|有什么|哪些|还有什么)?(?:待办|待办事项|待处理的事|待处理事项|任务进度|工作进度|正在跟进的事项|进行中的任务|我的事项|任务列表|待我确认的事)$/u.test(direct))
    return {kind:'progress',goal}
  if(/^(?:打开|查看|管理|加入)?(?:我的)?(?:小组管家|小组回执|小组成员|小组委托|小组|管家小组)$|^(?:邀请队友|委托队友|我要邀请队友)$/u.test(direct))
    return {kind:'peers',goal}
  if(/^(?:怎么|如何|教我|什么是|解释|帮我写|写|我想知道)|(?:不要|不想|不用|取消|禁止|不必|先别|停止|暂停|无需|能否|可不可以|可以吗|是什么意思|怎么做|举例|如何操作)|[“”「」"'《》]/u.test(direct))return
  // Direct, one-off questions belong in chat. A recurring request or an
  // explicit choice in the menu still opens the authorization form.
  if(planned){
    if(goal.length<=300&&(watchDraft(goal)||/^(?:打开|启动|开始|设置)?(?:主动调查|持续跟进|定期|长期|监控|监测|一直盯)/u.test(direct)))
      return {kind:'watch',goal}
    return
  }
  if(goal.length<=300&&(watchDraft(goal)||/^(?:打开|启动|开始|设置)?(?:主动调查|持续跟进)$/u.test(direct)||
    /^(?:发起|开始|设置|持续|定期|长期|一直|每天|每周|每月)?(?:盯一下|盯着|盯住|关注一下|持续关注|跟踪|追踪|监控|监测|跟进|留意|观察一下|持续调查|主动调查).+/u.test(direct)))
    return {kind:'watch',goal}
  if(goal.length>600||webTask(goal)?.intent)return
  if(/^(?:按.{1,20}(?:统计|汇总|合计|计算|排序|求和|分组)|(?:计算|汇总|分析|统计|处理|整理|核算|对比|比较|筛选|核对|复算|合并).{0,26}(?:数据|表格|工作表|报表|文件|明细|清单|CSV|Excel|停机|产线|良品率|合格率|工时|销量|销售额)|(?:执行任务|运行分析|生成工具|做个工具)[，,:：\s])/iu.test(direct))
    return {kind:'studio',goal}
}

// Only open identifiers already projected by the current authorized overview.
const recordId=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
export function workFromLink(href:string,title:string):HomeWork|undefined{
  const [path,query]=href.split('?')
  const params=new URLSearchParams(query)
  if(path==='#/meeting-desk'){
    const record=params.get('invitation')
    if(record&&href==='#/meeting-desk?invitation='+record&&recordId.test(record))
      return {kind:'meeting',record,goal:title}
    return
  }
  if(path==='#/studio'&&params.has('watch')){
    const record=params.get('watch')
    if(record&&params.size===1&&href==='#/studio?watch='+record&&recordId.test(record))
      return {kind:'calculation',record,goal:title}
    return
  }
  if(path==='#/bridge'){
    const record=params.get('action')
    if(record&&params.size===1&&href==='#/bridge?action='+record&&recordId.test(record))
      return {kind:'receipt',record,goal:title}
    return
  }
  const record=path==='#/live'?params.get('job'):path==='#/studio'?params.get('run'):path==='#/handoff'?params.get('ticket'):null
  if(record&&recordId.test(record))
    return {kind:path==='#/live'?'watch':path==='#/studio'?'studio':params.get('peers')==='1'?'peers':'handoff',goal:title,record}
}
