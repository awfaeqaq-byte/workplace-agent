import {onTaskChange} from './runtime-changes.ts'
import {workspaceFetch} from './workspace-intent.ts'
import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowUpRight,ChevronRight,LockKeyhole,UserRoundPlus} from 'lucide-react'
import {people} from '../shared/flows.ts'
import type {LiveJob,LiveState} from '../shared/live.ts'
import {identify,nextCheck} from '../shared/meeting-desk.ts'
import {dayAt,wall,type RoomView} from '../shared/meeting-room.ts'
import type {TeamRole} from '../shared/team.ts'
import {guestLimits,guestTTL,ownLocalJob,type GuestCard,type GuestCommand,type GuestView,type Minutes} from '../shared/meeting-guests.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Act=(command:GuestCommand,done:string)=>Promise<boolean>
type Draft=(goal:string,notes:string,reviewAt?:string)=>void
const office=(actor:TeamRole)=>people[actor][1]
const deadline=(stamp:string)=>wall(stamp)+':'+stamp.slice(17,19)
const labels={offered:'待回应',joined:'已加入',declined:'已拒绝',expired:'已到期',left:'已退出',revoked:'已撤回'}

async function get<T>(sessionRev:number,path:string,signal:AbortSignal,command?:GuestCommand):Promise<T>{
  const response=await workspaceFetch('/v1/'+path,{method:command?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(sessionRev),...(command?{'content-type':'application/json'}:{})},
    body:command?JSON.stringify(command):undefined,signal:AbortSignal.any([signal,AbortSignal.timeout(8500)])})
  const data=await response.json()
  if(!response.ok)throw Error(data.message||'邀请暂时无法读取，请刷新后再试。')
  return data
}

export function useMeetingGuests(sessionRev:number,room?:RoomView,invitation?:string){
  const [view,set]=useState<GuestView>()
  const [message,notice]=useState('')
  const [error,fail]=useState('')
  const [busy,lock]=useState(false)
  const flight=useRef(false),ctrl=useRef<AbortController|null>(null),seq=useRef(0)
  const reading=useRef(0)
  const refresh=useCallback(async(cmd?:GuestCommand,done?:string)=>{
    const signal=ctrl.current?.signal
    if(!signal||signal.aborted||flight.current)return false
    const n=++seq.current
    if(document.hidden||!navigator.onLine){set(undefined);return false}
    if(cmd){flight.current=true;lock(true);notice('');fail('')}
    else reading.current=n
    const started=performance.now(),wallStart=Date.now()
    try{
      const path='meetings/guests'+(invitation?'?invitation='+encodeURIComponent(invitation):'')
      const state=await get<GuestView>(sessionRev,path,signal,cmd)
      if(signal.aborted||seq.current!==n||document.hidden||!navigator.onLine)return false
      // Do not extend consent by the network delay, or rely on a workstation
      // clock being in sync with the server. Never paint an expired passage.
      const elapsed=Math.max(performance.now()-started,Date.now()-wallStart)
      const now=Date.parse(state.now)+Math.ceil(elapsed)
      set({...state,now:new Date(now).toISOString(),
        incoming:state.incoming.filter(card=>Date.parse(card.expires)>now&&(!invitation||card.id===invitation)),
        outgoing:state.outgoing.map(card=>Date.parse(card.expires)<=now&&(card.state==='joined'||card.state==='offered')?
          {...card,state:'expired',excerpts:undefined}:card),
        stage:state.stage&&Date.parse(state.stage.expires)>now?state.stage:undefined})
      if(invitation&&!state.incoming.length)notice('')
      if(done)notice(done)
      if(!cmd)fail(previous=>previous.startsWith('邀请暂时')?'':previous)
      return true
    }catch(error){
      if(signal.aborted||seq.current!==n)return false
      set(undefined)
      fail(error instanceof Error?error.message:'邀请暂时无法读取，请刷新后再试。')
      return false
    }finally{
      if(reading.current===n)reading.current=0
      if(cmd){flight.current=false;if(!signal.aborted)lock(false)}
    }
  },[sessionRev,invitation])
  const hide=useCallback(()=>{seq.current++;set(undefined);notice('')},[])
  useEffect(()=>{
    ctrl.current=new AbortController()
    const visible=()=>{if(document.hidden||!navigator.onLine)hide();else void refresh()}
    const unsubscribe=onTaskChange('meeting',visible,()=>flight.current,invitation?hide:undefined)
    document.addEventListener('visibilitychange',visible)
    window.addEventListener('offline',hide)
    window.addEventListener('online',visible)
    window.addEventListener('nexus-session-stale',hide)
    return ()=>{
      unsubscribe()
      ctrl.current?.abort()
      document.removeEventListener('visibilitychange',visible)
      window.removeEventListener('offline',hide)
      window.removeEventListener('online',visible)
      window.removeEventListener('nexus-session-stale',hide)
    }
  },[refresh,hide,invitation])
  useEffect(()=>{void refresh()},[room?.id,room?.rev,refresh])
  useEffect(()=>{
    if(view?.enabled===false)return
    const timer=setInterval(()=>{if(!document.hidden&&!reading.current)void refresh()},3500)
    return ()=>clearInterval(timer)
  },[refresh,view?.enabled])
  useEffect(()=>{
    if(!view)return
    const when=Math.min(...view.incoming.concat(view.outgoing).filter(i=>i.state==='joined'||i.state==='offered').map(i=>Date.parse(i.expires)))
    if(!Number.isFinite(when))return
    const timer=setTimeout(()=>{hide();void refresh()},Math.max(1,when-Date.parse(view.now)))
    return ()=>clearTimeout(timer)
  },[view,refresh,hide])
  // Host and invitation views poll independently. Never render a choice or
  // withdrawal prompt from a different meeting while the other poll catches up.
  const matches=!view?.stage||(room?.state==='listening'&&room.share&&room.id===view.stage.id)
  const current=view&&!matches?{...view,stage:undefined,outgoing:[]}:view
  useEffect(()=>{notice('');fail('')},[room?.id,room?.state])
  return {view:current,busy,message,error,refresh,clear:()=>{notice('');fail('')}}
}

