import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUpRight,ChevronDown,ChevronUp,ContactRound,Ellipsis,Plus,RefreshCw,Search,UserRoundCog,X} from 'lucide-react'
import {PeerAvatar} from './PeerAvatar.tsx'
import type {PeerContact as Contact} from '../shared/peer-reply.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import './peer-contacts.css'

export type PeerTarget={self:string;name:string;peerBinding?:string}
const statusText={sent:'等对方答复',received:'收到提问',automatic:'我的管家处理中',answered:'对方已答复',replied:'已答复',cancelled:'已撤回'}
type Directory={enabled:boolean;name?:string;peerBinding?:string;revoked?:boolean;offline?:boolean;contacts:Contact[]}
export type PeerDirectory=Pick<Directory,'name'|'peerBinding'|'contacts'>
type Status='loading'|'pair'|'role'|'empty'|'offline'|'expired'|'ready'|'disabled'
type Props={
  revision:number;compact:boolean;active?:PeerTarget;choose:(target:PeerTarget)=>void
  onDirectory?:(directory?:PeerDirectory)=>void
  close:()=>void;changeIdentity:()=>void
}
const group='#/handoff?peers=1'

function time(at:number){
  const date=new Date(at)
  return date.toDateString()===new Date().toDateString()?
    date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):'昨天'
}

function ContactRow({item,selected,open}:{item:Contact;selected:boolean;open:()=>void}){
  const text=item.pending?item.pending+' 条待答复':item.last?statusText[item.last]:'小组成员'
  return <button className="pr-row" type="button" title={item.name+' · '+text} aria-label={'联系 '+item.name+'，'+text}
    aria-current={selected?'true':undefined} onClick={open}>
    <PeerAvatar name={item.name} size={33}/>
    <span className="pr-info">
      <strong>{item.name}</strong><small>{item.pending?'来信待答复':text}</small>
    </span>
    <span className="pr-meta">
      {item.lastAt&&<time dateTime={new Date(item.lastAt).toISOString()} title={'提问时间 '+new Date(item.lastAt).toLocaleString('zh-CN')}>{time(item.lastAt)}</time>}
      {item.pending>0&&<b>{item.pending>99?'99+':item.pending}</b>}
    </span>
  </button>
}

