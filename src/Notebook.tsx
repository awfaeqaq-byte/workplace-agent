import {useState} from 'react'
import {ArrowUpRight, BookOpenCheck, Check, ChevronDown, ClipboardList, Download, Users} from 'lucide-react'
import type {LiveCommand,LiveJob,Mission} from '../shared/live.ts'
import type {Actor} from '../shared/flows.ts'
import {correspondents} from '../shared/handoff.ts'
import {bidLines} from '../shared/bid.ts'
import {policyLines} from '../shared/policy.ts'
import {proofLines} from '../shared/policy-proof.ts'
import {meetingSchedule} from '../shared/meeting-minutes.ts'
import {HandoffReplies} from './HandoffBadge.tsx'
import './notebook.css'

type Props={job:LiveJob;submit:(cmd:LiveCommand)=>Promise<boolean>;busy:boolean;sessionRev:number;actor:Actor}
const when=(s:string)=>new Date(s).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const minute=(s?:string)=>{
  const d=new Date(s&&Date.parse(s)>Date.now()?Date.parse(s):Date.now()+86400000)
  return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)
}
const names={suggested:'待决定',tracking:'跟进中',dismissed:'已忽略',closed:'已办结',expired:'已失效'}
function meetingTimes(c:Mission,job:LiveJob,times:NonNullable<ReturnType<typeof meetingSchedule>>,exporting=false){
  const stamp=(at:string)=>new Date(at).toLocaleString('zh-CN',{hour12:false,dateStyle:'short',timeStyle:'short'})+(exporting?' ('+at+')':'')
  const original='原核查时间　'+(times.original?stamp(times.original):'未设置')
  if(c.state==='closed')return [original,'本人确认办结　'+stamp(c.changedAt)]
  const state=job.status==='paused'?' · 已暂停':c.reminded?' · 已到点提醒':''
  return [original,'当前核查时间　'+(times.current?stamp(times.current):'未单独设置')+state]
}
function exportCase(c:Mission,job:LiveJob){
  const latest=job.runs[0]
  const times=meetingSchedule(job,c.origin)
  const source=times?latest:job.runs.find(r=>r.at===c.proposedAt)
  const data=['Nexus · 本人核查单',job.goal,'发现于 '+c.proposedAt,c.title,...c.basis,
    ...(source?.bid?bidLines(source.bid,job.status==='active'&&latest.bid?.draftVersion===source.bid.draftVersion):[]),
    ...(source?.policy?policyLines(source.policy,job.policyReviews):[]),
    ...(source?.policy?proofLines(job,source.policy):[]),
    ...((source?.evidence??[]).map((e,i)=>'['+(i+1)+'] '+e.title+' '+e.url+' · '+e.digest)),
    '', '当前进度　'+names[c.state],...times?meetingTimes(c,job,times,true):[c.followAt?'复查时间　'+c.followAt:''],
    c.receipt?'本人登记的凭证　'+c.receipt:'', '','最近一轮　'+latest.at,
    ...times&&c.state==='closed'?[]:[latest.summary,...(latest.discovery?.next||latest.next)],'请核对原件及现有权限。本单未发至其他岗位。']
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob(['\uFEFF',data.join('\n')],{type:'text/plain;charset=utf-8'}))
  a.download='Nexus-核查单-'+c.key.slice(0,8)+'.txt'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),3500)
}
function Case({c,job,submit,busy}:Pick<Props,'job'|'submit'|'busy'>&{c:Mission}){
  const [receipt,setReceipt]=useState('')
  const [expanded,expand]=useState<'date'|'receipt'>()
  const times=meetingSchedule(job,c.origin)
  const [date,setDate]=useState(()=>minute(times?.current??c.followAt))
  const [problem,setProblem]=useState('')
  const suggested=c.state==='suggested',tracking=c.state==='tracking'
  const deferred=c.state==='closed'||c.state==='dismissed'
  const command=async(action:Extract<LiveCommand,{op:'case'}>['action'])=>{
    const timed=['accept','reopen','reschedule'].includes(action)
    if(timed&&!(Date.parse(date)>Date.now()))return setProblem('复查时间需要晚于现在。')
    if(action==='close'&&receipt.trim().length<4)return setProblem('请填写至少四个字的完成记录或凭证编号。')
    setProblem('')
    const ok=await submit({op:'case',id:job.id,rev:job.rev,key:c.key,action,
      ...(timed?{followAt:new Date(date).toISOString()}:{}),...(action==='close'?{receipt:receipt.trim()}:{})})
    if(ok){expand(undefined);setReceipt('')}
  }
  const schedule=times?meetingTimes(c,job,times):[]
  return <div className="nb-case">
    <div className="live-line">
      <b>{tracking&&c.reminded?'待核凭证':names[c.state]}</b>
      <small>{when(c.proposedAt)}</small>
    </div>
    <p>{c.title}</p>
    {times?<p className="live-fine">{schedule.at(-1)}</p>:tracking&&c.followAt&&<p className="live-fine">{c.reminded?'已提醒':'复查'}　{when(c.followAt)}</p>}
    {c.receipt&&<div className="nb-receipt">本人登记　{c.receipt}</div>}
    <div className="actions-row">
      {(suggested||deferred||tracking)&&<button className={'btn '+(suggested?'primary':'')} disabled={busy}
        onClick={()=>{if(times)setDate(minute(times.current));expand('date')}}>
        {tracking?'更改复查时间':suggested?'开始跟进':'重新跟进'}</button>}
      {tracking&&<button className="btn primary" disabled={busy} onClick={()=>expand('receipt')}>记录完成结果</button>}
      {suggested&&<button className="text-button" disabled={busy} onClick={()=>void command('dismiss')}>忽略</button>}
      <details className="nb-case-more">
        <summary>办理与核查 <ChevronDown size={14}/></summary>
        <div className="nb-case-meta">
          {schedule.slice(0,-1).map(line=><p className="live-fine" key={line}>{line}</p>)}
          {job.bid&&<p className="live-fine">这张单只记录本人核查进度。办结不代表已提交确认函。</p>}
          {job.bid&&job.runs[0]?.signal!==c.origin&&<p className="live-fine">本条依据已变化，请核对最新一轮结果。</p>}
          {c.goal&&c.goal!==job.goal&&<p className="live-fine">原职责　{c.goal}</p>}
          {suggested&&<p className="live-fine">建议保留至 {when(c.expiresAt)}。接受后持续跟进，直至登记凭证。</p>}
          {tracking&&!job.bid&&<a className="text-button" href={'#/bridge?job='+job.id+'&case='+c.key}>办理与对账<ArrowUpRight size={14}/></a>}
          <button className="text-button" onClick={()=>exportCase(c,job)}><Download size={14}/>查看核查单</button>
        </div>
      </details>
    </div>
    {expanded&&<div className="nb-editor">
      {expanded==='date'?<label>下次复查<input type="datetime-local" value={date} onChange={e=>setDate(e.target.value)}/></label>:
        <label>已核对的完成凭证<textarea rows={3} maxLength={500} placeholder="填入回执编号和核对结果" value={receipt} onChange={e=>setReceipt(e.target.value)}/></label>}
      {problem&&<p role="alert">{problem}</p>}
      <div className="actions-row">
        <button className="btn primary" disabled={busy} onClick={()=>void command(expanded==='receipt'?'close':tracking?'reschedule':suggested?'accept':'reopen')}>
          {expanded==='date'?'确认复查时间':'确认完成'}</button>
        <button className="text-button" onClick={()=>expand(undefined)}>取消</button>
      </div>
    </div>}
  </div>
}
export function Notebook(props:Props){
  const {job,submit,actor,sessionRev}=props
  const b=job.book
  const [note,setNote]=useState(b?.pinned||'')
  const open=b?.cases.filter(c=>c.state==='tracking'||c.state==='suggested'&&Date.parse(c.expiresAt)>Date.now())??[]
  const closed=b?.cases.filter(c=>c.state==='closed'||c.state==='dismissed')??[]
  const busy=props.busy||job.status==='running'||job.status==='queued'
  const update=(text:string)=>void submit({op:'remember',id:job.id,rev:job.rev,note:text.trim()})
  return <>
    <section className="panel nb-panel">
      <div className="live-line"><h2><ClipboardList size={18}/>下一步</h2><b>{open.length}</b></div>
      {open.length===0&&<p className="live-fine">需要核查的事项会出现在这里。</p>}
      {open.slice(0,1).map(c=><Case key={c.key+c.changedAt} c={c} {...props} busy={busy}/>)}
      {open.length>1&&<details><summary>其余 {open.length-1} 项待办 <ChevronDown size={15}/></summary>
        {open.slice(1).map(c=><Case key={c.key+c.changedAt} c={c} {...props} busy={busy}/>)}
      </details>}
      {closed.length>0&&<details><summary>已处理 {closed.length} 项 <ChevronDown size={15}/></summary>
        {closed.map(c=><Case key={c.key} c={c} {...props} busy={busy}/>)}
      </details>}
      {correspondents.some(a=>a===actor)&&<details><summary>请其他岗位协助 <ChevronDown size={15}/></summary>
        <a href={'#/handoff?job='+job.id} className="text-button"><Users size={15}/>请其他岗位核查 <ArrowUpRight size={14}/></a>
        <HandoffReplies sessionRev={sessionRev} job={job.id}/>
      </details>}
    </section>
    <section className="panel nb-panel nb-memory">
      <details>
        <summary><h2><BookOpenCheck size={18}/>职责记录与核查口径</h2><span className="live-fine">{b?.checks||0} 轮 · {b?.entries.length||0} 条记录 <ChevronDown size={15}/></span></summary>
        <div className="nb-memory-body">
          <p className="live-fine">已核查 {b?.checks||0} 轮 · {b?.silent||0} 轮无新提醒 · {b?.entries.length||0} 条记录</p>
          {b?.pinned&&<div className="nb-receipt">已固定　{b.pinned}</div>}
          {!job.bid&&<details>
            <summary>固定核查口径 <ChevronDown size={15}/></summary>
            <div className="nb-editor">
              <label>本人确认的条件<textarea rows={3} value={note} maxLength={700} onChange={e=>setNote(e.target.value)} placeholder="例如，停机时长超过 25 分钟"/></label>
              <p className="live-fine">本职责的工具会解析可识别的数字阈值。请检查生成的规则，修改后需重新审批工具。</p>
              <div className="actions-row">
                <button className="btn" disabled={busy||!note.trim()||note.trim()===b?.pinned} onClick={()=>update(note)}><Check size={14}/>保存口径</button>
                {b?.pinned&&<button className="text-button" disabled={busy} onClick={()=>{setNote('');update('')}}>清除口径</button>}
              </div>
            </div>
          </details>}
          {!!b?.entries.length&&<details><summary>关键记录 <ChevronDown size={15}/></summary>
            {b.entries.map((e,i)=><div key={i} className="nb-log"><small>{when(e.at)}</small>{e.text}</div>)}
          </details>}
          {!!b?.samples?.length&&<details><summary>已积累 {b.samples.length} 份不同快照 <ChevronDown size={15}/></summary>
            {b.samples.map(s=><div key={s.id} className="nb-log"><small>{when(s.at)}</small>{s.values.map(v=>v.label+' '+v.value+v.unit).join(' · ')}</div>)}
          </details>}
        </div>
      </details>
    </section>
  </>
}
