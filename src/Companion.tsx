import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {offerWatch,watchPlan} from './watch-intent.ts'
import {calendarLabel,calendarStamp,isCalendarSchedule} from '../shared/live-calendar.ts'
import {companionGoal,inboxLimit,type CompanionOrigin,type CompanionProgress} from '../shared/companion.ts'
import {useCallback,useEffect,useRef,useState} from 'react'
import {AlarmClock,ArrowRight,BellOff,BookmarkCheck,CalendarClock,Check,ChevronDown,Clock3,FileText,History,Inbox,LockKeyhole,Plus,Quote,Search,Settings2,Trash2,X} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import {isCompanionPending,isCompanionScheduled,maxReminderDelay,memoryKinds,reminderExpiry,restoredExpiry,sourceLabels,type CompanionAction,type CompanionSettings,type CompanionView,type MemoryItem} from '../shared/companion.ts'
import './live.css'
import './companion.css'

type Props={actor:Actor;sessionRev:number;team?:boolean}
type Tab=MemoryItem['status']|'scheduled'|'started'
const tabs={pending:'待确认',scheduled:'已安排',started:'已建职责',saved:'已记住',observing:'待观察'} as const
const time=(s:string|number)=>{
  const d=new Date(s)
  return d.toLocaleString('zh-CN',{year:d.getFullYear()!==new Date().getFullYear()?'numeric':undefined,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
}
const routeItem=()=>new URLSearchParams(location.hash.split('?')[1]).get('item')
function showSettings(){
  const panel=document.getElementById('cm-settings')
  panel?.focus({preventScroll:true})
  panel?.scrollIntoView({block:'start'})
}
function routeTab():Tab{
  const raw=new URLSearchParams(location.hash.split('?')[1]).get('tab')
  return raw&&Object.hasOwn(tabs,raw)?raw as Tab:'pending'
}
function queue(item:MemoryItem,now:number):Tab|undefined{
  if(isCompanionScheduled(item,now))return 'scheduled'
  if(item.status!=='pending')return item.status
  if(isCompanionPending(item,now))return 'pending'
  if(item.progress)return 'started'
}
const ordered=(a:MemoryItem,b:MemoryItem)=>a.remindAt&&b.remindAt?
  a.remindAt.localeCompare(b.remindAt):a.remindAt?-1:b.remindAt?1:0
const changed='companion:changed'
type Submit=(cmd:CompanionAction,success?:string)=>Promise<CompanionView|undefined>

async function request<T>(revision:number,suffix:string,signal:AbortSignal,body?:object):Promise<T>{
  const res=await workspaceFetch('/v1/companion'+suffix,{method:body?'POST':'GET',cache:'no-store',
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
  return data?.sessionRev===sessionRev&&data.count>0?<b className="live-badge" aria-label={data.count+' 条收件箱事项待确认'}>{data.count}</b>:null
}

type Removal={op:'clear'}|{op:'withdraw'|'forget';id:string}
function ConfirmRemoval({action,view,busy,submit,close}:{action:Removal;view:CompanionView;busy:boolean;submit:Submit;close:()=>void}){
  const [history,include]=useState(false)
  const [version]=useState({inbox:view.rev,chat:view.historyRev})
  const stale=version.inbox!==view.rev||history&&version.chat!==view.historyRev
  const linked=action.op==='withdraw'&&view.items.some(item=>item.id===action.id&&item.progress)
  const labels={
    clear:['清空当前身份的全部收件箱内容，关闭自动收集与引用。此操作不可恢复。','确认清空','已清空并停止自动整理与引用。'],
    withdraw:linked?['这条建议在「已建职责」保留，不再用于新回答。原职责继续按已有设置运行。','确认撤回','已撤回记忆，原职责保持不变。']:
      ['这条记忆将回到待确认，保留原始依据，不再用于新回答。','确认撤回','已撤回，回到待确认。'],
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

function Settings({view,canChat,busy,submit,team}:{view:CompanionView;canChat:boolean;busy:boolean;submit:Submit;team?:boolean}){
  const s=view.settings
  const offerCodex=view.canShareRecall&&!s.planningRecall
  const [from,setFrom]=useState(s.from),[to,setTo]=useState(s.to)
  const [erase,setErase]=useState(false)
  async function update(part:Partial<CompanionSettings>){
    const settings={...s,...part}
    if(part.externalRecall){
      settings.recall=true
      settings.planningRecall=true
    }
    if(!s.recall&&part.recall&&!part.externalRecall)delete settings.externalRecall
    if(part.recall===false&&settings.externalRecall)settings.externalRecall=false
    if(!settings.externalRecall)delete settings.planningRecall
    await submit({op:'configure',settings},'权限和提醒已更新。')
  }
  function toggle(key:'collect'|'autoSave'|'decisions'|'recall'|'externalRecall'|'planningRecall'|'quiet',label:string,detail:string){
    return <label className="cm-toggle">
      <span><strong>{label}</strong><small id={'cm-info-'+key}>{detail}</small></span>
      <input aria-label={label} aria-describedby={'cm-info-'+key} type="checkbox" checked={!!s[key]} disabled={busy} onChange={e=>void update({[key]:e.target.checked})}/>
    </label>
  }
  return <aside className="panel cm-settings" id="cm-settings" tabIndex={-1} aria-label="整理范围与提醒">
    <h2><Settings2 size={18}/>整理范围</h2>
    {canChat&&!team&&!(s.collect&&s.autoSave&&s.recall)&&<div className="cm-once">
      <p id="cm-local-setup">整理新对话，在本机记住称呼、职责和回答偏好 30 天。
        {s.recall&&s.externalRecall?s.planningRecall?'你已允许 Codex 引用自动记住的内容。':'保留原有的 Codex 授权，仅限手动确认的记忆。':'联网引用仍关闭。'}</p>
      {offerCodex&&<p id="cm-codex-setup">同时允许 Codex 引用后，每次可联网发送最多 8 条相关记忆。选工具时仅参考职责和偏好。</p>}
      <div className="actions-row">
        <button type="button" className="btn primary" aria-describedby="cm-local-setup" disabled={busy}
          onClick={()=>void update({collect:true,autoSave:true,recall:true})}>
          <BookmarkCheck size={15}/>开启本地记忆</button>
        {offerCodex&&<button type="button" className="btn" aria-describedby="cm-local-setup cm-codex-setup" disabled={busy}
          onClick={()=>void update({collect:true,autoSave:true,externalRecall:true})}>开启并允许 Codex 引用</button>}
      </div>
    </div>}
    {canChat?toggle('collect','从新对话发现需求','只看你新发的普通消息，跳过网页工作区的操作。'):<p className="live-fine">当前身份可手动添加线索，暂未开放管家对话。</p>}
    {canChat&&!team&&s.collect&&toggle('autoSave','自动记住称呼与偏好','明确说出的称呼、职责和回答偏好保留 30 天。可在「已记住」中撤回。')}
    {toggle('decisions','从已接受事项发现需求','只读取开启后你确认跟进的职责目标。')}
    {canChat&&toggle('recall','在新对话中引用记忆',s.externalRecall?'关闭后，Codex 也会停止引用记忆。':'本机回答可使用最多 8 条相关记忆。')}
    {canChat&&!team&&view.canShareRecall&&toggle('externalRecall','允许 Codex 引用记忆',
      s.externalRecall&&!s.planningRecall?'当前仅联网发送最多 4 条手动确认的记忆，用于普通问答。':
        '开启后，普通问答和选择工具时可联网发送最多 8 条相关记忆，含自动记住的内容。不会增加操作权限。')}
    {canChat&&!team&&view.canShareRecall&&s.externalRecall&&toggle('planningRecall','同时用于选择工具',
      s.planningRecall?'关闭后仅供普通问答使用，限 4 条手动确认的记忆。':'开启后，问答和选择工具均可引用最多 8 条记忆，含自动记住的内容。')}
    <div className="cm-scope">
      <span><Clock3 size={14}/>{s.decisions?'每 5 分钟整理一次':s.collect?'新对话保存时整理':'自动整理未开启'}</span>
      {view.lastAt&&<small>上次整理 {time(view.lastAt)}</small>}
      {s.decisions&&view.nextAt&&<small>下次整理 {time(view.nextAt)}</small>}
      {s.decisions&&view.nextAt&&<button className="text-button" disabled={busy} onClick={()=>void submit({op:'review'},'已按开启的范围整理。')}>立即整理</button>}
    </div>
    {toggle('quiet','勿扰时段','隐藏普通建议和外部通知。你约好的提醒到点仍在站内显示。')}
    {s.quiet&&<div className="cm-quiet">
      <div className="cm-times"><input type="time" aria-label="勿扰开始" value={from} onChange={e=>setFrom(e.target.value)}/><span>至</span><input type="time" aria-label="勿扰结束" value={to} onChange={e=>setTo(e.target.value)}/></div>
      <small>{view.timeZone}{from===to?' · 起止时间须不同':''}</small>
      {(from!==s.from||to!==s.to)&&<button className="btn" disabled={busy||from===to||!from||!to} onClick={()=>void update({from,to})}>保存时段</button>}
    </div>}
    <details className="cm-privacy"><summary><LockKeyhole size={14}/>数据与撤回说明<ChevronDown size={14}/></summary>
      <p>{team?'同一岗位已配对的设备共享本页记录。':'本机按浏览器会话与身份分别保存。'}关闭收集只影响新内容。建议默认保留 3 天，记忆默认保留 30 天。设置提醒时，可确认将建议和依据保留至提醒后至少 24 小时。</p>
      <p>忽略或删除会移除本页原文并保留去重标记 30 天。撤回、修改、到期或变更引用范围会隐藏相关旧问答，其他问答保留。独立保存的职责和原对话记录仍由各自页面管理。</p>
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
const localDate=(s:string|number)=>{const d=new Date(s);return new Date(+d-d.getTimezoneOffset()*60_000).toISOString().slice(0,16)}

// Only unfinished form values survive a temporary loss of visibility. Never
// retain an approval, deletion consent, or a snapshot for display while offline.
type FormDraft={mode:'edit';text:string;expiry:string}|{mode:'remind';value?:string}
type Forms=Map<string,FormDraft>
// PostgreSQL JSONB can return citation keys in a different order from an
// in-memory create response. Compare explicit values, including the evidence.
const recordVersion=(i:MemoryItem)=>JSON.stringify([i.id,i.kind,i.status,i.createdAt,i.text,i.expiresAt,i.originalExpiresAt,i.remindAt,
  i.citations.map(c=>[c.source,c.ref,c.at,c.quote])])
type CardProps={item:MemoryItem;busy:boolean;submit:Submit;onDraft:(goal:string,origin:CompanionOrigin)=>void;view:CompanionView;select:(tab:Tab)=>void;forms:Forms}
function Reminder({item,view,busy,submit,close,select,forms}:Omit<CardProps,'onDraft'>&{close:()=>void}){
  const now=Date.parse(view.asOf)
  const scheduled=isCompanionScheduled(item,now)
  const sources=item.citations.map(c=>c.ref).join('|')
  const [originalSources]=useState(sources)
  const stale=originalSources!==sources
  const [shortcuts]=useState(()=>{
    const tomorrow=new Date(now)
    tomorrow.setDate(tomorrow.getDate()+1)
    tomorrow.setHours(9,0,0,0)
    return [
      ...(item.suggestedAt?[{label:'按原话',value:localDate(item.suggestedAt)}]:[]),
      {label:'1 小时后',value:localDate(Math.ceil(now/60_000)*60_000+3_600_000)},
      {label:'明早 9 点',value:localDate(+tomorrow)},
    ].filter((option,index,list)=>list.findIndex(other=>option.value===other.value)===index)
  })
  const version=recordVersion(item)
  const [value,change]=useState(()=>{
    const prior=forms.get(version)
    return prior?.mode==='remind'&&prior.value!==undefined?prior.value:scheduled?localDate(item.remindAt):shortcuts[0].value
  })
  function setValue(value:string){
    if(stale)return
    forms.set(version,{mode:'remind',value})
    change(value)
  }
  const at=Date.parse(value)
  const valid=at>now&&at<=now+maxReminderDelay&&localDate(at)===value
  const unchanged=scheduled&&at===Date.parse(item.remindAt)
  const end=reminderExpiry(item,at)
  const save=async()=>{
    if(!valid||busy||unchanged||stale)return
    const next=await submit({op:'remind',id:item.id,remindAt:new Date(at).toISOString(),expiresAt:new Date(end).toISOString()},
      '已安排站内提醒，到点回到待确认。')
    if(next){close();select('scheduled')}
  }
  return <div className="cm-schedule" role="group" aria-label="安排站内提醒">
    <div className="live-line"><strong><CalendarClock size={16}/>{scheduled?'修改提醒时间':'什么时候再看？'}</strong>
      <small>{Intl.DateTimeFormat().resolvedOptions().timeZone}</small></div>
    <div className="actions-row cm-shortcuts">{shortcuts.map(x=>
      <button key={x.label} aria-pressed={value===x.value} disabled={busy||stale} onClick={()=>setValue(x.value)}>{x.label}</button>)}</div>
    <input type="datetime-local" aria-label="提醒时间" min={localDate(now+60_000)} max={localDate(now+maxReminderDelay)}
      disabled={busy||stale} value={value} onChange={e=>setValue(e.target.value)}/>
    {stale?<p role="alert">依据有变化，请取消后重新核对提醒时间。</p>:
      valid?<p>建议和依据保留至 <strong>{time(end)}</strong>。只在站内提醒，不会加入记忆或开始调查。{view.settings.quiet?'勿扰时段也会在主页和对话里提示。':''}</p>:
      <p role="alert">请选择未来 30 天内的有效时间。</p>}
    <div className="actions-row">
      <button className="btn primary" disabled={busy||!valid||unchanged||stale} onClick={save}><Check size={15}/>{scheduled?'确认改期':'确认提醒'}</button>
      <button className="btn ghost" disabled={busy} onClick={close}>取消</button>
    </div>
  </div>
}

const phase={queued:'等待首次检查',running:'正在复查',active:'持续跟进',paused:'已暂停',revoked:'已撤销',failed:'复查失败',deleted:'原职责已删除'}
const progressReason={due:'已到核查时间，请查看原职责。',changes:'上次检查记录了变化，请核对结果。',quiet:'最近一次检查已完成。',error:'复查遇到问题，请检查原职责的资料与授权。',updated:'建议或职责目标已修改，请核对当前内容。',permission:'文件授权已失效，请到原职责重新选择资料并授权。'}
function cycle(n:number){
  if(n===10080)return '每周'
  if(n===1440)return '每天'
  if(n===60)return '每小时'
  return n%60===0?'每 '+n/60+' 小时':'每 '+n+' 分钟'
}
function Progress({progress:p}:{progress:CompanionProgress}){
  const stopped=p.status==='paused'||p.status==='revoked'||p.status==='deleted'
  const plan=isCalendarSchedule(p.calendar)?p.calendar:undefined
  const display=(date:string)=>plan?calendarStamp(Date.parse(date),plan.timeZone):time(date)
  return <section className="cm-progress" aria-label="已转入的职责">
    <div className="live-line">
      <strong><Clock3 size={15}/>{phase[p.status]}{!stopped&&!plan&&p.minutes?' · '+cycle(p.minutes):''}{plan&&p.checks?' · 共 '+p.checks+' 次':''}</strong>
      {p.job&&<a className="text-button" href={'#/live?job='+encodeURIComponent(p.job)}>查看原职责<ArrowRight size={14}/></a>}
    </div>
    {plan&&<p>{calendarLabel(plan)}</p>}
    {p.reason==='updated'?<p>{progressReason.updated}</p>:<>
      {p.checkedAt&&<p>最近复查　{display(p.checkedAt)}{!plan&&p.checks?' · 共 '+p.checks+' 次':''}</p>}
      {!stopped&&p.nextAt&&<p>下次复查　{display(p.nextAt)}</p>}
      {!stopped&&p.reason&&p.reason!=='quiet'&&<p>{progressReason[p.reason]}</p>}
    </>}
    {!stopped&&<small>本机服务在线时，关闭页面后仍会复查。建议过期或移除后，可在「主动调查」继续查看。</small>}
    {p.status==='paused'&&<small>{p.reason==='permission'?progressReason.permission:'请到原职责核对资料并恢复复查。'}</small>}
  </section>
}

function Card({item,busy,submit,onDraft,view,select,forms}:CardProps){
  const saved=item.status==='saved'
  const stopped=item.progress?.status==='revoked'||item.progress?.status==='deleted'
  const [again,restart]=useState(false)
  const now=Date.parse(view.asOf)
  const scheduled=isCompanionScheduled(item,now)
  const due=!!item.remindAt&&!scheduled
  const version=recordVersion(item)
  const initial=forms.get(version)
  const [scheduling,schedule]=useState(initial?.mode==='remind')
  const [editor,edit]=useState(()=>initial?.mode==='edit'?{...initial,version}:undefined)
  const editing=editor?.version===version
  const text=editing?editor.text:item.text
  const expiry=editing?editor.expiry:localDate(item.expiresAt)
  function update(text:string,expiry:string){
    forms.set(version,{mode:'edit',text,expiry})
    edit({mode:'edit',text,expiry,version})
  }
  function discard(){forms.delete(version);edit(undefined);schedule(false)}
  const [remove,confirm]=useState<Removal>()
  async function approve(){
    const expiresAt=editing?new Date(expiry).toISOString():expiresIn(30)
    if(await submit({op:'save',id:item.id,text,expiresAt},'已加入个人记忆，不会自动创建职责。'))discard()
  }
  async function cancelReminder(){
    const result=await submit({op:'unschedule',id:item.id},item.progress?'已取消站内提醒，原职责保持不变。':'已取消提醒，建议留在待确认。')
    if(result)select(item.progress?'started':'pending')
  }
  async function draft(replace=false){
    const view=await submit({op:'draft',id:item.id,...replace?{restart:true as const}:{}})
    const current=view?.items.find(e=>e.id===item.id)
    if(!current||view?.draft?.id!==item.id)return
    onDraft(companionGoal(current),view.draft)
  }
  const reminderFirst=!!item.remindAt||item.kind==='task'
  const reminder=item.status==='pending'&&<button className={reminderFirst?'btn primary':'btn'} disabled={busy} onClick={()=>{forms.set(version,{mode:'remind'});schedule(true)}}>
    <AlarmClock size={15}/>{scheduled?'改期':due?'再次提醒':'稍后提醒'}</button>
  return <article id={'cm-item-'+item.id} tabIndex={-1} className={'cm-item'+(due?' cm-due':'')}>
    <div className="live-line">
      <div className="cm-kind"><span>{memoryKinds[item.kind]}</span>
        {item.localOnly&&item.remindAt&&<strong>仅站内</strong>}
        {item.automatic&&<strong>自动记住</strong>}
        {item.remindAt&&<strong><AlarmClock size={14}/>{due?'已到提醒时间':'提醒'} · {time(item.remindAt)}</strong>}
      </div>
      <small>保留至 {time(item.expiresAt)}</small>
    </div>
    {editing?<div className="cm-edit">
      <label>调整内容<textarea aria-label="调整内容" value={text} rows={2} maxLength={240} onChange={e=>update(e.target.value,expiry)}/></label>
      <label>保留到<input type="datetime-local" aria-label="保留到" value={expiry} onChange={e=>update(text,e.target.value)}/></label>
      <div className="actions-row">
        <button className="btn primary" disabled={busy||!expiry||text.trim().length<2} onClick={async()=>{
          if(saved){await approve();return}
          if(await submit({op:'edit',id:item.id,text,expiresAt:new Date(expiry).toISOString()},'已更新建议。'))discard()
        }}>{saved?'保存修改':'更新建议'}</button>
        {!saved&&<button className="btn" disabled={busy||!expiry||text.trim().length<2} onClick={approve}>按此期限记住</button>}
        <button className="btn ghost" onClick={discard}>取消</button>
      </div>
    </div>:<div className="cm-content">
      <h3>{item.text}</h3>
      {!saved&&(!item.progress||item.remindAt)&&<p className="live-fine">{scheduled?'到点后将回到待确认。'+(restoredExpiry(item,now)!==Date.parse(item.expiresAt)?'现在取消会将保留期缩短至 '+time(restoredExpiry(item,now))+'。':''):
        due?'这是你安排的站内提醒。核对后可移除时间，或再次提醒。':
        item.suggestedAt?'从原话识别到 '+time(item.suggestedAt)+'，确认后才会提醒。':reason(item)}</p>}
    </div>}
    {item.progress&&<Progress progress={item.progress}/>}
    {item.kind==='decision'&&[...new Set(item.citations.filter(c=>c.source==='decision').map(c=>c.ref.split(':')[0]))]
      .map((id,i,list)=><a className="text-button" key={id} href={'#/live?job='+encodeURIComponent(id)}>
        查看来源职责{list.length>1?' '+(i+1):''}<ArrowRight size={14}/></a>)}
    <details className="cm-proof">
      <summary><Quote size={14}/>查看依据 · {item.citations.length} 条<ChevronDown size={14}/></summary>
      {item.citations.map(c=><blockquote key={c.ref}><small>{sourceLabels[c.source]} · {time(c.at)} · {c.ref.slice(0,8)}</small>{c.quote}</blockquote>)}
    </details>
    {remove&&<ConfirmRemoval action={remove} view={view} busy={busy} submit={submit} close={()=>confirm(undefined)}/>}
    {scheduling&&<Reminder item={item} view={view} busy={busy} submit={submit} select={select} forms={forms} close={discard}/>}
    {again&&stopped&&<div className="cm-once">
      <p>重新起草只带入原建议和建议周期。旧资料和授权不会恢复，仍需在主动调查里确认创建。</p>
      <div className="actions-row">
        <button className="btn primary" disabled={busy} onClick={()=>void draft(true)}>确认重新起草</button>
        <button className="btn" disabled={busy} onClick={()=>restart(false)}>取消</button>
      </div>
    </div>}
    {!editing&&!remove&&!scheduling&&!(again&&stopped)&&<div className="actions-row cm-actions">
      {reminderFirst&&reminder}
      {item.remindAt&&<button className="btn" disabled={busy} onClick={cancelReminder}>{scheduled?'取消提醒':'移除时间'}</button>}
      {!scheduled&&!item.progress&&item.kind!=='decision'&&item.kind!=='preference'&&item.status!=='observing'&&<button className={reminderFirst?'btn':'btn primary'} disabled={busy} onClick={()=>void draft()}>起草职责<ArrowRight size={14}/></button>}
      {!scheduled&&stopped&&<button className="btn primary" disabled={busy} onClick={()=>restart(true)}>重新起草</button>}
      {!scheduled&&!saved&&<button className={item.kind==='preference'&&!due?'btn primary':'btn'} disabled={busy} onClick={approve}><BookmarkCheck size={15}/>记住 30 天</button>}
      {!reminderFirst&&reminder}
      {!item.remindAt&&<button className="btn ghost" disabled={busy} onClick={()=>update(item.text,localDate(item.expiresAt))}>编辑</button>}
      {saved&&<button className="btn" disabled={busy} onClick={()=>confirm({op:'withdraw',id:item.id})}>撤回记忆</button>}
      <button className="btn ghost" disabled={busy} onClick={()=>saved?confirm({op:'forget',id:item.id}):void submit({op:'forget',id:item.id},'已忽略，30 天内不再重复建议。')}>{saved?'删除':'忽略'}</button>
    </div>}
  </article>
}

export function Companion({actor,sessionRev,team}:Props){
  const [view,setView]=useState<CompanionView>()
  const [busy,setBusy]=useState(false),[error,fail]=useState(''),[message,notice]=useState('')
  const [tab,setTab]=useState<Tab>(routeTab)
  const [target,setTarget]=useState(routeItem)
  const jumpToSettings=useRef(new URLSearchParams(location.hash.split('?')[1]).get('settings')==='1')
  const [search,setSearch]=useState('')
  const [note,setNote]=useState(''),[importing,setImport]=useState(false)
  const [owner]=useState(workspaceOwner)
  const [forms]=useState<Forms>(()=>new Map())
  const input=useRef<HTMLInputElement>(null)
  const ctrl=useRef<AbortController|null>(null),flight=useRef(false),seq=useRef(0)
  const canChat=!!team||actor==='lin'||actor==='director'
  function select(next:Tab){
    setTab(next);setTarget(null);setSearch('')
    if(location.hash.split('?')[0]==='#/companion'){
      history.replaceState(history.state,'','#/companion'+(next==='pending'?'':'?tab='+next))
    }
  }
  useEffect(()=>{
    if(view&&jumpToSettings.current){
      jumpToSettings.current=false
      showSettings()
    }
  },[view])
  useEffect(()=>{
    function route(){setTab(routeTab());setTarget(routeItem());setSearch('')}
    window.addEventListener('hashchange',route)
    return ()=>window.removeEventListener('hashchange',route)
  },[])
  useEffect(()=>{
    if(!target||!view)return
    const item=view.items.find(e=>e.id===target)
    const next=item&&queue(item,Date.parse(view.asOf))
    if(next&&next!==tab){setTab(next);return}
    const card=item&&document.getElementById('cm-item-'+item.id)
    if(card){
      card.focus({preventScroll:true})
      card.scrollIntoView({block:'center'})
    }else notice('提醒已过期或已移除。')
    setTarget(null)
  },[tab,target,view])
  useEffect(()=>{
    if(!message)return
    const clear=window.setTimeout(()=>notice(''),7000)
    return ()=>window.clearTimeout(clear)
  },[message])
  const hide=useCallback((denied=false)=>{
    setView(undefined);setImport(false);notice('')
    if(denied||owner!==workspaceOwner()){
      forms.clear();setNote('');setSearch('')
    }
  },[forms,owner])
  const accept=useCallback((next:CompanionView)=>{
    if(owner!==workspaceOwner()){hide(true);return}
    const live=new Set(next.items.filter(i=>Date.parse(i.expiresAt)>Date.parse(next.asOf)).map(recordVersion))
    for(const key of forms.keys())if(!live.has(key))forms.delete(key)
    if(document.hidden){hide();return}
    setView(next);fail('')
  },[forms,owner,hide])
  const refresh=useCallback(async()=>{
    const signal=ctrl.current?.signal
    if(!signal||signal.aborted)return
    if(document.hidden){if(!flight.current)++seq.current;hide();return}
    if(flight.current)return
    const n=++seq.current
    try{
      const v=await request<CompanionView>(sessionRev,'',signal)
      if(!signal.aborted&&n===seq.current)accept(v)
    }catch(e){
      if(!signal.aborted&&n===seq.current){
        hide([401,403,409].includes((e as {code?:number}).code??0))
        fail('无法核对当前身份或收件箱，请重新连接。')
      }
    }
  },[sessionRev,accept,hide])
  useEffect(()=>{
    ctrl.current=new AbortController()
    void refresh()
    const timer=setInterval(refresh,12_000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{ctrl.current?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[refresh])
  useEffect(()=>{
    if(!view)return
    // Request a fresh authorised view when a deadline falls before the next
    // poll. A client timer must never restore an item from a stale snapshot.
    const now=Date.parse(view.asOf)
    const next=Math.min(...view.items.flatMap(item=>isCompanionScheduled(item,now)?
      [Date.parse(item.remindAt),Date.parse(item.expiresAt)]:[Date.parse(item.expiresAt)]))
    if(!(next>now&&next-now<12_000))return
    const timer=window.setTimeout(()=>{
      void refresh()
      window.dispatchEvent(new Event(changed))
    },next-now+20)
    return ()=>window.clearTimeout(timer)
  },[refresh,view])
  const submit:Submit=async(action,success)=>{
    const signal=ctrl.current?.signal
    if(!view||!signal||signal.aborted||flight.current)return
    flight.current=true
    const n=++seq.current
    setBusy(true);fail('');notice('')
    try{
      const next=await request<CompanionView>(sessionRev,'',signal,{...action,rev:view.rev})
      if(signal.aborted||n!==seq.current)return
      if(owner!==workspaceOwner()){hide(true);return}
      if(action.op==='clear'){forms.clear();setNote('');setSearch('')}
      accept(next)
      window.dispatchEvent(new Event(changed))
      if(next.overflow)notice('收件箱已满，有些线索未能收录。请腾出空间后再整理。')
      else if(success)notice(success+(next.removedTurns===undefined?'':'已清除 '+next.removedTurns+' 轮相关对话。'))
      return next
    }catch(e){
      if(signal.aborted)return
      const code=(e as {code?:number}).code
      if(!code||code>=500||[401,403,409].includes(code))hide(!!code&&[401,403,409].includes(code))
      fail((e as Error).message)
    }finally{flight.current=false;if(!signal.aborted)setBusy(false)}
  }
  if(!view)return <div className="panel no-access">{error?<><p role="alert">{error}</p><button className="btn" onClick={refresh}>重新读取</button></>:'正在核对个人收件箱…'}</div>
  const now=Date.parse(view.asOf)
  const lists:Record<Tab,MemoryItem[]>={pending:[],scheduled:[],started:[],observing:[],saved:[]}
  for(const item of view.items){
    const key=queue(item,now)
    if(key)lists[key].push(item)
    if(item.progress&&key!=='started')lists.started.push(item)
  }
  const query=search.trim().normalize('NFKC').toLowerCase()
  const filtered=lists[tab].filter(e=>!query||
    [e.text,memoryKinds[e.kind],...e.citations.map(c=>c.quote)].some(t=>t.normalize('NFKC').toLowerCase().includes(query))).sort(ordered)
  const pending=lists.pending
  const due=pending.filter(i=>i.remindAt).length
  async function add(){
    const v=await submit({op:'add',text:note})
    if(!v)return
    const added=v.items.find(e=>e.id===v.addedId)
    const target=added&&queue(added,Date.parse(v.asOf))
    setNote('')
    select(target??'pending')
    notice(target==='observing'?'只看到一次提及，已放入待观察。':target==='scheduled'?'这条建议已有提醒，原有时间保留。':
      target==='started'?'这条建议已转入职责，请查看原进度。':target==='saved'?'这条内容已记住。':added&&added.citations.length>1?'已合并相同主题，可展开查看依据。':'')
  }
  function onDraft(goal:string,companion:CompanionOrigin){
    if(owner===workspaceOwner())offerWatch({goal,urls:[],...watchPlan(goal),companion},sessionRev,actor)
  }
  function example(text:string){setNote(text);input.current?.focus()}
  const empty={
    pending:['没有待确认的建议',lists.scheduled.length?'已安排的建议到点会出现在这里。':'写下一句偏好、待办或跟进意向，也可以选择自动整理的范围。'],
    scheduled:['暂无待提醒的建议','在「待确认」里点「稍后提醒」。到点后，原建议会回到待确认。'],
    started:['还没有从这里创建的职责','选择建议并起草职责。到主动调查中补充资料、确认创建后，可在这里找回进度。'],
    saved:['还没有确认的记忆','点击建议中的「记住 30 天」，也可以在编辑中自选到期时间。'],
    observing:['尚未发现需要观察的主题','同一兴趣被提及两次后，管家会将它移到待确认。'],
  }[tab]
  return <div className="live-page cm-page">
    <div className="page-header"><h1>管家收件箱</h1>
      <div className="cm-header-info">
        <span className="cm-owner"><LockKeyhole size={14}/>{people[actor][0]} · {team?'同岗设备可见':'仅本人可见'}</span>
        <button className="text-button cm-jump" aria-controls="cm-settings" onClick={showSettings}><Settings2 size={15}/>整理范围</button>
      </div>
    </div>
    <div className="cm-columns">
      <div className="live-stack cm-main">
        <section className="panel cm-intake">
          <div className="live-line"><h2><Inbox size={19}/>{pending.length?pending.length+' 条建议等你确认':lists.scheduled.length?lists.scheduled.length+' 条提醒已安排':
            lists.started.length?lists.started.length+' 条建议已建立职责':'有什么想让管家记得？'}</h2>
            {view.quiet&&<span className="cm-owner"><BellOff size={14}/>勿扰中</span>}</div>
          {view.items.length>=inboxLimit&&<p role="status" className="live-fine">
            收件箱已满（{view.items.length}/{inboxLimit}）。已有记忆和提醒会保留。请先移除不需要的条目，再点「整理近期记录」补收对话线索。
          </p>}
          <div className="cm-compose">
            <input ref={input} aria-label="补充本人需求" placeholder={view.items.length?'写下一句待办、关注或偏好':'明天上午九点提醒我核对交期'} value={note} maxLength={240} disabled={busy} onChange={e=>setNote(e.target.value)}
              onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&note.trim().length>=2)void add()}}/>
            <button className="btn primary" disabled={busy||note.trim().length<2} onClick={add}><Plus size={16}/>添加线索</button>
          </div>
          {!view.items.length&&!note&&<div className="cm-samples"><small>试填一句</small>
            <button disabled={busy} onClick={()=>example('明天上午九点提醒我核对交期')}>定时提醒</button>
            <button disabled={busy} onClick={()=>example('我喜欢先看结论再看依据')}>回答偏好</button>
            <button disabled={busy} onClick={()=>example('请每天跟进机械臂的维护成本')}>持续跟进</button>
          </div>}
          <div className="live-line"><button className="text-button" aria-expanded={importing} onClick={()=>setImport(!importing)}><History size={15}/>整理近期记录</button>
            {canChat&&<a className="text-button" href="#/assistant">和管家对话<ArrowRight size={14}/></a>}</div>
          {importing&&<div className="cm-once">
            <p>仅这一次，在本机读取最近 14 天{canChat?'当前对话最后 20 轮中的本人普通消息，以及':''}本人已接受或办结事项的职责目标。不读取管家回答、网页原文或回执。</p>
            <div className="actions-row">
              <button className="btn primary" disabled={busy} onClick={async()=>{
                const next=await submit({op:'recent'},'整理完毕。只提及一次的主题会保留在待观察。')
                if(next){setImport(false);select(next.items.some(i=>isCompanionPending(i,Date.parse(next.asOf)))?'pending':
                  next.items.some(i=>i.status==='observing')?'observing':next.items.some(i=>isCompanionScheduled(i,Date.parse(next.asOf)))?'scheduled':'pending')}
              }}>允许本次整理</button>
              <button className="btn" onClick={()=>setImport(false)}>取消</button>
            </div>
          </div>}
        </section>
        {(error||message)&&<div className={error?'live-error':'live-notice'} role={error?'alert':'status'}>{error||message}</div>}
        <section className="panel cm-queue" aria-label="个人建议与记忆">
          <div className="cm-tabs" role="group" aria-label="筛选记录">
            {(Object.keys(tabs) as Tab[]).map(key=><button key={key} aria-pressed={tab===key} onClick={()=>{select(key);notice('');fail('')}}>
              {tabs[key]}<b>{lists[key].length}</b></button>)}
          </div>
          {tab==='scheduled'&&due>0&&<button className="text-button cm-due-link" onClick={()=>select('pending')}><AlarmClock size={15}/>{due} 条提醒已到，查看待确认<ArrowRight size={14}/></button>}
          {tab==='pending'&&lists.started.length>0&&<button className="text-button cm-due-link" onClick={()=>select('started')}>
            <Clock3 size={15}/>{lists.started.length} 条建议已转入职责，查看进度<ArrowRight size={14}/></button>}
          {tab==='started'&&lists.started.length>0&&<button className="text-button cm-due-link" disabled={busy} onClick={()=>void refresh()}>
            <History size={15}/>刷新进度</button>}
          {(lists[tab].length>3||search)&&<div className="cm-search">
            <Search size={16}/><input type="search" aria-label="搜索当前列表" value={search} placeholder="搜索建议、类别或原话" onChange={e=>setSearch(e.target.value)}/>
            {search&&<button className="icon" aria-label="清除搜索" onClick={()=>setSearch('')}><X size={15}/></button>}
          </div>}
          {filtered.length?filtered.map(e=><Card key={[e.id,e.text,e.expiresAt,e.status,e.remindAt].join('/')} view={view} item={e} busy={busy} submit={submit} onDraft={onDraft} select={select} forms={forms}/>):
            <div className="cm-empty">
              <span>{query?<Search/>:tab==='saved'?<BookmarkCheck/>:tab==='scheduled'?<CalendarClock/>:<FileText/>}</span>
              <h3>{query?'没有匹配的记录':empty[0]}</h3>
              <p className="live-fine">{query?'换个关键词或查看其他列表。':empty[1]}</p>
            </div>}
        </section>
        <p className="cm-footer">只有已记住的内容可以在普通对话中引用。起草职责后，补充资料并确认创建才会开始调查。</p>
      </div>
      <Settings key={view.settings.from+view.settings.to} view={view} canChat={canChat} busy={busy} submit={submit} team={team}/>
    </div>
  </div>
}
