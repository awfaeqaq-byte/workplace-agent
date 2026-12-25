import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowRight,BellOff,BookmarkCheck,ChevronDown,Clock3,FileText,History,Inbox,LockKeyhole,Plus,Quote,Settings2,Trash2} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import {memoryKinds,sourceLabels,type CompanionAction,type CompanionSettings,type CompanionView,type MemoryItem} from '../shared/companion.ts'
import './live.css'
import './companion.css'

type Props={actor:Actor;sessionRev:number;team?:boolean;onDraft:(goal:string,notes:string,reviewAt?:string)=>void}
type Tab=MemoryItem['status']
const tabs={pending:'待确认',saved:'已记住',observing:'待观察'} as const
const time=(s:string)=>new Date(s).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const changed='companion:changed'
type Submit=(cmd:CompanionAction,success?:string)=>Promise<CompanionView|undefined>

async function request<T>(revision:number,suffix:string,signal:AbortSignal,body?:object):Promise<T>{
  const res=await fetch('/v1/companion'+suffix,{method:body?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(revision),...(body?{'content-type':'application/json'}:{})},
    body:body&&JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(12_000)])})
  const data=await res.json()
  if(!res.ok)throw Object.assign(new Error(data.message||'暂时无法访问个人收件箱。'),{code:res.status})
  return data
}

// The navigation never requests citations or card titles.
export function CompanionBadge({sessionRev}:{sessionRev:number}){
  const [data,set]=useState<{sessionRev:number;count:number}>()
  useEffect(()=>{
    let seq=0
    const ctrl=new AbortController()
    async function refresh(){
      const n=++seq
      if(document.hidden){set(undefined);return}
      try{
        const {count}=await request<{count:number}>(sessionRev,'/badge',ctrl.signal)
        if(seq===n&&!ctrl.signal.aborted)set({sessionRev,count})
      }catch{if(seq===n)set(undefined)}
    }
    void refresh()
    const timer=setInterval(refresh,15_000)
    window.addEventListener(changed,refresh)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{ctrl.abort();clearInterval(timer);window.removeEventListener(changed,refresh);document.removeEventListener('visibilitychange',refresh)}
  },[sessionRev])
  return data?.sessionRev===sessionRev&&data.count>0?<b className="live-badge" aria-label={data.count+' 条个人建议待确认'}>{data.count}</b>:null
}

type Removal={op:'clear'}|{op:'withdraw'|'forget';id:string}
function ConfirmRemoval({action,view,busy,submit,close}:{action:Removal;view:CompanionView;busy:boolean;submit:Submit;close:()=>void}){
  const [history,include]=useState(false)
  const [version]=useState({inbox:view.rev,chat:view.historyRev})
  const stale=version.inbox!==view.rev||history&&version.chat!==view.historyRev
  const labels={
    clear:['清空当前身份的全部收件箱内容，关闭自动收集与引用。此操作不可恢复。','确认清空','已清空并停止自动整理与引用。'],
    withdraw:['这条记忆将回到待确认，保留原始依据，不再用于新回答。','确认撤回','已撤回，回到待确认。'],
    forget:['删除这条记忆与依据，30 天内不再建议相同内容。','确认删除','已删除，30 天内不再建议相同内容。'],
  }[action.op]
  const apply=async()=>{
    if(stale||busy)return
    const result=await submit({...action,history:history?{confirmed:true,rev:version.chat}:undefined},labels[2])
    if(result)close()
  }
  return <div className="cm-confirm" role="group" aria-label="核对清除范围">
    <div>{labels[0]}</div>
    <label><input type="checkbox" checked={history} onChange={e=>include(e.target.checked)} disabled={busy}/>
      同时清除引用这些记忆的历史对话</label>
    {history?<div>将从本岗位的对话记录中永久删除{action.op==='clear'?'所有引用过个人记忆的':'引用过这条记忆的'}整轮提问、回答与依据，包括已失效的轮次。其他问答、独立文件与备份保留。</div>:
      <div>默认保留历史记录，旧引用失效后相关对话可能无法查看。</div>}
    {stale&&<strong role="alert">内容已更新，请取消后重新确认。</strong>}
    <div className="actions-row"><button className="btn live-danger" disabled={busy||stale} onClick={apply}>{labels[1]}</button>
      <button className="btn" disabled={busy} onClick={close}>取消</button></div>
  </div>
}

