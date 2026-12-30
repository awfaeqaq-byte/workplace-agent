import {useCallback,useEffect,useMemo,useRef,useState} from 'react'
import {ArrowRight,Check,ChevronRight,Clock3,FileCheck2,Hourglass,LockKeyhole,Send,ShieldCheck,UserRoundCheck} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import type {LiveJob} from '../shared/live.ts'
import {handoffLabels} from '../shared/handoff.ts'
import {agencySource,type AgencyBoard,type AgencyLiveCommand,type AgencyLiveItem,type AgencyTaskStatus,type AttentionKind} from '../shared/agency-live.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {agencyDraft} from './AgencyChoose.tsx'
import {useOpeningDraft} from './use-opening-draft.ts'
import {Confirm} from './ui.tsx'
import './agency-live.css'

const stamp=(at:string)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const labels:Record<AgencyTaskStatus,string>={
  queued:'准备办理',running:'正在核对',waiting:'等待复查',decision:'请你决定',delivered:'已交付本人',blocked:'办理受阻',expired:'已到截止',
}
const operations:Record<string,string>={
  read_source:'阅读资料',inspect_table:'查阅表格',compare_sets:'核对差异',summarize_table:'统计汇总',
  prepare_handoff:'准备问题',ask:'请示',send:'跨岗核查',deliver:'交付',schedule:'预约',sleep:'等待',
}

async function request(revision:number,cmd?:AgencyLiveCommand,signal?:AbortSignal):Promise<AgencyBoard>{
  const timeout=AbortSignal.timeout(15000)
  const response=await workspaceFetch('/v1/agency',{method:cmd?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(revision),...(cmd&&{'content-type':'application/json'})},
    signal:signal?AbortSignal.any([signal,timeout]):timeout,body:cmd?JSON.stringify(cmd):undefined})
  const data=await response.json()
  if(!response.ok)throw Error(data?.message||'当前操作已经过期，请重新核对。')
  return data
}
function useBoard(revision:number){
  const [owner]=useState(workspaceOwner)
  const [board,set]=useState<AgencyBoard>()
  const [problem,warn]=useState('')
  const [busy,working]=useState(false)
  const reader=useRef<AbortController|undefined>(undefined)
  const writer=useRef<AbortController|undefined>(undefined)
  const load=useCallback(async()=>{
    if(document.hidden||reader.current||writer.current||workspaceOwner()!==owner)return
    const ticket=new AbortController()
    reader.current=ticket
    try{
      const next=await request(revision,undefined,ticket.signal)
      if(!ticket.signal.aborted&&workspaceOwner()===owner)set(next)
    }catch{
      if(!ticket.signal.aborted){set(undefined);warn('暂时无法核实委托状态，请检查连接。')}
    }finally{if(reader.current===ticket)reader.current=undefined}
  },[revision,owner])
  useEffect(()=>{
    void load()
    const timer=setInterval(load,4000)
    document.addEventListener('visibilitychange',load)
    return ()=>{
      clearInterval(timer);document.removeEventListener('visibilitychange',load)
      reader.current?.abort();writer.current?.abort()
      reader.current=undefined;writer.current=undefined
    }
  },[load])
  const run=async(cmd:AgencyLiveCommand)=>{
    if(writer.current||workspaceOwner()!==owner)return
    reader.current?.abort()
    const ticket=new AbortController()
    writer.current=ticket;working(true);warn('')
    try{
      const next=await request(revision,cmd,ticket.signal)
      if(!ticket.signal.aborted&&workspaceOwner()===owner)set(next)
    }catch(e){
      if(!ticket.signal.aborted){
        warn(e instanceof Error&&!(e instanceof TypeError)?e.message:'未取得操作结果，正在重新查单。')
        writer.current=undefined
        await load()
      }
    }finally{
      if(writer.current===ticket)writer.current=undefined
      if(!ticket.signal.aborted)working(false)
    }
  }
  return {run,board,busy,problem,load,clear:()=>warn('')}
}
type Submit=(cmd:AgencyLiveCommand)=>Promise<void>

