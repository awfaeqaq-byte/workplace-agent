import {useEffect,useState} from 'react'
import {ArrowUpRight,BookMarked,ChevronRight,Clock3} from 'lucide-react'
import type {CompanionRecall,RecallItem} from '../shared/companion-recall.ts'
import {memoryKinds} from '../shared/companion.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {workFromLink} from './home-action.ts'

type Props={
  owner:object;revision:number;refresh:number;disabledNavigation?:boolean
  onClose:()=>void;openWork?:(item:{href:string;title:string})=>void
}
const states={due:'已到约定时间',tracking:'跟进中',review:'待核对',open:'已记住，未启动',interest:'已记住',preference:'已记住'}
const stamp=(iso:string)=>new Date(iso).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const personal=(i:RecallItem)=>i.state==='preference'||i.state==='interest'
type Reading=Pick<Props,'owner'|'revision'|'refresh'>&{data:CompanionRecall|null;expired:boolean}

// This component exists only while the user has explicitly opened memory.
export function Remembered({owner,revision,refresh,disabledNavigation,openWork,onClose}:Props){
  const [reading,setReading]=useState<Reading>()
  // A changed identity must hide the old text in the very first render.
  const current=reading?.owner===owner&&owner===workspaceOwner()&&reading.revision===revision&&reading.refresh===refresh?reading:undefined
  const data=current?.data
  useEffect(()=>{
    let poll:number|undefined,deadline:number|undefined,request:AbortController|undefined
    let serverFloor=0,expired=false
    const visible=()=>!document.hidden&&owner===workspaceOwner()
    function clear(){
      clearTimeout(poll);clearTimeout(deadline);request?.abort()
      setReading(undefined)
    }
    // Never cancel this clock to start a poll. Even a stalled request must
    // not keep a consent window open. A late response cannot rewind time.
    function display(view:CompanionRecall,clock:()=>number){
      clearTimeout(deadline)
      if(!visible()){clear();return}
      const now=Math.max(serverFloor,clock())
      serverFloor=now
      let next=Infinity
      const items:RecallItem[]=[]
      if(!view.enabled)expired=false
      else for(const item of view.items){
        const expiry=item.expiresAt===undefined?Infinity:Date.parse(item.expiresAt)
        if(!(expiry>now)){expired=true;continue}
        next=Math.min(next,expiry)
        const follow=item.nextAt?Date.parse(item.nextAt):Infinity
        if(follow>now)next=Math.min(next,follow)
        items.push(follow<=now?{...item,state:'due'}:item)
      }
      const fresh={...view,items}
      setReading({owner,revision,refresh,data:fresh,expired})
      if(Number.isFinite(next))deadline=window.setTimeout(()=>display(fresh,clock),Math.min(2_000_000_000,Math.ceil(next-now)))
    }
    async function load(){
      clearTimeout(poll);request?.abort()
      if(!visible()){clear();return}
      request=new AbortController()
      const {signal}=request
      const valid=()=>!signal.aborted&&visible()
      const start=Date.now(),monotonic=performance.now()
      try{
        const res=await workspaceFetch('/v1/companion/recall',{cache:'no-store',
          signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),headers:{'x-session-revision':String(revision)}})
        if(!res.ok)throw Error()
        const view:CompanionRecall=await res.json()
        if(!valid())return
        const asOf=Date.parse(view.asOf)
        if(!Number.isFinite(asOf)||typeof view.enabled!=='boolean'||!Array.isArray(view.items))throw Error()
        display(view,()=>asOf+Math.max(performance.now()-monotonic,Date.now()-start))
        if(view.enabled)poll=window.setTimeout(load,30000)
      }catch{
        if(valid()){
          clearTimeout(deadline)
          setReading({owner,revision,refresh,data:null,expired:false})
        }
      }
    }
    function reset(){
      clear()
      expired=false
      if(visible())void load()
    }
    reset()
    document.addEventListener('visibilitychange',reset)
    const changes=['companion:changed','online','focus','pageshow']
    for(const event of changes)window.addEventListener(event,reset)
    window.addEventListener('pagehide',clear)
    window.addEventListener('nexus-session-stale',clear)
    return ()=>{
      clearTimeout(poll);clearTimeout(deadline);request?.abort()
      document.removeEventListener('visibilitychange',reset)
      for(const event of changes)window.removeEventListener(event,reset)
      window.removeEventListener('pagehide',clear)
      window.removeEventListener('nexus-session-stale',clear)
    }
  },[owner,revision,refresh])
  const link=(item:RecallItem)=>{
    const title=memoryKinds[item.kind]
    const href=item.href
    const work=workFromLink(href,title)
    const inChat=openWork&&work
    // Match the short reference in the inbox's evidence list, even if
    // identical goals change their order after rescheduling.
    const source=item.kind==='decision'&&work?.kind==='watch'?work.record?.slice(0,8):undefined
    const body=<><span className="rt-content">
      <span className="rt-meta">{title}<span className={'rt-state '+(item.state==='due'?'review':item.state)}>{states[item.state]}</span>
        {source&&<span>来源职责 {source}</span>}</span>
      <strong>{item.text}</strong>
      {item.nextAt&&<span className="rt-next"><Clock3 size={13} aria-hidden/>约定时间 {stamp(item.nextAt)}</span>}
    </span>{inChat?<ChevronRight size={16} aria-hidden/>:<ArrowUpRight size={16} aria-hidden/>}</>
    if(disabledNavigation)return <div className="rt-link" aria-disabled="true">{body}</div>
    if(inChat)return <button type="button" className="rt-link" onClick={()=>{onClose();openWork({href,title})}}>{body}</button>
    return <a className="rt-link" href={href} onClick={onClose}>{body}</a>
  }
  return <>
    <div className="rt-caption"><strong>我的记忆</strong>
      {!disabledNavigation&&<a className="text-button" href="#/companion?tab=saved" onClick={onClose}>管理记忆 <ArrowUpRight size={14}/></a>}</div>
    {data===undefined?<p role="status">正在核对记忆和关联事项…</p>:data===null?<p role="alert">无法读取记忆，请刷新重试。</p>:
      !data.enabled?<p>记忆引用已关闭。可以在「管理记忆」中查看已保存的内容和当前身份可用的引用设置。</p>:
      !data.items.length?<div className="rt-empty" role="status"><BookMarked size={24} aria-hidden/>
        {current?.expired?'记忆已到保留期限，已从本页移除。':'暂时没有可回顾的记忆。可以在收件箱中确认要记住的内容。'}</div>:<>
        {current?.expired&&<p role="status">已移除到达保留期限的记忆。</p>}
        <p className="rt-history-note">仅显示你确认过的内容。打开跟进可查看最新记录。</p>
        {['关注与待办','偏好与兴趣'].map((title,i)=>{
          const rows=data.items.filter(r=>personal(r)===!!i)
          return rows.length?<section key={title}><h3 className="rt-group">{title} · {rows.length}</h3>
            <ul className="rt-list">{rows.map(item=><li key={item.id+':'+item.href}>{link(item)}</li>)}</ul></section>:null
        })}
        {data.truncated&&<p>仅显示部分记忆，完整记录请查看「管理记忆」。</p>}
      </>}
  </>
}