function Settings({view,canChat,busy,submit}:{view:CompanionView;canChat:boolean;busy:boolean;submit:Submit}){
  const s=view.settings
  const [from,setFrom]=useState(s.from),[to,setTo]=useState(s.to)
  const [erase,setErase]=useState(false)
  async function update(part:Partial<CompanionSettings>){
    await submit({op:'configure',settings:{...s,...part}},'权限和提醒已更新。')
  }
  function toggle(key:'collect'|'decisions'|'recall'|'quiet',label:string,detail:string){
    return <label className="cm-toggle">
      <span><strong>{label}</strong><small>{detail}</small></span>
      <input aria-label={label} type="checkbox" checked={s[key]} disabled={busy} onChange={e=>void update({[key]:e.target.checked})}/>
    </label>
  }
  return <aside className="panel cm-settings">
    <h2><Settings2 size={18}/>整理范围</h2>
    {canChat?toggle('collect','从新对话发现需求','只看我新发的普通消息，跳过电脑模式。'):<p className="live-fine">当前身份可手动添加线索，暂未开放管家对话。</p>}
    {toggle('decisions','从已接受事项发现需求','只提取开启后我确认跟进的职责目标。')}
    {canChat&&toggle('recall','在新对话中引用记忆','仅限已确认的内容，只供本机普通问答参考。')}
    <div className="cm-scope">
      <span><Clock3 size={14}/>{view.nextAt?'每 5 分钟整理一次':'定时整理未开启'}</span>
      {view.lastAt&&<small>上次整理 {time(view.lastAt)}</small>}
      {view.nextAt&&<small>下次整理 {time(view.nextAt)}</small>}
      {view.nextAt&&<button className="text-button" disabled={busy} onClick={()=>void submit({op:'review'},'已按开启的范围整理。')}>立即整理</button>}
    </div>
    {toggle('quiet','勿扰时段','隐藏收件箱角标，保留待确认建议。')}
    {s.quiet&&<div className="cm-quiet">
      <div className="cm-times"><input type="time" aria-label="勿扰开始" value={from} onChange={e=>setFrom(e.target.value)}/><span>至</span><input type="time" aria-label="勿扰结束" value={to} onChange={e=>setTo(e.target.value)}/></div>
      <small>{view.timeZone}{from===to?' · 起止时间须不同':''}</small>
      {(from!==s.from||to!==s.to)&&<button className="btn" disabled={busy||from===to||!from||!to} onClick={()=>void update({from,to})}>保存时段</button>}
    </div>}
    <details className="cm-privacy"><summary><LockKeyhole size={14}/>数据与撤回说明<ChevronDown size={14}/></summary>
      <p>本机按浏览器会话与身份分别保存。关闭收集只影响新内容。待确认与待观察保留 3 天，确认后默认保留 30 天。</p>
      <p>忽略或删除会移除本页原文并保留去重标记 30 天。撤回、修改、到期或停止引用会让已引用旧记忆的对话失效。独立保存的职责和原对话记录仍由各自页面管理。</p>
      {erase?<ConfirmRemoval action={{op:'clear'}} view={view} busy={busy} submit={submit} close={()=>setErase(false)}/>:
      <button className="text-button live-danger" disabled={busy} onClick={()=>setErase(true)}><Trash2 size={14}/>清空并关闭</button>}
    </details>
  </aside>
}

const reason=(item:MemoryItem)=>{
  if(item.kind==='decision')return '你已接受此目标下的跟进，是否保留为关注方向？'
  if(item.status==='observing')return '只提及过一次，先观察。再次提及时会合并到待确认。'
  if(item.kind==='interest'&&item.citations.length>1)return '多次提及同一主题，是否需要持续关注？'
  if(item.kind==='interest')return '你明确提到感兴趣的方向。'
  if(item.kind==='preference')return '确认后，可在本机普通回答中参考这一偏好。'
  if(item.kind==='task')return '你提到一件要做的事，是否需要后续核查？'
  return '你提出持续跟进的意向，可以先核对数据来源和复查周期。'
}
const expiresIn=(days:number)=>new Date(Date.now()+days*86_400_000).toISOString()
const localDate=(s:string)=>{const d=new Date(s);return new Date(+d-d.getTimezoneOffset()*60_000).toISOString().slice(0,16)}

