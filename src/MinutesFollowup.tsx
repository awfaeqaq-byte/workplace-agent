import {useLayoutEffect,useRef,useState} from 'react'
import {ArrowRight,RefreshCw} from 'lucide-react'
import {meetingDraft} from '../shared/meeting-desk.ts'
import {reminderRoles,type ArchivedItem as Item,type ArchivedJob,type ArchiveProgress,type MinuteSource,type StoredMinutes} from '../shared/meeting-minutes.ts'
import {meetingRequest} from './meeting-audio.ts'
import {preparePrivateDuty} from './meeting-followup.ts'
import {workspaceOwner} from './workspace-intent.ts'
import MinutesCalendar,{downloadCalendar,type CalendarAction,type CalendarPreview} from './MinutesCalendar.tsx'
import {calendarTarget,localCalendarTime,sameTarget} from './meeting-calendar.ts'

type Props={record:StoredMinutes;source:MinuteSource;sessionRev:number;line:string
  onDraft:(goal:string,notes:string,reviewAt?:string)=>void;lost:(status:number)=>void}
type Draft=ReturnType<typeof meetingDraft>
const state={queued:'等待复查',running:'正在复查',active:'跟进中',failed:'复查失败',paused:'已暂停',revoked:'已撤销'}
const label={commitment:'待核对',revised:'有更正',change:'变更待核实',cancelled:'已取消',question:'待确认'}
const stamp=(time:string)=>new Date(time).toLocaleString('zh-CN',{hour12:false})

function Evidence({item}:{item:Item}){
  return <div className="ma-evidence">{item.quotes.map(q=><blockquote key={q.id}>
    <span>第 {q.line} 行{q.time?' · '+q.time:''}</span>
    <p>{q.speaker||'未标注发言人'}　{q.text}</p>
  </blockquote>)}</div>
}
function Progress({job}:{job:ArchivedJob}){
  return <div className="ma-progress">
    <div className="ma-inline"><strong>{state[job.status]}</strong>
      <a className="text-button" href={'#/live?job='+encodeURIComponent(job.id)}>查看原职责<ArrowRight size={14}/></a>
    </div>
    {job.role==='auto'?<small>会中已授权的自动提醒</small>:job.role==='mine'?<small>本人负责，只提醒我</small>:
      job.owner&&<small>{job.role==='other'?'由我私下核实':'记录的责任人'}　{job.owner}</small>}
    {job.condition&&<small>前置条件　{job.condition}</small>}
    {job.status!=='paused'&&job.status!=='revoked'&&<>
      {job.reviewAt&&<small>{job.reviewAt===job.reviewedAt?'已到点提醒':'核查提醒'}　{stamp(job.reviewAt)}</small>}
      {job.nextAt&&<small>下次复查　{stamp(job.nextAt)}</small>}
    </>}
    {job.outcome?.state==='closed'?<small>本人于 {stamp(job.outcome.at)} 登记办结凭证。记录仅在原职责可见。</small>:
      job.outcome?.state==='tracking'&&<small>{job.status==='paused'?'请到原职责核对后再恢复。':'可在原职责改期或登记凭证。'}</small>}
    {job.outcome?.state!=='closed'&&(job.error||job.summary)&&<details><summary>{job.error?'查看失败原因':'最近复查结果'}</summary>
      {!job.error&&job.checkedAt&&<small>复查于 {stamp(job.checkedAt)}</small>}
      <p>{job.error||job.summary}</p></details>}
  </div>
}

// Keep the original wording in Evidence. In the editable action, avoid
// carrying the speaker's "I" over to a different person's private reminder.
function suggestedAction(item:Item){
  if(item.kind!=='commitment'&&item.kind!=='revised')return item.action
  let value=item.action
  if(item.condition&&value.startsWith(item.condition))value=value.slice(item.condition.length).replace(/^[，,]\s*/,'')
  return value.replace(/^我(?:会|来|将|去|负责|承诺)?(?=核对|核查|检查|确认|复核|提交|处理|准备|整理|交付|回复|联系|排查|盘点|更新|完成)/,'')||item.action
}

