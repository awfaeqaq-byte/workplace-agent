import {allowsPageNavigation} from '../../shared/desktop-view-intent.ts'
import {setTimeout as wait} from 'node:timers/promises'
import type {Visit} from './observe.ts'
import type {DesktopJob,DesktopObservation,DesktopTask,FeedAction,FeedResult} from '../../shared/desktop.ts'
import {fail,type Context} from '../store.ts'
import type {RuntimeTurns} from '../runtime/turns.ts'
import {investigateDesktop} from './assist.ts'
import type {LocalDesktopBrowser} from './browser.ts'
import {HandoffTimeout,type BrowserHandoff,type Progress} from './handoff.ts'
import {runBrowserAgent} from './agent-browser.ts'
import type {AgentPlan} from './agent-protocol.ts'
import type {AgentRequest} from '../../shared/desktop-choice.ts'
import {agentDecision} from './choice.ts'
import {browseDesktop,type BrowseIntent} from './browse.ts'

type PageIntent={view:string}&({op:'observe';target?:string}|{op:'assist';goal:string})
type DirectIntent={op:'open'|'site';url:string}|{op:'feed';action:FeedAction;view?:string}

export function submission(id:string,data:PageIntent|DirectIntent|BrowseIntent|AgentRequest|{op:'run';command:string}):{id:string;kind:DesktopTask['kind'];input:string[]}{
  // Bind a retry to this exact command without retaining it in task history.
  if(data.op==='agent')return {id,kind:'browse',input:['agent',data.proposal,data.view??'']}
  if(data.op==='run')return {id,kind:'terminal' as const,input:[id,data.command]}
  if(data.op==='browse')return {id,kind:'browse',input:[data.view??'',data.goal,...(data.image?['image']:[])]}
  if(data.op==='feed')return {id,kind:'feed' as const,input:data.view?[data.action,data.view]:[data.action]}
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

export type Access=(view?:string)=>Promise<string|undefined>
// A completed navigation is distinct from verification of the video player.
// A successful wheel dispatch alone never confirms the item has changed.
export async function directRound(browser:LocalDesktopBrowser,data:DirectIntent,signal:AbortSignal,
  check:()=>Promise<void>,progress?:Progress,access?:Access):Promise<{feed?:FeedResult;observation?:DesktopObservation}>{
  const view=data.op==='feed'?data.view:undefined
  function checkView(resumed?:string){
    if(view&&(!browser.hasFrame(view)||resumed&&resumed!==view))fail(409,'云电脑画面已变化，请核对当前页面。')
  }
  const resume=access&&view?async()=>{
    checkView()
    const current=await access(view)
    checkView(current)
    return current
  }:access
  async function before(step:DesktopTask['step']){
    signal.throwIfAborted()
    await progress?.(step)
    await check()
    signal.throwIfAborted()
    checkView()
  }
  if('url' in data){
    await before('navigating')
    await browser.open(data.url,{reuse:true,signal})
    await progress?.('navigated')
    const resumed=await access?.()
    if(data.op!=='site'||data.url!=='https://www.douyin.com/'){
      // Client-side login sheets can mount just after DOMContentLoaded.
      if(access&&!resumed&&data.url){
        await wait(600,undefined,{signal})
        await access()
      }
      return {}
    }
  }else await resume?.()
  const action=data.op==='feed'?data.action:'inspect'
  await before(action==='inspect'?'checking_feed':'switching_feed')
  let feed=await browser.feed(action,signal,resume,view)
  if((feed.state==='login'||feed.state==='verification')&&await resume?.()){
    // A gate may have appeared after a wheel dispatch. Never repeat the wheel.
    await before('checking_feed')
    feed=await browser.feed('inspect',signal,undefined,view)
  }
  if(feed.state==='playing'||feed.state==='paused'){
    if(action!=='inspect'&&!feed.changed)return {feed:{state:'unchanged',changed:false}}
    if(action==='inspect'&&view&&browser.hasFrame(view)){
      await check()
      signal.throwIfAborted()
      // Only attach the local filtered reading, never store it in task history.
      const observation=await browser.observe(view,undefined,signal).catch(()=>undefined)
      signal.throwIfAborted()
      if(observation?.state==='seen'&&browser.hasFrame(view))return {feed,observation}
    }
  }
  return {feed}
}

export async function pageRound(browser:LocalDesktopBrowser,data:PageIntent,signal:AbortSignal,
  check:()=>Promise<void>,progress?:Progress,access?:Access){
  const view=await access?.(data.view)??data.view
  async function operation(navigate:boolean,invoke:(visited:Visit)=>Promise<DesktopObservation>){
    signal.throwIfAborted()
    await progress?.(navigate?'opening':'reading')
    await check()
    signal.throwIfAborted()
    let reached:{url:string;label:string}|undefined
    let result=await invoke((url,label)=>{reached={url,label}})
    if(access&&result.state==='blocked'&&(!navigate||reached)){
      const current=await access()
      if(current&&(!reached||await browser.position(current,signal)===reached.url)){
        const fresh=await browser.observe(current,undefined,signal)
        result=fresh.state==='seen'&&reached?{...fresh,state:'opened',target:reached.label}:fresh
      }
    }
    // Keep a confirmed navigation even if the subsequent summary is cancelled.
    if(result.state==='opened')await progress?.('opened')
    await check()
    if(result.state==='seen'&&data.op==='assist')await progress?.('thinking')
    signal.throwIfAborted()
    return result
  }
  if(data.op==='observe'){
    const observation=await operation(!!data.target,visited=>browser.observe(view,data.target,signal,visited))
    return {observation}
  }
  return investigateDesktop(data.goal,{
    readView:()=>operation(false,()=>browser.observe(view,undefined,signal)),
    openVisible:allowsPageNavigation(data.goal)?
      ref=>operation(true,visited=>browser.follow(view,ref,signal,visited)):undefined
  },signal)
}

// The browser serializes physical input. This function owns only the accepted
// operation, independently of the HTTP connection that first submitted it.
export async function trackedRound(turns:RuntimeTurns<DesktopTask>,s:Context,id:string,browser:LocalDesktopBrowser,
  data:PageIntent|DirectIntent|BrowseIntent|AgentRequest,signal:AbortSignal,check:()=>Promise<void>,stopped:AbortSignal,handoff?:BrowserHandoff,agent?:AgentPlan){
  const release=data.op==='assist'&&allowsPageNavigation(data.goal)?browser.retainDocument(data.view):undefined
  try{
    const progress:Progress=async step=>{await turns.step(s,id,step)}
    const access:Access|undefined=handoff?async view=>{
      await check()
      const checkpoint=await browser.checkpoint(signal,view)
      if(!checkpoint)return
      const live=await handoff.wait(checkpoint,progress,signal)
      await check()
      await progress('checking')
      return live
    }:undefined
    if(data.op==='agent'){
      if(!access||!agent||!handoff)fail(409,'操作已过期，请重新发送。')
      const requestImage=agent.context.promptImage?async(view:string)=>{
        const allow=await handoff.waitForImage(view,progress,signal)
        await check()
        await progress('checking')
        return allow
      }:undefined
      const {complete,reply,feed,draft,suggestedUrl,questionView}=await runBrowserAgent(browser,agent,signal,check,progress,access,agentDecision(agent.goal,agent.context),requestImage)
      await check()
      const task=await turns.finish(s,id,complete?'done':'failed',complete?'summarized':'incomplete')
      return {task,reply,feed,...(draft&&task.state==='done'?{draft,...(draft==='watch'&&suggestedUrl?{suggestedUrl}:{})}:{}),
        ...(questionView&&task.state==='failed'&&task.step==='incomplete'?{questionView}:{})}
    }
    if(data.op==='browse'){
      if(!access)throw Error('连续浏览需要可接管的云电脑。')
      const {complete,reply,feed}=await browseDesktop(browser,data,signal,check,progress,access)
      await check()
      const task=await turns.finish(s,id,complete?'done':'failed',complete?'summarized':'incomplete')
      return {task,reply,feed}
    }
    if(data.op==='feed'||'url' in data){
      const result=await directRound(browser,data,signal,check,progress,access)
      const {feed}=result
      await check()
      const verified=!feed||feed.state==='playing'||feed.state==='paused'
      const task=await turns.finish(s,id,verified?'done':'failed',feed?.state??'navigated')
      return {task,...result}
    }
    const result=await pageRound(browser,data,signal,check,progress,access)
    await check()
    const outcome='outcome' in result?result.outcome:undefined
    const step=outcome==='summary_unavailable'&&result.observation.state==='opened'?
      'opened_no_summary':outcome??result.observation.state
    const failed=step==='blocked'||step==='stale'||step==='selection_failed'||outcome==='summary_unavailable'
    const task=await turns.finish(s,id,failed?'failed':'done',step)
    return {...result,task}
  }catch(error){
    await turns.finish(s,id,stopped.aborted?'stopped':signal.aborted?'interrupted':'failed',
      error instanceof HandoffTimeout?(error.image?'image_timeout':'handoff_timeout'):undefined).catch(()=>{})
    throw error
  }finally{release?.()}
}