function Card({item,busy,submit,onDraft,view}:{item:MemoryItem;busy:boolean;submit:Submit;onDraft:Props['onDraft'];view:CompanionView}){
  const saved=item.status==='saved'
  const [editing,edit]=useState(false)
  const [text,setText]=useState(item.text)
  const [expiry,setExpiry]=useState(localDate(item.expiresAt))
  const [remove,confirm]=useState<Removal>()
  async function approve(){
    const expiresAt=editing?new Date(expiry).toISOString():expiresIn(30)
    if(await submit({op:'save',id:item.id,text,expiresAt},'已加入个人记忆，不会自动创建职责。'))edit(false)
  }
  async function draft(){
    const view=await submit({op:'draft',id:item.id})
    const current=view?.items.find(e=>e.id===item.id)
    if(!current)return
    const goal=current.kind==='interest'?'持续关注'+current.text:current.text
    onDraft(goal,'')
  }
  return <article className="panel cm-item">
    <div className="live-line">
      <span className={'tag'+(saved?'':item.status==='pending'?' alert':' dim')}>{memoryKinds[item.kind]}</span>
      <small>{time(item.expiresAt)} 到期</small>
    </div>
    {editing?<div className="cm-edit">
      <label>调整内容<textarea aria-label="调整内容" value={text} rows={2} maxLength={240} onChange={e=>setText(e.target.value)}/></label>
      <label>保留到<input type="datetime-local" aria-label="保留到" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
      <div className="actions-row">
        <button className="btn primary" disabled={busy||!expiry||text.trim().length<2} onClick={async()=>{
          if(saved){await approve();return}
          if(await submit({op:'edit',id:item.id,text,expiresAt:new Date(expiry).toISOString()},'已更新建议。'))edit(false)
        }}>{saved?'保存修改':'更新建议'}</button>
        {!saved&&<button className="btn" disabled={busy||!expiry||text.trim().length<2} onClick={approve}>按此期限记住</button>}
        <button className="btn ghost" onClick={()=>{edit(false);setText(item.text);setExpiry(localDate(item.expiresAt))}}>取消</button>
      </div>
    </div>:<><h3>{item.text}</h3>{!saved&&<p className="live-fine">{reason(item)}</p>}</>}
    <details className="cm-proof">
      <summary><Quote size={14}/>查看依据 · {item.citations.length} 条<ChevronDown size={14}/></summary>
      {item.citations.map(c=><blockquote key={c.ref}><small>{sourceLabels[c.source]} · {time(c.at)} · {c.ref.slice(0,8)}</small>{c.quote}</blockquote>)}
    </details>
    {remove&&<ConfirmRemoval action={remove} view={view} busy={busy} submit={submit} close={()=>confirm(undefined)}/>}
    {!editing&&!remove&&<div className="actions-row">
      {item.kind!=='preference'&&item.status!=='observing'&&<button className="btn primary" disabled={busy} onClick={draft}>起草职责<ArrowRight size={14}/></button>}
      {!saved&&<button className={'btn'+(item.kind==='preference'?' primary':'')} disabled={busy} onClick={approve}><BookmarkCheck size={15}/>记住 30 天</button>}
      <button className="btn" disabled={busy} onClick={()=>edit(true)}>编辑</button>
      {saved&&<button className="btn" disabled={busy} onClick={()=>confirm({op:'withdraw',id:item.id})}>撤回记忆</button>}
      <button className="btn ghost" disabled={busy} onClick={()=>saved?confirm({op:'forget',id:item.id}):void submit({op:'forget',id:item.id},'已忽略，30 天内不再重复建议。')}>{saved?'删除':'忽略'}</button>
    </div>}
  </article>
}