export function AgencyOverview({revision}:{revision:number}){
  const {board,problem}=useBoard(revision)
  if(!board?.tasks.length)return !board&&problem?<p className="hint">{problem}</p>:null
  const line=(t:AgencyLiveItem)=><a className="ag-line" href={'#/live?job='+t.job} key={t.id}>
    <span className={'ag-status ag-'+t.status}>{labels[t.status]}</span>
    <span>{t.card?.title}{t.goal}</span><ArrowRight size={15}/>
  </a>
  const pending=board.tasks.filter(t=>t.card).length
  return <section className="ag-summary" aria-label="个人助理事项">
    <div className="ag-head"><h2>个人助理</h2><small>{pending?pending+' 项需要你决定':'当前没有待决定事项'}</small></div>
    {board.tasks.slice(0,4).map(line)}
    {board.tasks.length>4&&<details><summary>查看其余 {board.tasks.length-4} 项</summary>
      {board.tasks.slice(4).map(line)}
    </details>}
  </section>
}

// Coarse proxy only. Timers are off unless the owner opts in. Limit idling,
// require a focused and visible panel, and send category + duration only.
function useAttention(item:AgencyLiveItem,revision:number){
  const ref=useRef<HTMLDivElement>(null)
  const kind:AttentionKind=item.card?'decision':'review'
  useEffect(()=>{
    const panel=ref.current
    if(!panel||!item.measure||typeof IntersectionObserver==='undefined')return
    const owner=workspaceOwner()
    let visible=false
    let started=0
    let category:AttentionKind=kind
    let touched=Date.now()
    function flush(){
      if(!started)return
      const ms=Math.max(0,Math.min(Date.now(),touched+30_000,started+30_000)-started)
      started=0
      if(ms>=250&&workspaceOwner()===owner)
        void request(revision,{op:'activity',id:item.id,kind:category,durationMs:ms,record:crypto.randomUUID()}).catch(()=>{})
    }
    function track(){
      flush()
      if(visible&&document.hasFocus()&&!document.hidden&&Date.now()<touched+30_000){
        started=Date.now()
        category=kind
      }
    }
    function resume(){touched=Date.now();track();category='resume'}
    function interaction(){
      touched=Date.now()
      if(!started||category==='resume')track()
    }
    const observer=new IntersectionObserver(([entry])=>{
      visible=entry.isIntersecting
      if(visible)touched=Date.now()
      track()
    })
    observer.observe(panel)
    panel.addEventListener('pointerdown',interaction)
    panel.addEventListener('keydown',interaction)
    window.addEventListener('focus',resume)
    window.addEventListener('blur',flush)
    document.addEventListener('visibilitychange',track)
    const timer=setInterval(track,10000)
    return ()=>{
      observer.disconnect();clearInterval(timer)
      window.removeEventListener('focus',resume)
      window.removeEventListener('blur',flush)
      panel.removeEventListener('pointerdown',interaction)
      panel.removeEventListener('keydown',interaction)
      document.removeEventListener('visibilitychange',track)
      flush()
    }
  },[item.id,item.measure,kind,revision])
  return ref
}