function Invite({stage,roles,busy,act}:{stage:NonNullable<GuestView['stage']>;roles:TeamRole[];busy:boolean;act:Act}){
  const [chosen,select]=useState<string[]>([])
  const [peer,choose]=useState<TeamRole|''>('')
  const [minutes,duration]=useState<Minutes>(15)
  const [preview,show]=useState<number>()
  const [consent,allow]=useState(false)
  const selected=stage.lines.filter(line=>chosen.includes(line.id))
  const ready=peer&&roles.includes(peer)&&chosen.length&&selected.length===chosen.length
  const stale=!ready||stage.rev!==preview
  function edit(){show(undefined);allow(false)}
  useEffect(()=>{
    if(peer&&!roles.includes(peer)){choose('');edit()}
  },[roles,peer])
  async function send(){
    if(!peer||stale||busy||!consent)return
    if(await act({op:'offer',request:crypto.randomUUID(),id:stage.id,rev:stage.rev,role:peer,minutes,lines:chosen,confirmed:true},'已发出邀请，对方同意后才可阅读选段。')){
      select([]);choose('');edit()
    }
  }
  return <div className="mr-options mg-invite">
    <div className="meet-line">
      <strong><UserRoundPlus size={16}/> 邀请其他岗位的管家</strong>
      <small>{preview===undefined?'选择接收岗位与原话':'核对披露范围'}</small>
    </div>
    {!roles.length?<small>还没有其他可接收的岗位。可先到 <a href="#/team">成员与设备</a> 邀请同事，等对方加入后再选段。</small>:
      !stage.lines.length?<small>送入本场字幕后，在这里选择要披露的原话。疑似含凭据、链接或超过 {guestLimits.chars} 字的长句不会列出。</small>:
        preview===undefined?<><div className="meet-pair">
          <label>邀请哪个岗位
            <NexusSelect value={peer} onChange={e=>choose(e.target.value as TeamRole|'')}>
              <NexusOption value="">选择岗位</NexusOption>
              {roles.map(role=><NexusOption key={role} value={role}>{office(role)}</NexusOption>)}
            </NexusSelect>
          </label>
          <label>允许查看时长
            <NexusSelect value={minutes} onChange={e=>duration(Number(e.target.value) as Minutes)}>
              {guestTTL.map(m=><NexusOption key={m} value={m}>{m} 分钟</NexusOption>)}
            </NexusSelect>
          </label>
        </div>
        <small>从最近 {guestLimits.recent} 句中最多选 {guestLimits.max} 句。后续发言不会自动追加，会议结束即停止访问。</small>
        <div className="mg-lines" role="group" aria-label="可披露的会议原话">
          {stage.lines.map(({id,text})=><label key={id} className="mr-check">
            <input type="checkbox" checked={chosen.includes(id)} disabled={!chosen.includes(id)&&selected.length>=guestLimits.max}
              onChange={e=>select(e.target.checked?[...selected.map(s=>s.id),id]:selected.map(s=>s.id).filter(k=>k!==id))}/>
            <span>{text}</span>
          </label>)}
        </div>
        <div className="meet-line">
          <small role="status">选中 {selected.length} 句{selected.length===guestLimits.max?'，已到上限':''}</small>
          <button className="btn" disabled={busy||!ready} onClick={()=>show(stage.rev)}>预览邀请<ChevronRight size={14}/></button>
        </div></>:<>
          <div className="meet-insight"><strong>披露预览</strong>{peer&&office(peer)} · 自发出起最多 {minutes} 分钟，本场最晚 {deadline(stage.expires)} 结束。</div>
          {selected.map(l=><blockquote className="mg-quote" key={l.id}>{l.text}</blockquote>)}
          <small>对方先收到岗位名、句数和时限，接受后可阅读上方原话。不会共享其他字幕、我的资料或管家权限。已阅读的内容无法追回。</small>
          {stale?<p className="meet-warning">字幕或接收岗位有变化，请重新核对。</p>:
            <label className="mr-check"><input type="checkbox" checked={consent} onChange={e=>allow(e.target.checked)}/>我有权向该岗位披露以上选段</label>}
          <div className="actions-row">
            <button className="btn primary" disabled={busy||!consent||stale} onClick={()=>void send()}>确认发出邀请</button>
            <button className="btn" disabled={busy} onClick={edit}>返回选段</button>
          </div>
        </>}
  </div>
}