export function Companion({actor,sessionRev,onDraft,team}:Props){
  const [view,setView]=useState<CompanionView>()
  const [busy,setBusy]=useState(false),[error,fail]=useState(''),[message,notice]=useState('')
  const [tab,select]=useState<Tab>('pending')
  const [note,setNote]=useState(''),[importing,setImport]=useState(false)
  const ctrl=useRef<AbortController|null>(null),flight=useRef(false),seq=useRef(0)
  const canChat=!!team||actor==='lin'||actor==='director'
  const refresh=useCallback(async()=>{
    const signal=ctrl.current?.signal
    if(!signal||flight.current||signal.aborted)return
    const n=++seq.current
    if(document.hidden){setView(undefined);return}
    try{
      const v=await request<CompanionView>(sessionRev,'',signal)
      if(!signal.aborted&&n===seq.current){setView(v);fail('')}
    }catch{
      if(!signal.aborted&&n===seq.current){setView(undefined);setNote('');fail('无法核对当前身份或收件箱，请重新连接。')}
    }
  },[sessionRev])
  useEffect(()=>{
    ctrl.current=new AbortController()
    void refresh()
    const timer=setInterval(refresh,12_000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{ctrl.current?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[refresh])
  const submit:Submit=async(action,success)=>{
    const signal=ctrl.current?.signal
    if(!view||!signal||signal.aborted||flight.current)return
    flight.current=true
    const n=++seq.current
    setBusy(true);fail('');notice('')
    try{
      const next=await request<CompanionView>(sessionRev,'',signal,{...action,rev:view.rev})
      if(signal.aborted||n!==seq.current)return
      setView(next)
      window.dispatchEvent(new Event(changed))
      if(success)notice(success+(next.removedTurns===undefined?'':'已清除 '+next.removedTurns+' 轮相关对话。'))
      return next
    }catch(e){
      if(signal.aborted)return
      const code=(e as {code?:number}).code
      if(!code||[401,403,409].includes(code)){setView(undefined);setNote('')}
      fail((e as Error).message)
    }finally{flight.current=false;if(!signal.aborted)setBusy(false)}
  }
  if(!view)return <div className="panel no-access">{error?<><p role="alert">{error}</p><button className="btn" onClick={refresh}>重新读取</button></>:'正在核对个人收件箱…'}</div>
  const pending=view.items.filter(e=>e.status==='pending')
  const filtered=view.items.filter(e=>e.status===tab)
  async function add(){
    const v=await submit({op:'add',text:note})
    if(!v)return
    const added=v.items.find(e=>e.citations.some(c=>c.quote===note.trim()))
    setNote('')
    select(added?.status??'pending')
    notice(added?.status==='observing'?'只看到一次提及，已放入待观察。':'已核对，相同主题会合并显示。')
  }
  return <div className="live-page cm-page">
    <div className="page-header"><h1>管家收件箱</h1>
      <span className="cm-owner"><LockKeyhole size={14}/>{people[actor][0]} · 仅本人可见</span>
    </div>
    <div className="cm-columns">
      <div className="live-stack">
        <section className="panel cm-intake">
          <div className="live-line"><h2><Inbox size={19}/>{pending.length?pending.length+' 条建议等你确认':'有哪些事值得持续关注？'}</h2>
            {view.quiet&&<span className="cm-owner"><BellOff size={14}/>勿扰中</span>}</div>
          <p className="live-fine">从自己的对话和决定中发现线索。你确认后，管家才能在以后的回答中引用。</p>
          <div className="cm-compose">
            <input aria-label="补充本人需求" placeholder="我想了解机械臂的维护成本" value={note} maxLength={240} onChange={e=>setNote(e.target.value)}
              onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&note.trim().length>=2)void add()}}/>
            <button className="btn primary" disabled={busy||note.trim().length<2} onClick={add}><Plus size={16}/>添加线索</button>
          </div>
          <div className="live-line"><button className="text-button" aria-expanded={importing} onClick={()=>setImport(!importing)}><History size={15}/>整理近期记录</button>
            {canChat&&<a className="text-button" href="#/assistant">和管家对话<ArrowRight size={14}/></a>}</div>
          {importing&&<div className="cm-once">
            <p>仅这一次，在本机读取最近 14 天{canChat?'当前对话最后 20 轮中的本人普通消息，以及':''}本人已接受或办结事项的职责目标。不读取管家回答、网页原文或回执。</p>
            <div className="actions-row">
              <button className="btn primary" disabled={busy} onClick={async()=>{
                const next=await submit({op:'recent'},'整理完毕。只提及一次的主题会保留在待观察。')
                if(next){setImport(false);select(next.items.some(i=>i.status==='pending')?'pending':'observing')}
              }}>允许本次整理</button>
              <button className="btn" onClick={()=>setImport(false)}>取消</button>
            </div>
          </div>}
        </section>
        {(error||message)&&<div className={error?'live-error':'live-notice'} role={error?'alert':'status'}>{error||message}</div>}
        <div className="cm-tabs" role="group" aria-label="筛选记录">
          {(Object.keys(tabs) as Tab[]).map(key=><button key={key} aria-pressed={tab===key} onClick={()=>{select(key);notice('');fail('')}}>
            {tabs[key]}<b>{view.items.filter(e=>e.status===key).length}</b></button>)}
        </div>
        {filtered.length?filtered.map(e=><Card key={[e.id,e.text,e.expiresAt,e.status].join('/')} view={view} item={e} busy={busy} submit={submit} onDraft={onDraft}/>):
          <div className="panel cm-empty">
            <span>{tab==='saved'?<BookmarkCheck/>:<FileText/>}</span>
            <h3>{{pending:'没有待确认的建议',observing:'尚未发现需要观察的主题',saved:'还没有确认的记忆'}[tab]}</h3>
            <p className="live-fine">{tab==='pending'?'写下一句偏好、待办或跟进意向，也可以选择自动整理的范围。':tab==='saved'?'点击建议中的「记住 30 天」，也可以在编辑中自选到期时间。':'同一兴趣被提及两次后，管家会将它移到待确认。'}</p>
          </div>}
        <p className="cm-footer">起草职责只打开编辑页。你补充资料并确认创建后，管家才会开始调查。</p>
      </div>
      <Settings key={view.settings.from+view.settings.to} view={view} canChat={canChat} busy={busy} submit={submit}/>
    </div>
  </div>
}