function localDue(){
  const date=new Date(Date.now()+8*3600_000)
  return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16)
}
function Enroll({job,board,run,busy,draft}:{job:LiveJob;board:AgencyBoard;run:Submit;busy:boolean;draft?:ReturnType<typeof agencyDraft.take>}){
  const [goal,change]=useState(draft?.goal??job.goal)
  const [dueAt,schedule]=useState(localDue)
  const [recipient,choose]=useState<Actor|''>('')
  const [updates,watch]=useState(false)
  const [measure,observe]=useState(false)
  const [approvedStyle,approveStyle]=useState<string>()
  const [opened,open]=useState(!!draft)
  const [granted,confirm]=useState<object>()
  const profile=board.model?.profile
  const style=!recipient?board.presentation:undefined
  const presentationPin=style?.pin===approvedStyle?approvedStyle:undefined
  const grant=useMemo(()=>({id:crypto.randomUUID()}),[profile,job.id,job.rev,goal,dueAt,recipient,updates,measure,presentationPin])
  const allowed=!recipient||board.recipients.includes(recipient)
  const inputValid=!!profile&&goal.trim().length>=2&&Number.isFinite(Date.parse(dueAt))&&Date.parse(dueAt)>Date.now()&&allowed
  const confirmed=granted===grant&&inputValid
  return <section className="panel ag-enroll" aria-label="交给个人助理">
    <button type="button" className="ag-opener" aria-expanded={opened} onClick={()=>open(!opened)}>
      <UserRoundCheck size={20}/><strong>交给个人助理</strong><span>用这份资料处理一项具体委托</span><ChevronRight size={16}/>
    </button>
    {opened&&(!profile?<p className="ag-warn">助理的模型服务未配置。不会自动改用其他服务。</p>:<form className="ag-form" onSubmit={e=>{
      e.preventDefault()
      if(!confirmed||busy)return
      void run({op:'start',id:grant.id,job:job.id,revision:job.rev,profile,goal:goal.trim(),dueAt:new Date(dueAt).toISOString(),
        recipient:recipient||undefined,updates,measure,presentationPin,confirmed:true})
    }}>
      {draft&&<p className="ag-fine">已带入输入框中的文字，未带入对话历史。{draft.revision!==job.rev&&'原职责有变化，请重新核对当前版本。'}</p>}
      <label>需要什么结果？<textarea aria-label="助理委托目标" rows={2} value={goal} maxLength={500} required onChange={e=>change(e.target.value)}/></label>
      <div className="ag-fields">
        <label>截止时间（本机时区）<input type="datetime-local" value={dueAt} required onChange={e=>schedule(e.target.value)}/></label>
        <label>允许准备核查问题的岗位<select value={recipient} onChange={e=>{approveStyle(undefined);choose(e.target.value as Actor|'')}}>
          <option value="">仅交给我，不跨岗</option>
          {board.recipients.map(r=><option key={r} value={r}>{people[r][1]}</option>)}
        </select></label>
      </div>
      {!allowed&&<p className="ag-warn">原岗位已不可用，请重新选择。</p>}
      {job.workFile&&job.onFileChange&&<label className="ag-check"><input type="checkbox" checked={updates} onChange={e=>watch(e.target.checked)}/>
        允许到期或交付前，随原职责复查这份文件的后续更新。</label>}
      <label className="ag-check"><input type="checkbox" checked={measure} onChange={e=>observe(e.target.checked)}/>
        可选，记录此面板的前台活动区间，用于估计审阅和决定时间。不记录输入的内容。</label>
      {style&&<label className="ag-check"><input type="checkbox" checked={!!presentationPin}
        onChange={e=>approveStyle(e.target.checked?style.pin:undefined)}/>
        本次允许模型参考已记住的表达偏好「{style.labels.join('、')}」。只提供这里列出的标签，记忆原文留在收件箱。</label>}
      <div className="ag-grant">
        <strong><LockKeyhole size={15}/>模型服务　{board.model?.title}</strong>
        {presentationPin&&<p>本次另向模型提供「{style?.labels.join('、')}」，只影响本人看到的表达方式。可以在管家收件箱撤回。</p>}
        <p>办理时将向该服务发送原职责目标、本次委托、{job.workFile?'所选文件 '+job.workFile.name+'（版本 '+job.runs[0]?.workVersion?.slice(0,8)+'）':'本次导入的资料'}
          {updates?'及后续更新':'的当前内容'}、核查过程{recipient?'、允许的核查岗位及协作状态':''}和本人补充。材料可能离开本机，请只使用获准且已脱敏的资料。</p>
        <p>完成后仅交本人。{recipient?'跨岗前须另行预览和确认问题，不附源文件。':''}不会发给客户。委托正文、依据和回执随本职责保存，清除委托后停止使用。</p>
        <label className="ag-check"><input type="checkbox" checked={confirmed} disabled={!inputValid} onChange={e=>confirm(e.target.checked?grant:undefined)}/>
          我有权使用这些资料，同意上述模型与范围。</label>
      </div>
      <div className="ag-actions"><button className="btn primary" type="submit" disabled={!confirmed||busy}>确认委托<ArrowRight size={16}/></button>
        <span className="ag-fine">截止前留出最后一分钟复核。运行时可离开此页。</span>
      </div>
    </form>)}
  </section>
}