function Participant({card,sessionRev,act,busy,onDraft,today}:{card:GuestCard;sessionRev:number;act:Act;busy:boolean;onDraft:Draft;today:string}){
  const [jobs,setJobs]=useState<LiveJob[]>([])
  const [using,open]=useState(false)
  const [selected,select]=useState('')
  const [error,fail]=useState('')
  const [goal,setGoal]=useState('')
  const [sending,setSending]=useState(false)
  const choice=jobs.find(j=>j.id===selected)
  const base={id:card.id,rev:card.rev,confirmed:true} as const
  const suggestions=card.excerpts?identify(card.excerpts.join('\n'),today).slice(0,3):[]
  useEffect(()=>{
    if(!using)return
    const ctrl=new AbortController()
    setSending(true);fail('')
    void get<LiveState>(sessionRev,'live',ctrl.signal).then(state=>{
      if(!ctrl.signal.aborted)setJobs(state.jobs.filter(ownLocalJob))
    }).catch(()=>{if(!ctrl.signal.aborted)fail('无法读取本人职责，请稍后再试。')})
      .finally(()=>{if(!ctrl.signal.aborted)setSending(false)})
    return ()=>ctrl.abort()
  },[using,sessionRev])
  return <article className="mr-options mg-participant">
    <div className="meet-line">
      <strong>{office(card.peer)} 邀请本岗管家参会</strong>
      <span className="tag">{labels[card.state]}</span>
    </div>
    <small>限 {card.count} 句 · 北京时间 {deadline(card.expires)} 前有效</small>
    {card.state==='offered'?<>
      <p>接受后仅本设备可阅读选段。发起方只看到参会状态，看不到本岗资料、答复和复查结果。</p>
      <div className="actions-row">
        <button className="btn primary" disabled={busy} onClick={()=>void act({...base,op:'accept'},'已同意，选段仅供核对。')}>同意并查看选段</button>
        <button className="btn" disabled={busy} onClick={()=>void act({...base,op:'decline'},'已拒绝，未接收原文。')}>拒绝邀请</button>
      </div>
    </>:<>
      {card.excerpts?.map((text,i)=><blockquote key={i} className="mg-quote">{text}</blockquote>)}
      {suggestions.length>0&&<div className="meet-insight">
        <strong>本岗管家建议</strong>
        {[...new Set(suggestions.map(item=>nextCheck(item.kind==='question'||item.kind==='change'?{...item,owner:''}:item)))].map(text=><div key={text}>{text}</div>)}
      </div>}
      <small><LockKeyhole size={13}/> 复查只读取本岗已授权的本机资料，选段不会写入职责。退出或撤回不影响已确认的跟进。</small>
      {card.checkedJob?<a href={'#/live?job='+card.checkedJob} className="text-button">已提交一次复查，核对本岗结果 <ArrowUpRight size={14}/></a>:
        using?<div className="mg-own">
          {sending?<small>核对本岗位资料…</small>:error?<p className="meet-warning">{error}</p>:jobs.length?<label>本人本机职责
            <NexusSelect value={selected} onChange={e=>select(e.target.value)}>
              <NexusOption value="">请选择要复查的资料</NexusOption>
              {jobs.map(j=><NexusOption key={j.id} value={j.id}>{j.goal}</NexusOption>)}
            </NexusSelect>
          </label>:<small>没有正在跟进的本机资料。可以另立职责，单独填写自己的资料。</small>}
          {choice&&<><small>将重新读取{choice.feed?'职责原先获准的本机文件':'该职责中的材料'}一次，结果保留在本岗位。</small>
            <button className="btn primary" disabled={busy} onClick={()=>void act({...base,op:'check',job:choice.id,jobRev:choice.rev},'已将本岗职责加入复查队列。')}>确认复查一次</button></>}
          <button className="text-button" onClick={()=>{open(false);select('');setJobs([])}}>收起资料</button>
        </div>:<button className="btn" disabled={busy} onClick={()=>open(true)}>使用本岗位资料复查</button>}
      <details><summary>另立本岗职责</summary>
        <div className="mg-own">
          <label>我的跟进目标<input type="text" maxLength={300} value={goal} placeholder="仅填写本人希望跟进的事项" onChange={e=>setGoal(e.target.value)}/></label>
          <small>只带入本人填写的目标。请在下一页补充资料并确认创建。</small>
          <button className="btn" disabled={busy||goal.trim().length<2} onClick={()=>onDraft(goal.trim(),'')}>起草独立职责</button>
        </div>
      </details>
      <button className="text-button" disabled={busy} onClick={()=>void act({...base,op:'leave'},'已退出，停止接收本次选段。')}>退出本次参会</button>
    </>}
  </article>
}

