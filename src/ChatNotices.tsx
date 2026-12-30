import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowUpRight,Bell,Check,ChevronLeft,ChevronRight,ChevronsLeft,ChevronsRight,MessageCircle,Monitor,RefreshCw} from 'lucide-react'
import {areas} from '../shared/today.ts'
import type {DeliveryStatus,NoticeChannel,NoticeItem,NoticeUpdate,NoticeView,NotificationChannel} from '../shared/notices.ts'
import {Overlay} from './ui.tsx'
import {onTaskChange} from './runtime-changes.ts'
import {workFromLink,type HomeWork} from './home-action.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import './chat-notices.css'

const when=(at:string)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
const labels={mac:'macOS 通知',wecom:'企业微信群机器人'}
const status:Record<DeliveryStatus,string>={
  waiting:'等待新提醒',accepted:'已交给通知渠道',retry:'渠道限流，稍后重试',rejected:'渠道拒绝，请检查配置',unknown:'送达未确认，未重复发送'
}
type Change=(update:NoticeUpdate)=>Promise<boolean>

function Channel({name,value,version,busy,change,clearError}:{name:NotificationChannel;value:NoticeChannel;version:string;busy:boolean;change:Change;clearError:()=>void}){
  const [editing,setEditing]=useState(false)
  const url=useRef<HTMLInputElement>(null)
  const wecom=name==='wecom'
  if(!value.available)return null
  const close=()=>{if(url.current)url.current.value='';setEditing(false);clearError()}
  return <section className="nt-channel">
    <div>
      {wecom?<MessageCircle size={19}/>:<Monitor size={19}/>}
      <span><strong>{labels[name]}</strong><small>{value.enabled&&value.status?
        status[value.status]+(value.at?' · '+when(value.at):''):'未开启'}</small></span>
      {value.enabled?<button type="button" disabled={busy} aria-label={'关闭'+labels[name]}
        onClick={()=>void change({op:'disable',version,channel:name})}>关闭</button>:
        !editing&&<button type="button" disabled={busy} aria-label={'设置'+labels[name]} onClick={()=>setEditing(true)}>设置</button>}
    </div>
    {!value.enabled&&editing&&<form onSubmit={async e=>{
      e.preventDefault()
      const webhook=url.current?.value.trim()
      if(await change({op:'enable',version,channel:name,confirmed:true,...(wecom?{webhook}:{})}))close()
    }}>
      {wecom?<><p>新提醒会发送到该机器人所在的群，所有群成员都能看到数量。请确认群的授权范围。</p>
        <label>群机器人 Webhook 地址<input ref={url} type="password" required autoComplete="off" spellCheck={false}
          disabled={busy} maxLength={240} placeholder="粘贴企业微信群机器人地址"/></label>
        <small>地址只在本次服务内存中使用，请勿将它发到对话框。</small></>:
        <p>在这台 Mac 上显示提醒数量。若没看到横幅，请检查系统设置里「脚本编辑器」的通知权限。</p>}
      <div><button type="button" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="nt-yes" disabled={busy}>{wecom?'确认向这个群推送':'开启系统通知'}</button></div>
    </form>}
  </section>
}

type Navigation={invitationOnly?:boolean;openWork?:(work:HomeWork)=>void;disabledNavigation?:boolean}