type ReplyProps={item:AgencyLiveItem;run:Submit;disabled:boolean}
function Reply({item,run,disabled}:ReplyProps){
  const [answer,type]=useState('')
  const [mode,choose]=useState('version')
  const [rule,edit]=useState('')
  const [confirmed,confirm]=useState(false)
  const replace=mode==='replace'
  const ready=!disabled&&answer.trim().length>=2&&(!replace||confirmed&&rule.trim().length>=2)
  return <div className="ag-reply">
    <label>本版答复
      <textarea aria-label="补充核查口径" value={answer} maxLength={500} rows={2} onChange={e=>type(e.target.value)}/>
    </label>
    {item.updates&&<>
      <label>后续版本
        <select value={mode} disabled={disabled} onChange={e=>{choose(e.target.value);confirm(false);edit('')}}>
          <option value="version">{item.rule?'答复仅用于本版，保留已有口径':'答复仅用于本版'}</option>
          <option value="replace">{item.rule?'替换已有口径':'另写一条跨版核对口径'}</option>
          {item.rule&&<option value="clear">同时清除已有口径</option>}
        </select>
      </label>
      {replace&&<div className="ag-rule">
        <label>跨版核对口径
          <textarea value={rule} maxLength={260} rows={2} placeholder="只填写方法或标准，不填本版数据"
            onChange={e=>{edit(e.target.value);confirm(false)}}/>
        </label>
        <p className="ag-fine">只沿用这条口径。本版答复随换版失效，每版重新取证。不会增加读取或发送权限。</p>
        <label className="ag-check"><input type="checkbox" checked={confirmed} disabled={disabled||rule.trim().length<2}
          onChange={e=>confirm(e.target.checked)}/>同意模型在本次委托的当前及后续版本使用这条口径，至委托结束。</label>
      </div>}
      {item.rule&&mode!=='version'&&<p className="ag-fine">旧口径和旧答复将停用。助理按本次答复重新核对资料。</p>}
    </>}
    <button type="button" className="btn primary" disabled={!ready}
      onClick={()=>void run({id:item.id,rev:item.rev,op:'reply',answer,confirmed:true,
        rule:replace?{mode:'replace',text:rule.trim(),confirmed:true}:mode==='clear'?{mode:'clear'}:undefined})}>
      确认将答复交给模型核对</button>
  </div>
}

function Question({item,board,run,busy}:{item:AgencyLiveItem;board:AgencyBoard;run:Submit;busy:boolean}){
  const {card,preview,recipient}=item
  if(!card)return null
  const stampId={id:item.id,rev:item.rev}
  const contact=item.question==='handoff'
  const canSend=recipient&&board.recipients.includes(recipient)
  const expired=!!card.decideBy&&Date.parse(card.decideBy)<=Date.now()
  return <div className="ag-prompt">
    <div className="ag-head"><strong>{card.title}</strong>{card.decideBy&&<small>{stamp(card.decideBy)} 前决定</small>}</div>
    <p>{card.detail}</p>
    {item.basis?.length&&<details><summary>查看依据</summary>{item.basis.map((q,i)=><p key={i} className="ag-quote">{q}</p>)}</details>}
    {contact?!canSend?<p className="ag-warn">接收岗位暂时不可用，不能发送。</p>:preview&&Date.parse(preview.validUntil)>Date.now()?
      <div className="ag-preview">
        <strong>将发给 {people[preview.recipient][1]}</strong>
        <p className="ag-quote">{preview.question}</p>
        <p>仅分享上方问题，不附资料。预览至 {stamp(preview.validUntil)}，发出后核查单到 {stamp(preview.expires)} 失效。</p>
        <button className="btn primary" type="button" disabled={busy||expired}
          onClick={()=>void run({...stampId,op:'send',preview:preview.id,confirmed:true})}><Send size={15}/>确认本次发送</button>
      </div>:<button className="btn" type="button" onClick={()=>void run({...stampId,op:'preview'})} disabled={busy||expired}>核对发送预览</button>:
      <Reply item={item} run={run} disabled={busy||expired}/>}
    <button className="text-button" type="button" disabled={busy||expired}
      onClick={()=>void run({...stampId,op:'dismiss'})}>仅交付已核实部分</button>
  </div>
}

