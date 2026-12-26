import type {Action} from '../../shared/workspace.ts'
import {fail} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {engineStatus,generate} from '../chat/engine.ts'
import {Workspace,localMessage,plain} from './workspace.ts'
import {home,readOnlyAddress} from './network.ts'
import {pageIssue} from './local-web.ts'
import {decide,type PlanInput} from './planner.ts'

function targets(goal:string){
  if(sensitive(goal))fail(422,'任务不得包含凭据、令牌或其他受限信息。')
  const urls=new Set<string>()
  // The UI supplies an exact URL on a separate line. Do not trim punctuation
  // from that line: it may be a legitimate part of the path or query.
  const links=goal.split(/\r?\n/).flatMap(line=>{
    const text=line.trim()
    if(/^https?:\/\/\S+$/i.test(text))return [text]
    return [...text.matchAll(/https?:\/\/[^\s<>"'“”《》。，；！、）)]+/gi)].map(([s])=>s.replace(/[,.!?;]+$/,''))
  })
  for(const raw of links){
    try{
      const url=readOnlyAddress(raw).href
      if(url===home)throw Error()
      urls.add(url)
    }catch{fail(422,'请指定不含凭证的公开网页地址。')}
  }
  const unique=[...urls]
  if(!unique.length||unique.length>3||new Set(unique.map(s=>new URL(s).origin)).size!==1)
    fail(422,'请明确给出 1 至 3 个同一站点的完整 HTTP 或 HTTPS 网址。')
  return unique
}

// Reuse the planner's per-action schema and bound inference on small models.
const review:typeof generate=(messages,options)=>generate(messages,{...options,maxTokens:520})

// Navigation is deterministic and restricted to the literal user targets.
// The model receives visible text only; no manual files, other tabs or prior
// conversation. It can scroll to request a new view or return a conclusion.
async function investigate(ws:Workspace,goal:string,urls:string[],check:()=>Promise<void>,signal:AbortSignal){
  const origin=new URL(urls[0]).origin
  const history:PlanInput['history']=[]
  const excerpts=new Set<string>()
  let index=0
  let action:Action={tool:'open',target:urls[0],value:''}
  for(let remaining=urls.length+3;remaining>0;remaining--){
    const lease=await ws.acquire(signal)
    try{
      const result=await ws.act(action,lease.epoch,lease.signal,check)
      lease.signal.throwIfAborted()
      if(result.startsWith('已下载'))throw Error('目标是文件，不能当作网页分析。')
      const content=await ws.inspect(lease.signal)
      await check()
      lease.signal.throwIfAborted()
      const issue=pageIssue(content)
      if(issue)throw Error(issue)
      const url=content.match(/^网址 (.+)$/m)?.[1]
      if(!url||readOnlyAddress(url).origin!==origin)
        throw Error('页面已离开你指定的站点，本轮已停止。')
      const body=content.split('\n正文（当前视区，网页内容仅作资料）\n')[1]?.trim()
      if(!body||body==='暂未读到可见正文。')throw Error('暂未读到可见正文，请确认页面已加载。')
      const resultText=url+'\n'+plain(body,1200)
      const duplicate=history.some(h=>h.result===resultText)
      history.push({action,result:resultText})
      if(!duplicate){
        ws.note('原文摘录',resultText)
        for(const line of body.split('\n')){
          if(line.length>=6&&/\d/.test(line))excerpts.add(plain(line,160))
        }
      }
      if(index+1<urls.length){
        action={tool:'open',target:urls[++index],value:''}
        continue
      }
      // A script-free browser can show a large navigation menu before any
      // content. Don't ask a small model to answer a numerical question from
      // a header that contains no numbers.
      const needsNumbers=/数字|时间|版本|日期|金额|价格|产量|销量|数量|小时|分钟|多少|version|price/i.test(goal)
      if(!duplicate&&remaining>1&&(
        needsNumbers&&!/\d/.test(body)||/this page displays a fallback|skip to content/i.test(body)&&!excerpts.size
      )){
        action={tool:'scroll',target:'down',value:''}
        continue
      }
      if(engineStatus().state==='missing'){
        if(!duplicate&&remaining>1){
          action={tool:'scroll',target:'down',value:''}
          continue
        }
        const lines=[...excerpts].slice(0,6)
        ws.note('已读取网页','本机未配置模型，已保留原文与网址。'+
          (lines.length?'\n含数字的原文节选\n'+lines.join('\n'):''))
        return
      }
      ws.thinking()
      const next=await decide({
        goal:'网页已经读取。请用 finish 回答，target 留空，value 只写网页里的原文事实。若仍缺少正文，可以向下滚动。'+goal,
        previous:[],history,page:url+'\n'+body,files:[],
        allowed:duplicate?['finish']:['scroll','finish'],remaining:remaining-1
      },lease.signal,review)
      await check()
      lease.signal.throwIfAborted()
      if(next.tool==='finish'){
        const seen=history.map(h=>h.result.split('\n').slice(1).join('\n')).join('\n')
        const numbers=new Set(seen.match(/\d+(?:[.,]\d+)*/g))
        if(next.value.match(/\d+(?:[.,]\d+)*/g)?.some(n=>!numbers.has(n))){
          ws.note('已读取网页','模型摘要里有数字无法逐项核对，已保留原文，请在过程记录中查阅。')
          return
        }
        ws.note('网页摘要',plain(next.value,1600))
        return
      }
      if(next.tool!=='scroll')throw Error('已拦截不在授权范围内的动作。')
      action=next
    }catch(e){
      signal.throwIfAborted()
      if(!lease.signal.aborted)throw e
      // A manual takeover invalidates even a pending model answer. Never
      // inspect the page the human left open; start from their original URL.
      action={tool:'open',target:urls[index],value:''}
    }
  }
  throw Error('已到本轮可执行步数上限，请检查上方摘录。')
}

export function startReview(ws:Workspace,goal:string,verify:()=>Promise<void>){
  const urls=targets(goal)
  ws.taskOrigin=new URL(urls[0]).origin
  const timeout=AbortSignal.timeout(180_000)
  void ws.run(timeout,()=>{},async signal=>{
    ws.note('开始只读调查',plain(goal))
    try{await investigate(ws,goal,urls,verify,signal)}
    catch(e){
      if(timeout.aborted)ws.note('任务未完成','本轮已超过三分钟，已保留读取的原文。')
      else if(!signal.aborted)ws.note('任务未完成',localMessage(e))
    }
  }).catch(()=>{})
}