export function MeetingGuests({state,sessionRev,onDraft}:{state:ReturnType<typeof useMeetingGuests>;sessionRev:number;onDraft:Draft}){
  const {view,busy,refresh,message,error,clear}=state
  const [withdrawing,set]=useState('')
  if(!view?.enabled&&!error||!view?.stage&&!view?.incoming.length&&!error&&!message)return null
  return <section className="mr mg" aria-label="岗位参会">
    <div className="meet-line"><h2><UserRoundPlus size={17}/>岗位参会</h2>
      <button className="text-button" disabled={busy} onClick={()=>{clear();void refresh()}}>刷新邀请</button></div>
    {error&&<div role="alert" className="meet-warning">{error}</div>}
    {message&&<div role="status" className="meet-insight">{message} <button className="text-button" onClick={clear}>知道了</button></div>}
    {view?.incoming.map(card=><Participant key={card.id} card={card} sessionRev={sessionRev}
      busy={busy} act={refresh} onDraft={onDraft} today={dayAt(view.now)}/>)}
    {view?.stage&&<Invite key={view.stage.id} stage={view.stage} roles={view.roles} busy={busy} act={refresh}/>}
    {view?.outgoing.map(g=><article key={g.id} className="mr-note">
      <div className="meet-line"><strong>{office(g.peer)} · {g.count} 句</strong><b>{labels[g.state]}</b></div>
      {!!g.excerpts?.length&&<>
        <details><summary>查看已选原话</summary>{g.excerpts.map((text,i)=><blockquote key={i} className="mg-quote">{text}</blockquote>)}</details>
        <small>北京时间 {deadline(g.expires)} 到期</small>
        {withdrawing===g.id?<><small>立即停止该岗位对选段的后续读取。对方已阅读的内容和本人另行确认的任务不会被删除。</small>
          <div className="actions-row">
            <button className="btn" disabled={busy} onClick={()=>void refresh({op:'revoke',id:g.id,rev:g.rev,confirmed:true},'已撤回参会权限。')}>确认撤回参会权限</button>
            <button className="btn" onClick={()=>set('')}>取消</button>
          </div></>:<button className="text-button" onClick={()=>set(g.id)}>撤回参会权限</button>}
      </>}
    </article>)}
  </section>
}
