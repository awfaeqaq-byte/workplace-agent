import {allowsPageNavigation} from '../../shared/desktop-view-intent.ts'
import type {DesktopJob,DesktopObservation,DesktopTask,FeedAction} from '../../shared/desktop.ts'
import type {Context} from '../store.ts'
import type {RuntimeTurns} from '../runtime/turns.ts'
import {investigateDesktop} from './assist.ts'
import type {LocalDesktopBrowser} from './browser.ts'

type PageIntent={view:string}&({op:'observe';target?:string}|{op:'assist';goal:string})
type DirectIntent={op:'open'|'site';url:string}|{op:'feed';action:FeedAction}

export function submission(id:string,data:PageIntent|DirectIntent|{op:'run';command:string}){
  // Bind a retry to this exact command without retaining it in task history.
  if(data.op==='run')return {id,kind:'terminal' as const,input:[id,data.command]}
  if(data.op==='feed')return {id,kind:'feed' as const,input:[data.action]}
  if('url' in data)return {id,kind:'visit' as const,input:[data.op,data.url]}
  const kind:DesktopTask['kind']=data.op==='assist'?
    (allowsPageNavigation(data.goal)?'choose':'analyze'):(data.target?'open':'read')
  return {id,kind,input:[data.view,data.op==='assist'?data.goal:data.target??'']}
}

// The HTTP acknowledgement can precede process exit by up to two minutes.
// Only the worker may confirm termination. A lost receipt never starts a retry.
export function terminalTurn(turns:RuntimeTurns<DesktopTask>,s:Context,id:string,abort:AbortController,life:AbortSignal){
  return {
    id,rev:s.rev,abort,
    prepare:()=>turns.step(s,id,'executing'),
    async finish(job?:DesktopJob){
      const stopped=job?job.reason==='stopped':abort.signal.aborted||life.aborted
      const success=job?.reason==='exited'&&job.code===0
      const state=stopped?(life.aborted?'interrupted':'stopped'):success?'done':'failed'
      const step=stopped?undefined:success?'exited':
        job?.reason==='timeout'||job?.reason==='output_limit'?job.reason:'command_failed'
      // If persistence is unavailable, keep the prior step. Its normal expiry
      // will surface the interruption without claiming success or re-executing.
      await turns.finish(s,id,state,step).catch(()=>{})
    }
  }
}

type Progress=(step:DesktopTask['step'])=>Promise<void>
// A completed navigation is distinct from verification of the video player.
// A successful wheel dispatch alone never confirms the item has changed.
export async function directRound(browser:LocalDesktopBrowser,data:DirectIntent,signal:AbortSignal,
  check:()=>Promise<void>,progress?:Progress){
  async function before(step:DesktopTask['step']){
    signal.throwIfAborted()
    await progress?.(step)
    await check()
    signal.throwIfAborted()
  }
  if('url' in data){
    await before('navigating')
    await browser.open(data.url,{reuse:true,signal})
    await progress?.('navigated')
    if(data.op!=='site'||data.url!=='https://www.douyin.com/')return
  }
  const action=data.op==='feed'?data.action:'inspect'
  await before(action==='inspect'?'checking_feed':'switching_feed')
  const feed=await browser.feed(action,signal)
  if(action!=='inspect'&&!feed.changed&&(feed.state==='playing'||feed.state==='paused'))
    return {state:'unchanged' as const,changed:false}
  return feed
}

export async function pageRound(browser:LocalDesktopBrowser,data:PageIntent,signal:AbortSignal,
  check:()=>Promise<void>,progress?:Progress){
  const {view}=data
  async function operation(navigate:boolean,invoke:()=>Promise<DesktopObservation>){
    signal.throwIfAborted()
    await progress?.(navigate?'opening':'reading')
    await check()
    signal.throwIfAborted()
    const result=await invoke()
    // Keep a confirmed navigation even if the subsequent summary is cancelled.
    if(result.state==='opened')await progress?.('opened')
    await check()
    if(result.state==='seen'&&data.op==='assist')await progress?.('thinking')
    signal.throwIfAborted()
    return result
  }
  if(data.op==='observe'){
    const observation=await operation(!!data.target,()=>browser.observe(view,data.target,signal))
    return {observation}
  }
  return investigateDesktop(data.goal,{
    readView:()=>operation(false,()=>browser.observe(view,undefined,signal)),
    openVisible:allowsPageNavigation(data.goal)?
      ref=>operation(true,()=>browser.follow(view,ref,signal)):undefined
  },signal)
}

// The browser serializes physical input. This function owns only the accepted
// operation, independently of the HTTP connection that first submitted it.
export async function trackedRound(turns:RuntimeTurns<DesktopTask>,s:Context,id:string,browser:LocalDesktopBrowser,
  data:PageIntent|DirectIntent,signal:AbortSignal,check:()=>Promise<void>,stopped:AbortSignal){
  const release=data.op==='assist'&&allowsPageNavigation(data.goal)?browser.retainDocument(data.view):undefined
  try{
    const progress:Progress=async step=>{await turns.step(s,id,step)}
    if(!('view' in data)){
      const feed=await directRound(browser,data,signal,check,progress)
      await check()
      const verified=!feed||feed.state==='playing'||feed.state==='paused'
      const task=await turns.finish(s,id,verified?'done':'failed',feed?.state??'navigated')
      return {task,feed}
    }
    const result=await pageRound(browser,data,signal,check,progress)
    await check()
    const outcome='outcome' in result?result.outcome:undefined
    const step=outcome==='summary_unavailable'&&result.observation.state==='opened'?
      'opened_no_summary':outcome??result.observation.state
    const failed=step==='blocked'||step==='stale'||step==='selection_failed'||outcome==='summary_unavailable'
    const task=await turns.finish(s,id,failed?'failed':'done',step)
    return {...result,task}
  }catch(error){
    await turns.finish(s,id,stopped.aborted?'stopped':signal.aborted?'interrupted':'failed').catch(()=>{})
    throw error
  }finally{release?.()}
}