// The rail receives contact metadata only. Read the ticket text on demand in
// the active conversation. Never keep a directory across identity changes.
export function PeerContacts({revision,compact,active,choose,close,changeIdentity,onDirectory}:Props){
  const [owner]=useState(workspaceOwner)
  const [state,show]=useState<{status:Status;data?:Directory}>({status:'loading'})
  const [expanded,expand]=useState(false)
  const [filter,search]=useState('')
  const [retry,refresh]=useState(0)
  const field=useRef<HTMLInputElement>(null)
  useEffect(()=>{
    let pending:AbortController|undefined,again=false,gone=false
    const current=()=>!gone&&workspaceOwner()===owner
    async function read(){
      if(!current()||document.hidden)return
      if(pending){again=true;return}
      const req=pending=new AbortController()
      try{
        const response=await workspaceFetch('/v1/chat/peers/contacts',{
          cache:'no-store',headers:{'x-session-revision':String(revision)},
          signal:AbortSignal.any([req.signal,AbortSignal.timeout(12_000)])
        })
        const data=await response.json()
        if(!current()||req.signal.aborted)return
        if(response.status===403){
          show({status:data.message==='请回到已配对的原个人工作区。'?'role':'pair'})
          return
        }
        if(!response.ok||!Array.isArray(data.contacts))throw Error()
        if(!data.enabled){show({status:'disabled'});return}
        if(data.offline||data.revoked){show({status:data.revoked?'expired':'offline'});return}
        show(data.name?{status:'ready',data}:{status:'empty'})
      }catch{if(current()&&!req.signal.aborted)show({status:'offline'})}
      finally{
        pending=undefined
        if(again&&current()){again=false;void read()}
      }
    }
    const update=()=>void read()
    const offline=()=>{pending?.abort();show({status:'offline'})}
    update()
    const timer=setInterval(update,15_000)
    document.addEventListener('visibilitychange',update)
    window.addEventListener('nexus-peers-changed',update)
    window.addEventListener('online',update)
    window.addEventListener('offline',offline)
    return ()=>{
      gone=true;pending?.abort();clearInterval(timer)
      document.removeEventListener('visibilitychange',update)
      window.removeEventListener('nexus-peers-changed',update)
      window.removeEventListener('online',update)
      window.removeEventListener('offline',offline)
    }
  },[revision,owner,retry])
  useEffect(()=>{if(compact){expand(false);search('')}},[compact])
  const {status,data}=state
  const directory=owner===workspaceOwner()?data:undefined
  useLayoutEffect(()=>{
    if(!onDirectory)return
    onDirectory(directory)
    return ()=>onDirectory(undefined)
  },[directory,onDirectory])
  const list=data?.contacts??[]
  const self=data?.name
  const selected=self===active?.self&&active?.peerBinding===data?.peerBinding?active?.name:undefined
  const rows=expanded?list.filter(t=>t.name.includes(filter.trim().toLowerCase())):list.slice(0,3)
  const pinned=list.find(item=>item.name===selected)
  if(!expanded&&pinned&&!rows.includes(pinned))rows[2]=pinned
  const pending=expanded?0:list.reduce((n,t)=>n+(rows.includes(t)?0:t.pending),0)
  const toggle=()=>{
    expand(!expanded)
    search('')
    if(!expanded)requestAnimationFrame(()=>field.current?.focus())
  }
  if(status==='disabled'||owner!==workspaceOwner())return null
  return <section className="pr-contacts" aria-label="联系的管家" data-empty={!list.length||undefined}>
    <div className="pr-heading">
      <h2>联系的管家</h2>
      {list.length>0&&<button aria-label={expanded?'关闭搜索':'查找管家'} title={expanded?'收起':'按代号找管家'} aria-expanded={expanded}
        type="button" onClick={toggle}>{expanded?<X size={15}/>:<Search size={14}/>}</button>}
      <a href={group} onClick={close} aria-label="管理小组与邀请" title="管理小组与邀请"><Plus size={17}/></a>
    </div>
    {expanded&&!!list.length&&<input type="search" aria-label="搜索管家代号" placeholder="输入管家代号" ref={field}
      maxLength={32} value={filter} onChange={e=>search(e.target.value)}
      onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();toggle()}}}/>}
    {list.length&&self?<div className="pr-list">
      {rows.map(item=><ContactRow key={item.name} selected={item.name===selected} item={item}
        open={()=>choose({self,name:item.name,peerBinding:data?.peerBinding})}/>)}
      {!rows.length&&<small className="pr-none">没有匹配的管家</small>}
      {list.length>3&&<button type="button" aria-expanded={expanded} onClick={toggle}
        aria-label={expanded?'收起管家':'全部管家'} className="pr-more">
        <Ellipsis size={16}/><span>{expanded?'收起':pending?'另有 '+pending+' 条待答复':'全部管家 · '+list.length}{expanded?<ChevronUp size={13}/>:<ChevronDown size={13}/>}</span>
      </button>}
    </div>:status==='offline'?<button type="button" className="pr-empty" onClick={()=>refresh(v=>v+1)}>
      <RefreshCw size={15}/>重新连接小组</button>:
    status==='role'?<button type="button" className="pr-empty" onClick={changeIdentity} title="请切换到绑定小组时的身份">
      <UserRoundCog size={16}/>切换到原身份查看</button>:
    status==='loading'?<small className="pr-none">正在读取…</small>:
      <a className="pr-empty" href={group} onClick={close}><ContactRound size={16}/>
        {status==='expired'?'重新加入小组':status==='pair'?'配对后查看':status==='empty'?'加入小组':'暂无其他小组成员'}<ArrowUpRight size={13}/></a>}
  </section>
}