function Editor({item,source,day,busy,back,proceed}:{item:Item;source:MinuteSource;day:string;busy:boolean
  back:()=>void;proceed:(draft:Draft)=>void}){
  const uncertain=source.audio||item.kind==='change'||item.kind==='question'
  const [role,choose]=useState<'mine'|'other'>()
  const [owner,assign]=useState(uncertain?'':item.owner)
  const [action,describe]=useState(()=>suggestedAction(item))
  const [due,schedule]=useState(uncertain?'':item.due)
  const [condition,requirement]=useState(item.condition)
  const [allowed,allow]=useState(false)
  const [id]=useState(()=>crypto.randomUUID())
  const person=role==='mine'?'我本人':owner.trim()
  const validTime=!due||Date.parse(due)>Date.now()
  const draft=meetingDraft({...item,id,owner:person,action:action.trim(),condition:condition.trim(),due:validTime?due:''},source.id,day)
  if(role)draft.notes+='\n'+reminderRoles[role]
  const tooLong=draft.goal.length>300||draft.notes.length>30000
  const ready=!!role&&!!person&&!!action.trim()&&(!item.condition||!!condition.trim())&&validTime&&!tooLong&&allowed
  return <div className="ma-editor">
    <Evidence item={item}/>
    {uncertain&&<small>请自行核对责任人和时间。问题、变更提议和机器转写都需要确认。</small>}
    <fieldset disabled={busy} onChange={()=>allow(false)}>
      <legend>这件事由谁负责？</legend>
      <div className="ma-inline ma-choice">
        <label><input type="radio" name="ma-owner" checked={role==='mine'} onChange={()=>choose('mine')}/>我本人负责</label>
        <label><input type="radio" name="ma-owner" checked={role==='other'} onChange={()=>choose('other')}/>提醒我向他人核实</label>
      </div>
      {role==='other'&&<label>责任人<input value={owner} maxLength={46} placeholder="核对后填写姓名" onChange={e=>assign(e.target.value)}/></label>}
      <label>跟进事项<textarea value={action} rows={2} maxLength={500} onChange={e=>describe(e.target.value)}/></label>
      <label>前置条件和限制<input value={condition} maxLength={200} placeholder={item.condition?'请保留原话中的条件':'无条件可留空'}
        onChange={e=>requirement(e.target.value)}/></label>
      {item.condition&&!condition.trim()&&<small role="alert">原话有前提，请补全后再继续。</small>}
      <label>核查时间（本机时间）<input aria-label="核查时间" type="datetime-local" value={due} onChange={e=>schedule(e.target.value)}/></label>
      {!validTime?<small role="alert">原时间已过，请改到未来，或清空时间。</small>:
        !due&&<small>不填时间将仅定期复查，不额外安排到点提醒。</small>}
    </fieldset>
    {tooLong&&<small role="alert">请缩短跟进事项或条件，职责说明最多 300 个字。</small>}
    <label className="ma-allow"><input type="checkbox" disabled={busy} checked={allowed} onChange={e=>allow(e.target.checked)}/>
      我已核对责任人、时间和条件，并获准仅将上方原话和更正用于本岗位的私人跟进。</label>
    <small>仅提醒本岗，不给他人派任务或发消息。下一页请保留原话和固定间隔，在 30 分钟内点「开始调查」。登记凭证并办结后暂停复查。</small>
    <div className="ma-inline">
      <button className="btn" onClick={back}>取消核对</button>
      <button className="btn primary" disabled={!ready||busy} onClick={()=>{
        if(ready&&(!due||Date.parse(due)>Date.now()))proceed(draft)
        else allow(false)
      }}>继续到职责草稿<ArrowRight size={14}/></button>
    </div>
  </div>
}

