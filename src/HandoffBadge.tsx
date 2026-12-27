import {workspaceFetch} from './workspace-intent.ts'
import {useEffect,useState} from 'react'
import {people} from '../shared/flows.ts'
import {handoffLabels,type Ticket} from '../shared/handoff.ts'
import {HandoffReview} from './HandoffReview.tsx'

// Do not share cache entries between identities. The sidebar uses the count
// endpoint exclusively. Reply text is requested only inside an open panel.
function useAuthorized<T>(sessionRev:number,route:string,changed?:string){
  const key=sessionRev+'/'+route
  const [current,set]=useState<{key:string;data:T|null}>()
  useEffect(()=>{
    const controller=new AbortController()
    let seq=0
    let denied=false
    async function refresh(){
      const token=++seq
      if(document.hidden||denied){set(undefined);return}
      try{
        const res=await workspaceFetch('/v1/'+route,{cache:'no-store',
          headers:{'x-session-revision':String(sessionRev)},
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(4800)])})
        if(token!==seq||controller.signal.aborted)return
        if(!res.ok){
          denied=[401,403,404,409].includes(res.status)
          set({key,data:null})
          return
        }
        const data=await res.json()
        if(token===seq&&!controller.signal.aborted)set({key,data})
      }catch{if(token===seq&&!controller.signal.aborted)set({key,data:null})}
    }
    void refresh()
    const timer=setInterval(refresh,5000)
    document.addEventListener('visibilitychange',refresh)
    if(changed)window.addEventListener(changed,refresh)
    return ()=>{
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      if(changed)window.removeEventListener(changed,refresh)
    }
  },[key,route,sessionRev,changed])
  return current?.key===key?current.data:undefined
}

export function StudioBadge({sessionRev}:{sessionRev:number}){
  const total=useAuthorized<{count:number}>(sessionRev,'studio/count','studio-changed')?.count??0
  return total>0?<b className="live-badge" aria-label={total+' 项执行待处理'}>{total}</b>:null
}

export function HandoffBadge({sessionRev}:{sessionRev:number}){
  const total=useAuthorized<{count:number}>(sessionRev,'live/handoffs/count')?.count??0
  return total>0?<b className="live-badge" aria-label={total+' 项协作待处理'}>{total}</b>:null
}

type Source={sessionRev:number;job:string}
function Replies({sessionRev,job}:Source){
  const data=useAuthorized<{tickets:Ticket[];team:boolean}>(sessionRev,'live/handoffs/replies?job='+encodeURIComponent(job))
  // Expire open replies locally as well. A delayed poll must never keep a
  // time-limited opinion or its private follow-up readable past expiry.
  const [tick,expire]=useState(0)
  useEffect(()=>{
    const expires=data?.tickets.map(t=>Date.parse(t.expires)).filter(at=>at>tick)
    if(!expires?.length)return
    const timer=setTimeout(()=>expire(Date.now()),Math.max(0,Math.min(...expires)-Date.now()+5))
    return ()=>clearTimeout(timer)
  },[data,tick])
  const tickets=data?.tickets.filter(t=>Date.parse(t.expires)>Date.now())??[]
  if(!tickets.length)return <p className="live-fine">
    {data===null?'当前无法核验，已隐藏答复。':data?'暂无可见核查意见。':'正在核验权限…'}</p>
  return <div className="live-stack">
    {tickets.map(t=><div className="ho-reply" key={t.id}>
      <strong>{people[t.recipient][data?.team?1:0]} · {t.automatic?'管家已自动答复':handoffLabels[t.status]}</strong>
      <p className="live-fine">{t.question}</p>
      {t.reply&&<p style={{whiteSpace:'pre-wrap'}}>{t.reply}</p>}
      {t.reply&&<HandoffReview review={t.review} job={t.job}/>}
      <a className="text-button" href={'#/handoff?ticket='+encodeURIComponent(t.id)}>查看协作工单</a>
    </div>)}
    <small className="live-fine">意见不构成业务审批。来源撤权、答复收回或到期后将隐藏。</small>
  </div>
}
export function HandoffReplies(props:Source){
  const [active,setActive]=useState('')
  const key=props.sessionRev+'-'+props.job
  return <details key={key} onToggle={e=>setActive(e.currentTarget.open?key:'')}>
    <summary>查看其他岗位的核查意见</summary>
    {key===active&&<Replies {...props}/>}
  </details>
}