function Message({item,read,busy,compact=false,more,close,openWork,invitationOnly,disabledNavigation}:
  Navigation&{item:NoticeItem;read:Change;busy:boolean;compact?:boolean;more?:()=>void;close?:()=>void}){
  const target=openWork&&(!invitationOnly||item.area==='meeting')&&workFromLink(item.href,item.title)
  return <article className={'nt-message'+(compact?' nt-inline':'')+(item.read?' nt-read':'')}>
    <div className="nt-line">
      <img width="18" height="18" src="/nexus.svg" alt=""/>
      <b>Nexus 管家</b><span>{areas[item.area]}</span><time dateTime={item.at}>{when(item.at)}</time>
    </div>
    <p>{item.area==='companion'?<>{item.detail} <strong>「{item.title}」</strong></>:<><strong>{item.title}</strong> · {item.detail}</>}</p>
    <footer>
      <a href={disabledNavigation?undefined:item.href} aria-disabled={disabledNavigation||undefined}
        title={disabledNavigation?'当前操作结束后可打开事项':target?'在对话里查看这件事':undefined}
        onClick={e=>{
          if(disabledNavigation||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return
          if(target&&openWork){e.preventDefault();openWork(target)}
          close?.()
        }}>查看事项 {target?<ChevronRight size={14}/>:<ArrowUpRight size={14}/>}</a>
      {more&&<button type="button" onClick={more}>其他提醒 <ChevronRight size={13}/></button>}
      {!item.read?<button type="button" disabled={busy} onClick={()=>void read({op:'read',id:item.id})}>
        <Check size={14}/>知道了</button>:<small>已读</small>}
    </footer>
  </article>
}

export function useChatNotices(revision:number,enabled:boolean,navigation:Navigation={}){
  const [view,setView]=useState<NoticeView>()
  const [open,setOpen]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [owner]=useState(workspaceOwner)
  const current=useRef<{controller:AbortController;writing:boolean}|null>(null)
  const requested=useRef(1)
  const reopen=useRef(false)
  const pages=useRef<HTMLElement>(null)
  const sync=useCallback(async function request(update?:NoticeUpdate,goTo?:number):Promise<boolean>{
    if(!enabled||document.hidden||workspaceOwner()!==owner||current.current?.writing)return false
    if(current.current&&!update&&!goTo)return false
    current.current?.controller.abort()
    const controller=new AbortController()
    current.current={controller,writing:!!update}
    if(update||goTo){setBusy(true);setError('')}
    const page=goTo??requested.current
    const path='/v1/chat/notices'+(page===1?'':'?page='+page)
    const valid=()=>!controller.signal.aborted&&!reopen.current&&workspaceOwner()===owner&&!document.hidden
    try{
      const res=await workspaceFetch(path,{method:update?'POST':'GET',cache:'no-store',
        headers:{'x-session-revision':String(revision),...(update?{'content-type':'application/json'}:{})},
        body:update?JSON.stringify(update):undefined,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8500)])})
      if(!res.ok){
        if(valid()){
          if(res.status!==400)setView(undefined)
          setError(res.status===400&&update?.op==='enable'?'请检查企业微信群机器人的 Webhook 地址。':'请重新核对身份和最新提醒。')
        }
        return false
      }
      const next=await res.json() as NoticeView
      if(!valid())return false
      requested.current=next.paging?.page??1
      setView(next)
      if(goTo)pages.current?.scrollIntoView({block:'nearest'})
      if(update||goTo)setError('')
      else setError(old=>old.startsWith('提醒暂时')?'':old)
      return true
    }catch{
      if(valid()){setView(undefined);setError('提醒暂时不可用。恢复连接后请重新核对。')}
      return false
    }finally{
      if(current.current?.controller===controller){
        current.current=null
        setBusy(false)
        // Closing a panel does not cancel a write. Its old page cannot
        // replace the newly opened inbox. Reconcile with a read only.
        if(reopen.current){reopen.current=false;void request(undefined,1)}
      }
    }
  },[revision,enabled,owner])
  useEffect(()=>{
    const stop=()=>{
      current.current?.controller.abort()
      current.current=null
      reopen.current=false
    }
    function clear(){stop();requested.current=1;setView(undefined);setBusy(false);setOpen(false);setError('')}
    function refresh(){if(document.hidden)clear();else void sync()}
    if(!enabled){clear();return}
    refresh()
    const unsubscribe=onTaskChange('notices',refresh,()=>!!current.current)
    const interval=window.setInterval(()=>{if(!document.hidden)void sync()},12000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('nexus-session-stale',clear)
    window.addEventListener('online',refresh)
    window.addEventListener('offline',clear)
    return ()=>{
      stop();unsubscribe();clearInterval(interval)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('nexus-session-stale',clear)
      window.removeEventListener('online',refresh)
      window.removeEventListener('offline',clear)
    }
  },[enabled,sync])
  if(!enabled||workspaceOwner()!==owner)return {}
  const show=()=>{setOpen(true);setError('');void sync(undefined,1)}
  const close=()=>{
    setOpen(false)
    requested.current=1
    if(current.current?.writing){
      reopen.current=true
      setView(undefined)
    }else{
      current.current?.controller.abort()
      current.current=null
      setBusy(false)
    }
  }
  const count=view?.quiet?view.quietUnread??0:view?.unread??0
  const paging=view?.paging
  const first=view?.first??view?.items[0]
  const button=<>
    <button type="button" aria-haspopup="dialog" aria-label="管家提醒" title="管家提醒" className="nt-bell" onClick={show}>
      <Bell size={17}/>{count>0&&<span>{count>99?'99+':count}</span>}
    </button>
    {open&&<Overlay title="管家提醒" sub="Nexus · 主动消息" close={close}>
      <div className="nt-center">
        <div className="nt-summary"><b>{view?view.unread+' 条未读':'核对提醒'}</b>
          <button type="button" disabled={busy} onClick={()=>{setError('');void sync()}}><RefreshCw size={14}/>刷新</button></div>
        {error&&<p role="alert">{error}</p>}
        {view&&<>
          {view.quiet&&<p>勿扰时段只在站内提示你约好的提醒。其他消息可在这里查看。</p>}
          {view.channels.mac.available||view.channels.wecom.available?<details className="nt-settings">
            <summary>通知渠道 <span>{[view.channels.mac,view.channels.wecom].filter(c=>c.enabled).length} 个已开启</span></summary>
            <p>只推送开启后的新提醒数量，不含事项内容。关闭网页后仍可推送，切换岗位或重启服务后需要重新开启。送达未确认时不会自动重发。渠道受理并不代表本人已读。</p>
            {(['mac','wecom'] as const).map(name=><Channel key={name+view.version} name={name} value={view.channels[name]} version={view.version}
              busy={busy} change={sync} clearError={()=>setError('')}/>)}
          </details>:<p>当前使用站内提醒。外部渠道需在已配对的本机个人工作区开启。</p>}
          <p>「知道了」只标记消息已读。事项办理进度保持不变。<a href="#/companion" onClick={close}>设置勿扰</a></p>
          {paging&&paging.pages>1&&<nav ref={pages} aria-label="翻阅提醒" className="nt-pages">
            <button type="button" aria-label="首页提醒" disabled={busy||paging.page<=1}
              onClick={()=>void sync(undefined,1)}><ChevronsLeft size={16}/></button>
            <button type="button" aria-label="上一页提醒" disabled={busy||paging.page<=1}
              onClick={()=>void sync(undefined,paging.page-1)}><ChevronLeft size={16}/></button>
            <span aria-live="polite">第 {paging.page} / {paging.pages} 页</span>
            <button type="button" aria-label="下一页提醒" disabled={busy||paging.page>=paging.pages}
              onClick={()=>void sync(undefined,paging.page+1)}><ChevronRight size={16}/></button>
            <button type="button" aria-label="末页提醒" disabled={busy||paging.page>=paging.pages}
              onClick={()=>void sync(undefined,paging.pages)}><ChevronsRight size={16}/></button>
          </nav>}
          {view.items.length===0&&<div className="nt-none"><Bell size={22}/>目前没有待处理的提醒</div>}
          {view.items.map(item=><Message {...navigation} key={item.id} item={item} busy={busy} read={sync} close={close}/>)}
        </>}
      </div>
    </Overlay>}
  </>
  const message=<div className="nt-slot" aria-live="polite" aria-atomic="true">
    {count>0&&first&&<Message {...navigation} item={first} key={first.id} busy={busy} read={sync} compact more={count>1?show:undefined}/>}
  </div>
  return {button,message}
}