export default function MinutesFollowup({record,source,line,sessionRev,onDraft,lost}:Props){
  const [owner]=useState(()=>workspaceOwner())
  const [filter,choose]=useState(line)
  const [rows,setRows]=useState<ArchiveProgress['rows']>()
  const [editing,edit]=useState<Item>()
  const [preview,show]=useState<CalendarPreview>()
  const [error,warn]=useState('')
  const [busy,wait]=useState(false)
  const request=useRef<AbortController|undefined>(undefined)
  const selected=filter?rows?.filter(row=>row.item.quotes.some(q=>q.line===Number(filter))):rows
  function cancel(){request.current?.abort();request.current=undefined;wait(false);show(undefined);edit(undefined);warn('')}
  async function refresh(draft?:Draft,calendar?:CalendarAction){
    request.current?.abort()
    const check=new AbortController()
    request.current=check
    const current=()=>!check.signal.aborted&&request.current===check&&workspaceOwner()===owner
    if(!current())return
    const page=location.href
    const leave=()=>{if(current())cancel()}
    if(calendar){
      document.addEventListener('visibilitychange',leave)
      window.addEventListener('pagehide',leave)
    }
    if(!calendar?.preview)show(undefined)
    wait(true);warn('')
    try{
      // Recheck the saved entry and jobs before handing off even a draft.
      // Another tab can remove an archive or create the duty while editing.
      const state=await meetingRequest<ArchiveProgress>(sessionRev,
        'meetings/archive/'+encodeURIComponent(record.id)+'/progress',undefined,check.signal)
      if(!current())return
      if(state.id!==record.id||state.at!==record.at||state.sourceId!==source.id){lost(409);return}
      const row=state.rows.find(r=>r.item.id===editing?.id)
      setRows(state.rows)
      if(calendar){
        const {target,preview:before}=calendar
        const fresh=state.rows.find(r=>r.item.id===target.item)
        if(document.hidden||page!==location.href){show(undefined);return}
        if(!fresh||!sameTarget(target,calendarTarget(fresh))){
          show(undefined);warn('提醒已更新或失效，未下载。请核对原职责后重新预览。');return
        }
        try{
          const time=localCalendarTime(target.at)
          if(!before){show({...time,target});return}
          if(before.requested||!sameTarget(target,before.target)||time.zone!==before.zone||time.date!==before.date){
            show(undefined);warn('核查时间或本机时区已变化，请重新预览。');return
          }
          downloadCalendar(owner,target)
          show({...before,requested:true})
        }catch{
          show(undefined);warn('无法生成日历文件，请核对本机时间和时区后重试。')
        }
        return
      }
      if(draft){
        if(!row?.eligible){edit(undefined);warn('这条原话的跟进状态已改变，请先核对已有职责。');return}
        if(draft.reviewAt&&Date.parse(draft.reviewAt)<=Date.now()){warn('核查时间已过，请重新选择。');return}
        const prepared=await preparePrivateDuty(sessionRev,draft,check.signal)
        if(current())onDraft(prepared.goal,prepared.notes,prepared.reviewAt)
      }
    }catch(e){
      if(!current())return
      const status=(e as {status?:number}).status
      if(status&&[401,403,404,409].includes(status)){lost(status);return}
      if(status===422){warn((e as Error).message);return}
      show(undefined)
      setRows(undefined)
      warn(calendar?'暂时无法核对进度，未下载。请重新核对进度。':'暂时查不到本岗位的最新进度，未创建跟进。请重试。')
    }finally{
      if(calendar){
        document.removeEventListener('visibilitychange',leave)
        window.removeEventListener('pagehide',leave)
      }
      if(current()){request.current=undefined;wait(false)}
    }
  }
  useLayoutEffect(()=>{void refresh();return ()=>request.current?.abort()},[])
  return <section className="ma-follow" aria-label="会后跟进">
    <div className="ma-inline">
      <strong>{editing?'核对私人跟进':filter?'第 '+filter+' 行的跟进':'会后跟进'}</strong>
      {filter&&!editing&&<button className="text-button" onClick={()=>choose('')}>全部事项</button>}
      {!editing&&<button className="text-button" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={14}/>核对进度</button>}
    </div>
    {busy&&<small role="status">正在核对原会议和已有职责…</small>}
    {error&&<div className="ma-error" role="alert">{error}</div>}
    {editing?<Editor item={editing} source={source} day={record.day} busy={busy} back={cancel} proceed={draft=>void refresh(draft)}/>:<>
      <small>仅依据留存的原话摘录。{source.audio?'含机器转写，发言人、时间和数字需本人复核。':''}请先确认有无其他更正。</small>
      {selected?.length===0&&<p className="ma-empty">这里没有可提取的行动项或问题。请返回纪要核对原话。</p>}
      {selected&&<div className="ma-duties">{selected.map(row=>{
        const {item,prior,eligible,ambiguous,revised}=row
        const target=calendarTarget(row)
        return <article key={item.id} className="ma-duty">
          <div className="ma-inline"><strong>{item.clipped?'原话未完整留存':
            !revised&&prior?.outcome?.state==='closed'?'本人已确认办结':label[item.kind]}</strong>
            {item.condition&&<span>有前提条件</span>}
            {eligible&&<button className="btn" disabled={busy} onClick={()=>{show(undefined);edit(item);warn('')}}>核对跟进</button>}
          </div>
          <Evidence item={item}/>
          {ambiguous&&<small>已有职责无法唯一对应。请先在职责页核对本场记录。</small>}
          {revised&&<small>当前原话与已有职责的日期或更正不一致，请核对原职责。</small>}
          {prior&&!ambiguous&&<Progress job={prior}/>}
          {target&&<MinutesCalendar key={target.job+target.at} target={target} busy={busy}
            preview={sameTarget(target,preview?.target)?preview:undefined}
            check={calendar=>void refresh(undefined,calendar)} cancel={cancel}/>}
        </article>})}</div>}
      {selected?.some(row=>row.ambiguous)&&<a className="text-button" href="#/live">查看本岗职责<ArrowRight size={14}/></a>}
    </>}
  </section>
}
