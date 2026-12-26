import {useLayoutEffect,useRef,useState} from 'react'
import {ArrowRight,ShieldCheck} from 'lucide-react'
import type {Thread,Turn} from '../shared/chat.ts'
import type {Actor} from '../shared/flows.ts'
import {ChatIssue,call,readChat} from './chat-client.ts'
import {offerWatch,watchEntry} from './watch-intent.ts'
import {workspaceOwner} from './workspace-intent.ts'
import {comparisonAddress,comparisonDraft} from './WebComparisonSources.ts'
import {Overlay} from './ui.tsx'

type Props={
  turn:Turn;thread:Thread;owner:object;actor:Actor;rev:number;unsaved:boolean
  close:()=>void;stale:()=>void
}
export function WebComparisonWatch({turn,thread,owner,actor,rev,unsaved,close,stale}:Props){
  const [selected,select]=useState<string[]>([])
  const [discard,confirmDiscard]=useState(false)
  const [error,report]=useState('')
  const [checking,busy]=useState(false)
  const request=useRef<AbortController|null>(null)
  useLayoutEffect(()=>()=>request.current?.abort(),[])
  const cancel=()=>{request.current?.abort();close()}
  const sources=turn.refs.map(comparisonAddress)
  const allowed=sources.filter(s=>s.url).length
  const ready=!!selected.length&&(!unsaved||discard)&&!checking
  async function transfer(){
    if(!ready||request.current)return
    const ticket=new AbortController()
    request.current=ticket
    const active=()=>!ticket.signal.aborted&&workspaceOwner()===owner&&/^#\/?assistant(?:\?|$)/.test(location.hash)
    if(!active())return stale()
    busy(true);report('')
    try{
      // This GET contains no selected address, page text or browser token.
      const response=await call('',rev,AbortSignal.any([ticket.signal,AbortSignal.timeout(10_000)]))
      const current=readChat(await response.json())
      const draft=await comparisonDraft(thread,current,turn,selected)
      if(!active())return
      if(!draft)return stale()
      if(watchEntry.peek())return report('另有一份草稿正在转入。请先去主动调查核对。')
      offerWatch(draft,rev,actor)
    }catch(e){
      if(!active())return
      if(e instanceof ChatIssue&&e.expired)return stale()
      report('暂时无法核对本机记录，未转入网址。请检查连接后重试。')
    }finally{
      request.current=null
      if(!ticket.signal.aborted)busy(false)
    }
  }
  return <Overlay title="选择调查来源" sub="已读内容对照 → 主动调查" close={cancel}>
    <div className="nx-watch">
      <p>{allowed?'勾选要跟进的公开原文。只带入完整网址，不带入搜索词、摘录或登录信息。':
        '这两条网址都无法直接转入。请重新打开公开原文，核对后再选择。'}</p>
      <div className="nx-watch-sources" role="group" aria-label="已核对的来源">
        {sources.map(({url,reason},i)=>{
          const ref=turn.refs[i]
          const name=ref.id+' · '+ref.title
          if(!url)return <div key={ref.id}><b>{name}</b><span>{reason}</span></div>
          return <label key={ref.id}>
            <input type="checkbox" disabled={checking} checked={selected.includes(url)}
              onChange={e=>select(e.target.checked?[...selected,url]:selected.filter(value=>value!==url))}/>
            <span><b>{name}</b><code>{url}</code></span>
          </label>
        })}
      </div>
      {!!allowed&&<>
        <div className="nx-watch-scope">
          <ShieldCheck size={17} aria-hidden="true"/>
          <p>下一步填写目标，核对范围和复查周期。点击「开始调查」后才会独立读取公开网页及相关同站链接，不沿用浏览器授权或登录状态。
            {turn.steps.at(-1)?.web?.comparison?.some(p=>p.kind==='video')&&'视频页只查公开静态文字，不播放或转写视频。'}</p>
        </div>
        {unsaved&&<label className="nx-watch-discard">
          <input type="checkbox" checked={discard} disabled={checking} onChange={e=>confirmDiscard(e.target.checked)}/>
          我同意放弃对话里未发送的消息或未保存的文稿修改。
        </label>}
      </>}
      {error&&<p className="nx-watch-error" role="alert">{error}</p>}
      <div className="actions-row end">
        <button className="btn" type="button" onClick={cancel}>返回对照</button>
        {!!allowed&&<button className="btn primary" type="button" disabled={!ready} onClick={()=>void transfer()}>
          {checking?'核对本机记录中…':'转入调查草稿'}<ArrowRight aria-hidden="true" size={15}/>
        </button>}
      </div>
    </div>
  </Overlay>
}