function Task({item,board,revision,run,busy}:{item:AgencyLiveItem;board:AgencyBoard;revision:number;run:Submit;busy:boolean}){
  const [removing,remove]=useState(false)
  const [clearing,clear]=useState<AgencyLiveItem['rule']>()
  const ref=useAttention(item,revision)
  const h=item.handoff,r=item.delivered
  return <div ref={ref} className="panel ag-task" role="region" aria-label="个人助理委托">
    <div className="ag-head">
      <h2><UserRoundCheck size={19}/>个人助理<span className={'ag-status ag-'+item.status}>{labels[item.status]}</span></h2>
      <span className="ag-fine"><Clock3 size={14}/>{stamp(item.dueAt)} 截止</span>
    </div>
    <strong>{item.goal}</strong>
    {item.rule&&<section className="ag-rule" aria-label="当前跨版核对口径">
      <strong>跨版核对口径</strong>
      <p className="ag-quote">{item.rule.text}</p>
      <p className="ag-fine">你在 {stamp(item.rule.confirmedAt)} 确认。仅用于本次委托的同一文件，至交付、停止或到期。每版重新取证。</p>
      <button className="text-button" type="button" disabled={busy} onClick={()=>clear(item.rule)}>撤回口径并重新核对</button>
      {clearing?.confirmedAt===item.rule.confirmedAt&&clearing.text===item.rule.text&&
        <Confirm title="撤回跨版核对口径？" ok="撤回并重新核对" close={()=>clear(undefined)}
        copy="将撤回待决定事项和未发出的预览，按原委托重新读取当前资料。已发送的核查单不变。"
        onConfirm={()=>{clear(undefined);void run({op:'clearRule',id:item.id,rev:item.rev})}}/>}
    </section>}
    {item.note&&<p className="ag-fine">{item.note}</p>}
    {item.status==='waiting'&&item.nextAt&&<p className="ag-fine"><Hourglass size={15}/>预定 {stamp(item.nextAt)} 复查</p>}
    {item.card&&<Question key={item.card.id+'/'+item.card.version} item={item} board={board} run={run} busy={busy}/>}
    {r&&<div className="ag-result">
      <div className="ag-head"><strong><FileCheck2 size={17}/>{r.outcome==='partial'?'已核实部分与缺口':'核查结果'}</strong><small>{stamp(r.at)} 可读</small></div>
      <p>{r.body}</p>
      <details><summary>核查依据与交付回执</summary>
        {r.calculations?.map((note,i)=><p key={i} className="ag-fine">{note}</p>)}
        {r.basis.map((quote,i)=><p key={i} className="ag-quote">{quote}</p>)}
        <p className="ag-fine">本人交付回执　{r.id}</p>
      </details>
    </div>}
    {h&&<a className="text-button" href={'#/handoff?ticket='+h.id}><Check size={14}/>跨岗核查 · {h.status==='expired'?'已失效':handoffLabels[h.status]}，查看原单</a>}
    <details className="ag-history"><summary>办理过程 · {item.actionCount} 个动作 · {item.callCount} 次模型请求</summary>
      {item.operations.map(({op,result,at},i)=><div key={i}><time>{stamp(at)}</time>{operations[op]??op}　{result}</div>)}
      {item.measure&&<p className="ag-fine">本设备今日助理面板前台约 {Math.round(board.attention.activeMs/1000)} 秒，按 UTC 自零点统计。仅作估计。<button className="text-button"
        onClick={()=>void run({op:'stopMeasure',id:item.id,rev:item.rev})} disabled={busy}>停止并清除此项计时</button></p>}
    </details>
    <div className="ag-head"><span className="ag-fine"><ShieldCheck size={14}/>仅本人可见{item.updates?' · 可跟进文件更新':' · 仅当前版本'}</span>
      <button type="button" className="text-button" disabled={busy} onClick={()=>remove(true)}>停止并清除委托</button></div>
    {removing&&<Confirm title="停止并清除本次委托？" ok="停止并清除" close={()=>remove(false)}
      copy="将停止后续处理，清除本次委托的结果、预览与计时记录。原职责继续。已发送的跨岗核查须在岗位协作中另行撤回。"
      onConfirm={()=>{remove(false);void run({op:'cancel',id:item.id,rev:item.rev})}}/>}
  </div>
}

function AvailablePanel({job,revision}:{job:LiveJob;revision:number}){
  const {run,busy,board,problem,load,clear}=useBoard(revision)
  const draft=useOpeningDraft(agencyDraft)
  const item=board?.tasks.find(v=>v.job===job.id)
  return <>
    {problem&&<div role="alert" className="live-warning">{problem}
      <button className="text-button" type="button" onClick={()=>{clear();void load()}}>重新核对</button></div>}
    {board&&(item?<Task key={item.id} board={board} item={item} revision={revision} run={run} busy={busy}/>:
      job.status==='active'&&job.runs.length>0&&<Enroll job={job} board={board} run={run} busy={busy} draft={draft?.job===job.id?draft:undefined}/>)}
  </>
}
export function AgencyPanel({job,revision}:{job:LiveJob;revision:number}){
  return agencySource(job)?<AvailablePanel job={job} revision={revision}/>:null
}
