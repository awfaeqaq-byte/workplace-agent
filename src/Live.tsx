import {RecoveryNotice} from './RecoveryNotice.tsx'
import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from 'react'
import {
  AlertCircle,ArrowRight,ArrowUpRight,Check,ChevronDown,ClipboardList,Clock3,Copy,Download,FileText,
  FileUp,Globe2,History,LoaderCircle,LockKeyhole,Pause,Pencil,Play,Plus,Radar,RefreshCw,
  SearchCheck,ShieldCheck,SquareTerminal,Table2,Trash2,Wrench,X,
} from 'lucide-react'
import type {LiveCommand,LiveEvidence,LiveInput,LiveJob,LiveMetric,LiveRun,LiveState} from '../shared/live.ts'
import {people,type Actor} from '../shared/flows.ts'
import {equipmentLines} from '../shared/equipment-update.ts'
import {Loading,Overlay} from './ui.tsx'
import {acknowledge,badgeChanged,unread} from './live-badges.ts'
import {request} from './live-request.ts'
import {watchEntry,watchDraft,watchPlan,unrecognizedPeriod,type WatchDraft} from './watch-intent.ts'
import type {CompanionOrigin} from '../shared/companion.ts'
import {calendarLabel,calendarStamp,isCalendarSchedule} from '../shared/live-calendar.ts'
import {deviceZone,LiveCalendar,periodDraft,type PeriodDraft} from './LiveCalendar.tsx'
import {useOpeningDraft} from './use-opening-draft.ts'
import {checkedFromLink} from './review-link.ts'
import {productionSample} from './workspace-samples.ts'
import {draftFileTypes,useDraftFiles} from './DraftFiles.tsx'
import {InspectionButton} from './Inspection.tsx'
import {askAboutReport} from './studio-client.ts'
import {LivePlan} from './LivePlan.tsx'
import {AgencyPanel} from './AgencyLive.tsx'
import {SourceChoices,WorkSourceCard,WorkSourceConsent,WorkSourcePicker,WorkVersion,useWorkSource,type SourceMode} from './LiveWorkSource.tsx'
import {RecordPreview} from './RecordPreview.tsx'
import {EquipmentQuotes} from './EquipmentQuotes.tsx'
import './live-plan.css'
import {editorMemory,workspaceOwner,workspaceFetch} from './workspace-intent.ts'
import {Notebook} from './Notebook.tsx'
import {ResearchOffer,ResearchSettings,ResearchPanel} from './ResearchPanel.tsx'
import {suggestResearch} from './research-suggestion.ts'
import {hasMeetingAccess} from '../shared/meeting-links.ts'
import {PolicySettings,PolicyPanel} from './PolicyPanel.tsx'
import {policyLines} from '../shared/policy.ts'
import {proofLines} from '../shared/policy-proof.ts'
import {DiscoveryPanel} from './DiscoveryPanel.tsx'
import {BidSettings,BidPanel} from './BidPanel.tsx'
import {bidLines} from '../shared/bid.ts'
import {CrmSettings} from './ResearchCrm.tsx'
import {crmLines} from '../shared/research-crm.ts'
import {downloadTool} from './live-export.ts'
import './live.css'

type Props={sessionRev:number;actor:Actor}
type Action=Exclude<LiveCommand['op'],'create'|'update'|'remember'|'case'|'policyReview'|'policyProof'>
type Submit=(cmd:LiveCommand)=>Promise<boolean>
const status:Record<LiveJob['status'],string>={
  queued:'等待调查',running:'调查中',active:'持续跟进',paused:'已暂停',failed:'调查失败',revoked:'已撤权',
}
const statusFor=(j:LiveJob)=>j.status==='paused'&&j.bindingLost?'待重新授权':
  j.status==='failed'&&j.feed&&j.error?.startsWith('等待本机数据')?'等待文件':status[j.status]
const inProgress=(j:LiveJob)=>j.status==='queued'||j.status==='running'
const when=(at:string)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
function cadence(minutes:number){
  if(minutes===10080)return '每周'
  if(minutes%1440===0)return minutes===1440?'每天':'每 '+minutes/1440+' 天'
  if(minutes%60===0)return minutes===60?'每小时':'每 '+minutes/60+' 小时'
  return '每 '+minutes+' 分钟'
}
// A local action never introduces a new file read, public query or special review.
function localSnapshot(job:LiveJob){
  return !!job.notes.trim()&&!job.feed&&!job.workFile&&!job.bindingLost&&!job.urls.length&&!job.query&&
    !job.onSignal&&!job.research&&!job.policy&&!job.bid&&!job.crm
}
function scheduleLabel(job:LiveJob){
  return job.calendar?isCalendarSchedule(job.calendar)?calendarLabel(job.calendar):'请核对计划时区和时刻':cadence(job.everyMinutes)+'复查'
}
function scheduledTime(job:LiveJob){
  if(!job.nextAt)return ''
  const calendar=job.calendar
  if(!isCalendarSchedule(calendar))return when(job.nextAt)
  const stamp=Date.parse(job.nextAt)
  const local=deviceZone()
  return calendarStamp(stamp,calendar.timeZone)+' · '+calendar.timeZone+
    (local&&local!==calendar.timeZone?'（本机 '+calendarStamp(stamp,local)+'）':'')
}
function safeUrl(raw:string){
  try{
    const url=new URL(raw)
    if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)return url
  }catch{}
}
const humanError=(e:unknown)=>e instanceof TypeError?'暂时连接不上本机服务，请检查服务是否在线。':e instanceof Error?e.message:'请求未完成，请重试。'

const example:LiveInput={
  goal:'跟踪装配线设备，良品率低于 95% 或停机时长超过 30 分钟时提醒我。',
  notes:'日期,设备,良品率,停机时长\n2026-12-01,A01,99.3%,8分钟\n2026-12-02,A01,99.1%,9分钟\n2026-12-03,A01,99.4%,6分钟\n2026-12-04,A01,98.8%,11分钟\n2026-12-05,A01,97.2%,16分钟\n2026-12-06,A01,93.1%,38分钟',
  urls:[],query:'',everyMinutes:60,
}

function localMinute(value?:string){
  if(!value)return ''
  const d=new Date(value)
  return Number.isFinite(d.getTime())?new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16):''
}

// A scheduled check also advances rev. Keep an open draft usable while the
// underlying configuration is unchanged, and never override another editor.
function sameSettings(a:LiveJob,b:LiveJob){
  return a.id===b.id&&a.goal===b.goal&&a.notes===b.notes&&a.query===b.query&&a.everyMinutes===b.everyMinutes
    &&a.calendar?.timeZone===b.calendar?.timeZone&&a.calendar?.at===b.calendar?.at&&a.calendar?.weekdays.join(',')===b.calendar?.weekdays.join(',')
    &&a.workFile?.name===b.workFile?.name&&a.workFile?.version===b.workFile?.version&&a.bindingLost===b.bindingLost
    &&JSON.stringify(a.research)===JSON.stringify(b.research)
    &&JSON.stringify(a.bid)===JSON.stringify(b.bid)
    &&JSON.stringify(a.crm)===JSON.stringify(b.crm)
    &&a.policy?.scope===b.policy?.scope&&a.policy?.text===b.policy?.text
    &&!!a.onFileChange===!!b.onFileChange&&!!a.onSignal===!!b.onSignal&&Boolean(a.feed)===Boolean(b.feed)&&(a.reviewAt||'')===(b.reviewAt||'')
    &&a.urls.join('\n')===b.urls.join('\n')&&b.status!=='revoked'&&(a.status==='paused')===(b.status==='paused')
}
const dutyDraft=editorMemory<{goal:string;notes:string;period:PeriodDraft;companion?:CompanionOrigin}>()
export function JobForm({sessionRev,job,submit,busy,cancel,error,clearError,conflict,draft,keepDraft,standalone=false,embedded=false,followPeriod=false}:{
  sessionRev:number;standalone?:boolean;embedded?:boolean;followPeriod?:boolean;draft?:WatchDraft;keepDraft?:boolean
  job?:LiveJob;submit:Submit;busy:boolean;cancel?:()=>void;error:string;clearError:()=>void;conflict?:boolean
}){
  const [owner]=useState(workspaceOwner)
  const [saved]=useState(()=>!embedded&&!job&&!draft?dutyDraft.read(owner):undefined)
  const [origin,setOrigin]=useState(draft?.companion??saved?.companion)
  const original=draft?.goal??saved?.goal
  // Only a fresh, untouched editor can follow text as the user types.
  // Imported duties (including meetings), saved drafts and edits keep their
  // explicit plan. Changing a form control also disables further inference.
  const infer=useRef(!job&&!saved&&(!draft||followPeriod))
  const addressEdited=useRef(false)
  const [period,setPeriod]=useState(()=>saved?.period??periodDraft(job?{minutes:job.everyMinutes,calendar:job.calendar}:draft))
  const {calendar}=period
  const everyMinutes=calendar?1440:Number(period.minutes)
  const [restored,restore]=useState(!!saved)
  const [goal,setGoal]=useState(job?.goal??draft?.goal??saved?.goal??'')
  const [addresses,setAddresses]=useState((job??draft)?.urls.join('\n')??'')
  const [notes,setNotes]=useState(job?.notes??draft?.notes??saved?.notes??'')
  const hint=job?undefined:draft?.studio?.fileHint
  const [mode,setMode]=useState<SourceMode>(job?.bindingLost||job?.workFile||hint?'workspace':job?.feed?'feed':'notes')
  const feed=mode==='feed',workspace=mode==='workspace',watching=feed||workspace
  const [research,setResearch]=useState<LiveInput['research']>(job?.research)
  const [policy,setPolicy]=useState<LiveInput['policy']>(job?.policy)
  const [bid,setBid]=useState<LiveInput['bid']>(job?.bid)
  const [crm,setCrm]=useState<LiveInput['crm']>(job?.crm)
  const [onFileChange,setFileChange]=useState(job?!!job.onFileChange:!!hint)
  const [customResearch,customize]=useState(false)
  const [methodsOpen,showMethods]=useState(false)
  const special=!!(bid||crm||policy)
  const [review,setReview]=useState(localMinute(job?.reviewAt??draft?.reviewAt))
  const [query,setQuery]=useState(job?.query??'')
  const [conditional,setConditional]=useState(!!job?.onSignal)
  const verifying=useRef<AbortController|undefined>(undefined)
  const [checkingOrigin,checkOrigin]=useState(false)
  useEffect(()=>()=>verifying.current?.abort(),[])
  const [invalid,setInvalid]=useState('')
  const picker=useRef<HTMLInputElement>(null)
  const form=useRef<HTMLFormElement>(null)
  // Consent follows the exact plan. Do not leave a one-render window where
  // a changed destination or schedule can use the previous authorization.
  const scope=useMemo(()=>({}),[mode,goal,onFileChange,period,review,addresses,query,conditional,research,policy,crm,bid])
  const work=useWorkSource(workspace,sessionRev,scope,job?.bindingLost?undefined:job?.workFile??hint)
  function source(next:SourceMode){
    if(next===mode||job?.bindingLost)return
    setMode(next);setInvalid('');clearError()
    setFileChange(next==='workspace'?(!job?.workFile||!!job.onFileChange):next==='feed'&&!!job?.feed&&!!job.onFileChange)
  }
  // An ordinary editor has its own registration. Confirmed inbox suggestions
  // keep their issued request ID across tabs, even if a response gets lost.
  const registration=useRef<{key:string;body:string}|undefined>(undefined)
  const full=Boolean(research||policy||crm||bid||goal||addresses||notes||query||watching)
  const preserve=(nextGoal:string,nextNotes:string,nextPeriod=period)=>{
    if(job||keepDraft||embedded)return
    restore(false)
    // A restored draft cannot reopen web access, a watched path, a bid, a
    // policy review or a CRM grant. These need a separate explicit choice.
    const text=bid||crm||policy||watching?'':nextNotes
    // This reference has no authority or operation key. A recovered form
    // must recheck the same card version before obtaining its registration.
    dutyDraft.save(owner,nextGoal||text?{goal:nextGoal,notes:text,period:nextPeriod,companion:nextGoal.trim()===original?origin:undefined}:undefined)
  }
  function changeGoal(next:string){
    const parsed=watchDraft(next)
    const nextPeriod=infer.current?periodDraft(parsed??(embedded?watchPlan(next):unrecognizedPeriod(next,60))):period
    if(embedded&&!addressEdited.current){
      const hints=draft?.urls??[]
      const seeded=draft&&watchDraft(draft.goal)?.urls.length
      const urls=parsed?.urls.length?parsed.urls:seeded||/https?:\/\//i.test(next)?[]:hints
      setAddresses(urls.join('\n'))
    }
    setGoal(next);setPeriod(nextPeriod);setInvalid('');preserve(next,notes,nextPeriod)
  }
  function changePeriod(next:PeriodDraft){
    infer.current=false
    setPeriod(next);preserve(goal,notes,next);setInvalid('')
  }
  function forgetDraft(){
    infer.current=true
    setOrigin(undefined);setPeriod(periodDraft())
    setGoal('');setNotes('');preserve('','')
  }
  function seed(){
    setGoal(example.goal);setNotes(example.notes);setPeriod(periodDraft());setInvalid('')
  }
  function tryProduction(){
    setGoal(productionSample.goal)
    setNotes(productionSample.notes)
    setInvalid('')
  }
  function followSite(){
    setGoal('关注 Python 官方下载页，核对发布版本与更新说明。')
    setAddresses('https://www.python.org/downloads/');setPeriod({minutes:'1440'});setInvalid('')
  }
  const imports=useDraftFiles({form:'live',scope,text:notes,locked:busy||checkingOrigin||watching||!!conflict,
    apply:text=>{setNotes(text);preserve(goal,text);setInvalid('')},warn:setInvalid})
  const uploading=imports.blocked
  const urls=bid||crm?[]:Array.from(new Set(addresses.split(/\n/).map(v=>v.trim()).filter(Boolean)))
  const publicQuery=bid||crm?'':query.trim()
  const proposal=!job&&!restored&&!customResearch&&!bid&&!crm&&!policy&&!research&&!publicQuery&&!urls.length
    ?suggestResearch(goal):undefined
  const schedule=calendar?isCalendarSchedule(calendar)?calendarLabel(calendar):'':
    Number.isInteger(everyMinutes)&&everyMinutes>=1&&everyMinutes<=10080?cadence(everyMinutes):''
  const blocked=busy||checkingOrigin||uploading||conflict||!!calendar&&!isCalendarSchedule(calendar)||
    !watching&&notes.length>30000||workspace&&!work.grant
  const needsSource=!research&&!watching&&!urls.length&&!publicQuery&&!notes.trim()
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(busy||uploading||conflict||verifying.current||workspaceOwner()!==owner)return
    // Enter, an inspection follow-up and the ordinary start button do not
    // grant a suggested search. Only the explicit online submitter can do so.
    let grant=research
    if((e.nativeEvent as SubmitEvent).submitter?.getAttribute('name')==='publicResearch'){
      if(!proposal)return
      const subject=proposal.subject||String(new FormData(e.currentTarget).get('publicSubject')??'').trim()
      if(subject.length<2)return setInvalid('请填写至少两个字的公开主题，或只跟进本机资料。')
      grant={...proposal,subject,confirmed:true}
    }
    if(embedded&&hasMeetingAccess([goal,addresses,query,watching?'':notes,grant?.subject].join('\n')))
      return setInvalid('请移除口令或入会信息，会议请在听会时授权。')
    if(calendar&&!isCalendarSchedule(calendar))return setInvalid('请至少选一天，并核对复查时刻和时区。')
    if(workspace&&!work.grant)return setInvalid('请先选择工作区文件并确认持续读取范围。')
    if(review&&!Number.isFinite(Date.parse(review)))return setInvalid('请检查到点提醒的日期和时间。')
    const reviewAt=review&&review===localMinute(job?.reviewAt)?job?.reviewAt:review?new Date(review).toISOString():''
    const input:LiveInput={research:grant,policy,crm,bid,goal:goal.trim(),urls,query:publicQuery,notes:watching?'':notes.trim(),
      feed,workFile:work.grant,onFileChange:watching&&onFileChange,reviewAt,onSignal:!!publicQuery&&conditional,everyMinutes,...calendar&&{calendar}}
    if(bid&&(!bid.project.trim()||!bid.lot.trim()||!bid.party.trim()||!bid.archive.trim()||!bid.receipt.trim()||!watching&&!input.notes))
      return setInvalid('请填写完整的投标回执和公告档案来源，并导入档案或指定本机文件。')
    if(crm&&(crm.source.trim().length<2||!watching&&!input.notes))return setInvalid('请填写询盘资料来源，并导入明细或指定本机文件。')
    if(policy){
      if(policy.scope.trim().length<2||!watching&&!input.notes)return setInvalid('请填写需要核查的业务范围，并提供本部门制度。')
      if(policy.text.trim()?urls.length!==0:urls.length!==1)return setInvalid('请选择一种来源，粘贴政策或只填一个公开原文地址。')
      if(input.query||research&&research.topic!=='public')return setInvalid('请清空手写搜索词。如需查反证，可另外授权自定公开主题。')
    }
    if(input.onSignal&&!urls.length&&!input.notes&&!watching)return setInvalid('按需搜索需要一份内部资料或一个指定网址。')
    if(input.goal.length<2)return setInvalid('请用至少两个字描述需要跟进的事项。')
    if(input.goal.length>300)return setInvalid('请把跟进目标缩短至 300 字以内。')
    if(!grant&&needsSource)return setInvalid('请添加内部资料、公开网址、公开搜索词或持续读取的文件。')
    if(urls.length>4)return setInvalid('最多可添加 4 个公开网址，每行一个。')
    if(urls.some(item=>item.length>2000))return setInvalid('每个网址最多 2,000 个字符。')
    if(urls.some(item=>!safeUrl(item)))return setInvalid('请逐行输入完整的 http 或 https 网址，勿包含登录凭证。')
    if(!Number.isInteger(input.everyMinutes)||input.everyMinutes<1||input.everyMinutes>10080)return setInvalid('请设置 1 至 10,080 之间的整数分钟数。')
    setInvalid('')
    let ok:boolean
    if(job)ok=await submit({op:'update',id:job.id,rev:job.rev,input})
    else{
      const body=JSON.stringify(input)
      if(origin&&input.goal===original){
        const ctrl=new AbortController()
        verifying.current=ctrl
        checkOrigin(true)
        try{
          const response=await workspaceFetch('/v1/companion/draft',{method:'POST',cache:'no-store',
            headers:{'content-type':'application/json','x-session-revision':String(sessionRev)},
            body:JSON.stringify({...origin,goal:input.goal}),signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(10_000)])})
          const result=await response.json()
          if(ctrl.signal.aborted||workspaceOwner()!==owner)return
          if(!response.ok||!result.verified||typeof result.key!=='string')return setInvalid(result.message||'原建议已变化，请返回收件箱重新核对。')
          registration.current={key:result.key,body}
        }catch{
          if(!ctrl.signal.aborted)setInvalid('暂时无法核对原建议，未开始调查。请检查连接后重试。')
          return
        }finally{
          verifying.current=undefined
          if(!ctrl.signal.aborted)checkOrigin(false)
        }
      }else if(registration.current?.body!==body)registration.current={key:crypto.randomUUID(),body}
      restore(false)
      ok=await submit({op:'create',key:registration.current.key,input})
    }
    if(!ok&&workspace&&workspaceOwner()===owner){work.confirm(false);work.refresh()}
  }
  return <form ref={form} className={'live-form'+(standalone?' lv-setup':' lv-modal-form')} onSubmit={save}>
    <section className={standalone?'panel lv-source':'lv-source'}>
    <fieldset disabled={busy||checkingOrigin}>
      {keepDraft&&<p className="nx-draft-note" role="status">已保留另一份未提交的草稿。本次带入的内容只在此页编辑，离开前请确认是否开始调查。</p>}
      {!job&&draft?.studio&&<p className="nx-draft-note" role="status">
        来自执行中心。{hint?'请核对文件版本并确认读取范围。':draft.notes?'导入的是当时的文字，资料有变化时请补充新证据。':'需要补充核查资料。'}分析结论未作为资料带入。
      </p>}
      {restored&&<p className="nx-draft-note" role="status"><span>已恢复未提交的文字，请重新核对资料、复查计划和授权。</span>
        <button type="button" onClick={forgetDraft}>清除草稿</button></p>}
      <div className="live-field">
        <div className="live-line">
          <label className="live-label" htmlFor="lv-goal">{embedded?'跟进目标':'长期职责'}</label>
        </div>
        <textarea id="lv-goal" value={goal} onChange={e=>changeGoal(e.target.value)} maxLength={300} rows={2} placeholder="想让管家持续关注什么？哪些变化值得提醒你？"/>
        {!embedded&&!job&&!full&&<div className="lws-examples">
          <InspectionButton rev={sessionRev} kind="live" apply={sample=>{
            setGoal(sample.goal);setNotes(sample.notes);setInvalid('')
            requestAnimationFrame(()=>document.getElementById('lv-goal')?.focus())
          }}/>
          <button type="button" className="text-button" onClick={tryProduction} title="用六天合成记录核对产线变化和设备换新成本"><Radar size={15}/>试试不设阈值的产线调查</button>
          <button type="button" className="text-button" onClick={seed}><Table2 size={15}/>填入示例资料</button>
          <button type="button" className="text-button" onClick={followSite}><Globe2 size={15}/>填入 Python 官网</button>
        </div>}
      </div>
      {embedded&&!special&&<button type="button" className="text-button hw-methods" aria-expanded={methodsOpen}
        onClick={()=>showMethods(!methodsOpen)}>专项核验 · 投标、询盘与制度 <ChevronDown size={15}/></button>}
      {(!embedded||methodsOpen||special)&&<section className={'lv-methods'+(special?' selected':'')} aria-label="专项核验方式">
      {!embedded&&<h3>专项核验<small>按需开启</small></h3>}
      {!policy&&!crm&&<BidSettings input={bid} locked={!!job?.bid} change={v=>{setResearch(undefined);setBid(v)}}/>}
      {!bid&&!policy&&<label className="live-feed-toggle"><input type="checkbox" checked={!!crm} onChange={e=>{
        setResearch(undefined)
        setCrm(e.target.checked?{confirmed:true,source:'',complete:false,publications:''}:undefined)
      }}/><span>核查 CRM 询盘{crm?' · 我确认本岗位获准读取导入的客户和项目资料':'（限已授权）'}</span></label>}
      {bid?null:crm?<CrmSettings input={crm} change={setCrm} grant={research} permit={setResearch} suggestion={job?.runs[0]?.discovery?.search}/>:
      <PolicySettings input={policy} onChange={setPolicy}
        fill={!job&&!watching&&!goal&&!notes&&!research&&!query&&!addresses&&!policy?.text&&!policy?.scope?sample=>{
          setGoal('检查线上订单要求与本部门制度，复核展示时点和记录留存。')
          setNotes(sample.notes)
          setPolicy({scope:sample.scope,text:sample.text})
        }:undefined}/>}
      </section>}
      <div className="live-field lws-source">
        <div className="live-line">
          <label className="live-label" htmlFor={workspace?'lv-work-file':feed?undefined:'lv-notes'}>{bid?'公告档案明细':policy?'本部门制度':crm?'CRM 询盘明细':embedded?'本机资料':'内部资料'}</label>
          {!watching&&<div className="live-upload">
            <input type="file" aria-label="选择资料文件" accept={draftFileTypes} ref={picker} onChange={e=>{
              const chosen=e.target.files?.[0]
              e.target.value=''
              if(chosen)void imports.select(chosen)
            }}/>
            <button type="button" className="text-button" onClick={()=>picker.current?.click()}><FileUp size={15}/>{imports.reading?'读取中…':notes?'从文件替换':'导入文件'}</button>
          </div>}
        </div>
        <SourceChoices mode={mode} pick={source} locked={!!job?.bindingLost}/>
        <textarea id="lv-notes" className="live-data" rows={notes.includes('\n')?5:3} disabled={watching} hidden={watching} value={notes} {...imports.drop}
          placeholder={bid?'粘贴含表头的完整公告档案':'拖入文件，或粘贴带表头的表格、会议记录或业务说明'} onChange={e=>{setNotes(e.target.value);preserve(goal,e.target.value)}} aria-describedby="lv-limit" spellCheck={false}/>
        {!watching&&<>
          <div className="live-line live-fine" id="lv-limit">
            <span>Excel (.xlsx) 或 UTF-8 文本 · 仅读本次内容</span>
            <span className={notes.length>30000?'live-danger':''}>{notes.length.toLocaleString()} / 30,000</span>
          </div>
          {embedded&&!bid&&!policy&&!crm&&(!notes||notes===productionSample.notes)&&<div className="actions-row">
            {notes&&<small>已选 A01 的 6 天模拟数据，含停机、残值和报价。</small>}
            <button type="button" className="text-button" onClick={()=>{setNotes(notes?'':productionSample.notes);setInvalid('')}}>
              <Table2 size={15}/>{notes?'移除样例':'使用机械臂样例'}
            </button>
          </div>}
          <RecordPreview text={notes}/>
          {!crm&&!bid&&!policy&&<EquipmentQuotes text={notes} scope={scope} locked={busy||checkingOrigin||uploading||!!conflict}
            apply={value=>{setNotes(value);preserve(goal,value);setInvalid('')}}/>}
        </>}
        {workspace&&<WorkSourcePicker work={work} lost={!!job?.bindingLost} onPick={()=>{setInvalid('');clearError()}}/>}
        {feed&&<p className="live-fine">{job?.feed?'继续使用原来分配的 CSV 路径。':'创建后分配本机专属 CSV 路径。将数据保存到该路径后，管家会定时重读。'}</p>}
        {watching&&notes&&<p className="live-fine">之前粘贴的资料不会提交。切回「本次导入」可继续编辑。</p>}
        {watching&&<label className="live-feed-toggle"><input type="checkbox" checked={onFileChange} onChange={e=>setFileChange(e.target.checked)}/>文件更新时提前复查</label>}
        {feed&&onFileChange&&<p className="live-fine">连续写入会合并，约每 10 秒最多唤醒一次。{!bid&&'填写网址或搜索词后，提前复查也会按授权联网。'}定时检查继续保留。</p>}
      </div>
      {!crm&&!bid&&<><div className="lv-public-sources"><div className="live-field live-links">
        <label htmlFor="lv-urls">公开网址</label>
        <textarea id="lv-urls" rows={2} value={addresses} placeholder="每行一个完整网址，最多 4 个" onChange={e=>{addressEdited.current=true;setAddresses(e.target.value)}} spellCheck={false}/>
      </div>
      <div className="live-field">
        <label htmlFor="lv-query">公开搜索词</label>
        <input type="text" id="lv-query" maxLength={100} value={query} onChange={e=>setQuery(e.target.value)} placeholder="可选，填写适合公开查询的关键词" aria-describedby="lv-public"/>
      </div>
      </div>
      {job?.runs[0]?.discovery?.search&&!query&&<button type="button" className="text-button" onClick={()=>{setQuery(job.runs[0].discovery?.search||'');setConditional(true)}}>
        填入建议公开词「{job.runs[0].discovery?.search}」</button>}
      {query.trim()&&<label className="live-feed-toggle"><input type="checkbox" checked={conditional} onChange={e=>setConditional(e.target.checked)}/>仅在发现异常、成本机会或相关事件时搜索</label>}
      <div id="lv-public" className="live-fine">选填。搜索词发给必应。仅填可公开的关键词和网址。</div>
      <ResearchSettings value={research} onChange={setResearch} onCustomize={()=>customize(true)}/></>}
    </fieldset>
    </section>
    <aside className={standalone?'panel lv-schedule':'lv-schedule'}>
    <fieldset disabled={busy||checkingOrigin}>
      <div className="live-line lv-heading"><h2><Clock3 size={18}/>复查计划</h2></div>
      {!job&&origin&&<p className="live-fine">{checkingOrigin?'正在核对原建议…':goal.trim()===original?
        '创建成功后，可从原收件箱建议查看进度。':'目标已修改，将独立创建职责，原收件箱建议不会关联。'}</p>}
      <LiveCalendar value={period} change={changePeriod} paused={job?.status==='paused'}/>
      <div className="live-line live-reminder">
        <label className="live-label" htmlFor="lv-review">到点提醒 <small>可选</small></label>
        <div className="actions-row">
          <input type="datetime-local" id="lv-review" value={review} onChange={e=>setReview(e.target.value)} aria-describedby="lv-reminder-note"/>
          {review&&<button className="text-button" type="button" onClick={()=>setReview('')}>清除提醒</button>}
        </div>
      </div>
      <p className="live-fine" id="lv-reminder-note">按本机时间{calendar&&deviceZone()?'（'+deviceZone()+'）':''}单独提醒一次。职责启用时，资料没变也会提醒。</p>
    </fieldset>
    <LivePlan feed={feed} workspace={workspace} workFile={work.selected} onFileChange={onFileChange} notes={notes} addresses={urls} query={publicQuery}
      conditional={conditional} policy={!!policy} bid={!!bid} crm={!!crm} research={research} minutes={everyMinutes} calendar={calendar}
      review={review} paused={job?.status==='paused'} suggested={!!proposal}/>
    {workspace&&<WorkSourceConsent work={work} online={!!(urls.length||publicQuery||research)} disabled={busy||checkingOrigin||!!conflict}/>}
    {conflict?<div role="alert" className="live-warning">职责设置或授权已在别处变更。你的草稿还在，请先复制需保留的内容，再关闭查看最新状态。</div>
      :(invalid||error)&&<div role="alert" className="live-error"><AlertCircle size={16}/>{invalid||error}</div>}
    {embedded&&!proposal&&!error&&!invalid&&needsSource&&<p className="live-fine">可添加一份本机资料、选择工作文件，或填写公开网址或搜索词。</p>}
    <div className="actions-row end live-actions">
      {cancel&&<button className="btn" type="button" disabled={busy} onClick={()=>{if(!embedded&&!job&&!keepDraft)dutyDraft.save(owner,undefined);cancel()}}>取消</button>}
      {!job&&!watching&&!research&&!policy&&!bid&&!crm&&!query.trim()&&!urls.length&&!!notes.trim()&&
        <InspectionButton kind="notes" rev={sessionRev} input={{goal,notes}} disabled={busy||checkingOrigin||uploading||notes.length>30000||goal.trim().length<2}
          follow={!calendar&&!review&&Number.isInteger(everyMinutes)&&everyMinutes>=1&&everyMinutes<=10080?
            {cadence:cadence(everyMinutes),start:()=>form.current?.requestSubmit()}:undefined}/>}
      <button className={proposal?'btn':'btn primary'} type="submit" disabled={blocked||(embedded||!!proposal)&&(goal.trim().length<2||needsSource)}>
        {busy||checkingOrigin?<LoaderCircle size={16} className="spin"/>:<ArrowRight size={16}/>}
        {embedded?'确认开始跟进':!job?'开始调查':job.status==='paused'?'保存资料，保持暂停':'保存并重新调查'}
      </button>
    </div>
    {proposal&&<ResearchOffer key={goal} offer={proposal} schedule={schedule} advance={watching&&onFileChange} disabled={!!blocked||!schedule}
      onEdit={()=>{setInvalid('');if(workspace)work.confirm(false)}}/>}
    </aside>
    {imports.dialog}
  </form>
}

function report(job:LiveJob,run:LiveRun){
  const sections=[['自主查证',run.research?[run.research.summary,...run.research.steps.map(v=>v.target+' · '+v.detail)]:[]],['主动发现',run.discovery?[run.discovery.summary,...run.discovery.evidence,...run.discovery.counter,...run.discovery.next,...(run.discovery.economics?.workings??[]),run.discovery.economics?.conclusion||'']:[]],['发现',run.findings],['变化',run.changes],['下一步',run.next],['限制',run.warnings],['调查记录',run.trace]] as const
  const text=['Nexus　调查报告',run.goal||'当前职责　'+job.goal,run.at,run.model||'本地规则',run.summary,
    ...(run.workVersion?['本轮工作文件版本 '+run.workVersion]:[]),
    ...(run.bid?bidLines(run.bid,job.status==='active'&&job.runs[0]?.at===run.at):[]),
    ...(run.policy?policyLines(run.policy,job.policyReviews):[]),
    ...(run.policy?proofLines(job,run.policy):[]),
    ...(run.discovery?.crm?crmLines(run.discovery.crm):[]),
    ...(run.discovery?.equipmentReview?equipmentLines(run.discovery.equipmentReview):[]),
    ...sections.flatMap(([title,rows])=>rows.length?['',title,...rows.map(row=>'• '+row)]:[]),
    '',...run.metrics.map(m=>m.label+'　'+m.value+m.unit+(m.previous!=null?'　上次 '+m.previous+m.unit:'')),
    ...run.evidence.flatMap((e,i)=>['','['+(i+1)+'] '+e.title,e.url,e.at,e.excerpt,'摘要值 '+e.digest]),
    ...(run.tool?['',run.tool.name,run.tool.description,'版本 '+run.tool.version,...run.tool.rules,...run.tool.checks]:[]),
  ].join('\n')
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}))
  link.download='Nexus-调查报告-'+run.at.replace(/[^\d]/g,'').slice(0,14)+'.txt'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),3000)
}
function Items({rows}:{rows:string[]}){
  return <ul className="live-list">{rows.map((item,i)=><li key={i}>{item}</li>)}</ul>
}
function Evidence({source,n}:{source:LiveEvidence;n:number}){
  const url=safeUrl(source.url)
  return <details className="live-source">
    <summary>
      <span className="live-source-icon">{url?<Globe2 size={18}/>:<FileText size={18}/>}</span>
      <span><strong>{source.title||'资料 '+n}</strong><small>依据 {n}　{url?.hostname||'本机资料'} · {when(source.at)}</small></span>
      <ChevronDown size={16}/>
    </summary>
    <div className="live-source-body">
      <blockquote>{source.excerpt||'该来源没有可展示的文本摘录。'}</blockquote>
      {url&&<div className="actions-row">
        <a href={'#/desk?url='+encodeURIComponent(url.href)} className="text-button">在工作区核阅 <ArrowRight size={15}/></a>
        <a href={url.href} target="_blank" rel="noreferrer" className="text-button">打开来源 <ArrowUpRight size={15}/></a>
      </div>}
      {source.parent&&<p className="live-fine">来自 {source.parent}</p>}
      <p className="live-fine">内容指纹 <code>{source.digest}</code></p>
    </div>
  </details>
}
const displayNumber=(value:number)=>value.toLocaleString('zh-CN',{maximumSignificantDigits:10})
function Metric({metric:m}:{metric:LiveMetric}){
  const change=m.previous!=null?m.value-m.previous:undefined
  return <div className="live-metric">
    <small>{m.label}</small>
    <strong>{displayNumber(m.value)}{m.unit}</strong>
    <small>{change===undefined?'首次记录':change===0?'与上次相同':'上次 '+displayNumber(m.previous!)+m.unit} · 依据 {m.source+1}</small>
  </div>
}
function Results({run,job,past=false,busy,submit,ask}:{run:LiveRun;job:LiveJob;past?:boolean;busy?:boolean;submit?:Submit;ask?:()=>void}){
  const raw=run.metrics.length>0&&<div className="live-metrics">{run.metrics.map((m,i)=><Metric key={i} metric={m}/>)}</div>
  const prominent=run.discovery&&(run.discovery.priority!=='quiet'||!!run.discovery.crm||!!run.discovery.equipmentReview)
  return <section className={'live-stack'+(past?'':' panel live-results')}>
    <div className="live-line">
      <h2><SearchCheck size={19} className="live-panel-icon"/>{past?'历史结论':job.status==='active'?'本次调查':'最近一次完成的调查'}</h2>
      <button className="text-button" onClick={()=>report(job,run)}><Download size={15}/>导出报告</button>
    </div>
    {run.goal&&(past||run.goal!==job.goal)&&<p className="live-fine">本轮调查目标　{run.goal}</p>}
    {run.workVersion&&<p className="live-fine">本轮工作文件版本 <WorkVersion value={run.workVersion}/></p>}
    {!!run.steps?.length&&<div className="nx-process" aria-label="本轮检查路径">{run.steps.map((step,i)=><span key={i}>{step}</span>)}</div>}
    <div className="live-summary">
      <p>{run.summary}</p>
      <div className="live-line"><span><time dateTime={run.at}>{when(run.at)}</time> · {run.model||'本地规则'}{run.reused?' · 已复用工具':''}</span>
        {ask&&<button type="button" className="text-button" onClick={ask} disabled={busy} title="在执行中心预览资料，再向模型提问">追问这轮结果 <ArrowRight size={14}/></button>}
      </div>
    </div>
    {run.bid&&<BidPanel data={run.bid} current={!past&&job.status==='active'}/>}
    {run.policy&&<PolicyPanel data={run.policy} job={job} busy={busy} submit={past?undefined:submit}/>}
    {prominent&&run.discovery&&<DiscoveryPanel data={run.discovery} hideSummary={run.summary.includes(run.discovery.summary)}/>}
    {run.research&&<ResearchPanel data={run.research}/>}
    {run.researched&&<div className="live-fine">本轮已按授权检索「{run.researched}」。请在原始依据中核对出处。</div>}
    {run.warnings.length>0&&<div className="live-warning"><AlertCircle size={16}/><Items rows={run.warnings}/></div>}
    {run.changes.length>0&&<div className="live-delta"><h3>比上次有哪些变化</h3><Items rows={run.changes}/></div>}
    {prominent&&run.metrics.length>3?<details className="live-trace">
      <summary>核对全部 {run.metrics.length} 项指标与记录 <ChevronDown size={16}/></summary>
      {raw}
      {run.findings.length>0&&<Items rows={run.findings}/>}
    </details>:<>
      {raw}
      {!run.policy&&run.findings.length>0&&<div><h3>调查发现</h3><Items rows={run.findings}/></div>}
    </>}
    {run.next.length>0&&<div><h3>{prominent?'补充核查':'建议下一步'}</h3><Items rows={run.next}/></div>}
    {run.evidence.length>0&&<div className="live-evidence">
      <h3>原始依据 <span>{run.evidence.length}</span></h3>
      {run.evidence.map((s,i)=><Evidence key={i} source={s} n={i+1}/>)}
    </div>}
    {run.trace.length>0&&<details className="live-trace">
      <summary><SquareTerminal size={16}/>查看执行记录 <ChevronDown size={16}/></summary>
      <ol>{run.trace.map((step,i)=><li key={i}>{step}</li>)}</ol>
    </details>}
    {past&&run.tool&&<div><h3>{run.tool.name}</h3><p className="live-fine">版本 {run.tool.version}</p><Items rows={run.tool.rules}/></div>}
  </section>
}
function ToolPanel({job,busy,approve}:{job:LiveJob;busy:boolean;approve:()=>void}){
  const [failedVersion,setFailedVersion]=useState('')
  const tool=job.runs[0]?.tool
  if(!tool)return null
  const ok=job.approved===tool.version
  const active=job.status==='active'
  return <section className="panel live-tool">
    <div className="live-line">
      <h2><Wrench size={18} className="live-panel-icon"/>管家生成的工具</h2>
      <span className={'tag '+(ok?'':active?'alert':'dim')}>{ok?'已批准':active?'待审批':'未启用'}</span>
    </div>
    <div className="live-tool-title">
      {tool.kind==='table'?<Table2 size={22}/>:<Radar size={22}/>}
      <div><h3>{tool.name}</h3><small>版本 {tool.version}</small></div>
    </div>
    <p className="live-fine">{tool.description}</p>
    {tool.kind==='table'&&tool.fields.length>0&&<div className="live-fields">{tool.fields.map((field,i)=><span key={i}>{field}</span>)}</div>}
    <Items rows={tool.rules}/>
    {tool.checks.length>0&&<details className="live-trace">
      <summary><ShieldCheck size={16}/>查看试跑检查 <ChevronDown size={16}/></summary>
      <Items rows={tool.checks}/>
    </details>}
    {active&&<div className="live-tool-action">
      {ok?<button className="btn" disabled={busy||!tool.program} onClick={()=>setFailedVersion(downloadTool(job)?'':tool.version)}><Download size={16}/>导出工具</button>
        :<button className="btn primary" disabled={busy} onClick={approve}><Check size={16}/>批准并复算</button>}
      <p className="live-fine">{!ok?localSnapshot(job)?'点击后立即复算，后续调查会复用本版规则。':'目前只做预览。批准后才会在后续调查中复用此版本。':tool.program
        ?'离线 HTML 内含字段名、关注词和规则，不含原始数据。导出后可独立运行，请妥善保管。':'此版本缺少离线规则，请先复查。'}</p>
      {ok&&failedVersion===tool.version&&<p role="alert" className="live-error">规则不完整或含网址，未导出。请检查资料后复查。</p>}
    </div>}
  </section>
}

const actions={
  approve:['批准复用这个工具？','批准后立即复算，以后同一职责可继续使用这个版本。','确认批准'],
  revoke:['撤销这项职责的授权？','管家将停止跟进，工具授权同时撤销。资料和历史保留供查看，本操作无法恢复。','确认撤权'],
  delete:['删除这项职责？','此操作会清除该职责、资料和所有调查记录，无法恢复。','确认删除'],
} as const
type Decision=keyof typeof actions
function Review({job,action,submit,busy,close,error}:{job:LiveJob;action:Decision;submit:Submit;busy:boolean;close:()=>void;error:string}){
  const [question,detail,label]=actions[action]
  const tool=job.runs[0]?.tool
  return <Overlay title={question} close={close}>
    <div className="live-dialog">
      <strong>{job.goal}</strong>
      {action==='revoke'&&<p className="live-fine">当前状态　{statusFor(job)}</p>}
      {action==='approve'&&tool&&<div className="live-review">
        <h3>{tool.name}</h3>
        <p className="hint">版本 {tool.version}　·　{scheduleLabel(job)}</p>
        <Items rows={tool.rules}/>
        {tool.checks.length>0&&<><h4>试跑检查</h4><Items rows={tool.checks}/></>}
      </div>}
      <p>{detail}</p>
      {job.feed&&action!=='approve'&&<p className="live-fine">管家会停止读取，本机 CSV 源文件仍由你保留。</p>}
      {job.workFile&&action!=='approve'&&<p className="live-fine">停止读取「{job.workFile.name}」，工作区原文件保留。</p>}
      {error&&<div role="alert" className="live-error">{error}</div>}
      <div className="actions-row end">
        <button className="btn" onClick={close} disabled={busy}>取消</button>
        <button className={'btn '+(action==='approve'?'primary':'live-danger')} onClick={()=>void submit({id:job.id,rev:job.rev,op:action})} disabled={busy}>{label}</button>
      </div>
    </div>
  </Overlay>
}


type Dialog={kind:'new'}|{kind:'edit';job:LiveJob}|{kind:'review';job:LiveJob;action:Decision}|{kind:'history';job:LiveJob;run:LiveRun}
function FeedCard({job}:{job:LiveJob}){
  const [message,setMessage]=useState('')
  const path='.local/feeds/'+job.id+'.csv'
  const code=useRef<HTMLElement>(null)
  async function copyPath(){
    try{
      await navigator.clipboard.writeText(path)
      setMessage('相对路径已复制')
    }catch{
      if(code.current)window.getSelection()?.selectAllChildren(code.current)
      setMessage('无法自动复制，请手动复制上方路径。')
    }
  }
  return <section className="panel live-feed">
    <h2><FileText size={17} className="live-panel-icon"/>本机数据文件</h2>
    <div className="live-line">
      <span className="live-fine">项目目录下</span>
      <button className="text-button" onClick={()=>void copyPath()}><Copy size={14}/>复制相对路径</button>
    </div>
    <code ref={code}>{path}</code>
    {message&&<span className="live-fine" role="status">{message}</span>}
    <p>{job.status==='revoked'?'已停止读取，你仍保留此文件。':job.status==='paused'?'已暂停读取。恢复跟进后会读取新数据。':job.onFileChange?'保存后会提前复查，连续更新会合并。若未收到文件通知，将在下一周期重读。':'将数据保存到这里。下一次复查时生效，也可点击「立即复查」。'}</p>
    <p className="live-fine">只读 UTF-8 文件，每次最多 30,000 字。撤权或删除职责后停止读取，保留源文件。</p>
  </section>
}
function JobCard({job,busy,run,show,submit,sessionRev,actor}:{submit:Submit;sessionRev:number;actor:Actor;job:LiveJob;busy:boolean;run:(op:Action)=>void;show:(dialog:Dialog)=>void}){
  const latest=job.runs[0]
  const stopped=job.status==='revoked'
  const working=inProgress(job)
  const paused=job.status==='paused'
  return <>
    <section className="panel live-current">
      <div className="live-line">
        <div className="live-with-icon">
          <span className={'tag '+(stopped||paused?'dim':job.status==='failed'?'failed':working?'alert':'')}>
            {working?<LoaderCircle className="spin" size={14}/>:<Clock3 size={14}/>}{statusFor(job)}
          </span>
          {!stopped&&<span className="live-fine">{scheduleLabel(job)}</span>}
        </div>
        <div className="actions-row">
          {!stopped&&<button className={'btn'+(job.bindingLost?' primary':'')} onClick={()=>show({kind:'edit',job})} disabled={busy}><Pencil size={15}/>{job.bindingLost?'重新选择文件':'编辑资料'}</button>}
          {!stopped&&!working&&!paused&&!job.bindingLost&&<button className="btn primary" disabled={busy} onClick={()=>run('run')}><RefreshCw size={15}/>立即复查</button>}
          {!stopped&&!job.bindingLost&&<button className={'btn '+(paused?'primary':'')} onClick={()=>run(paused?'resume':'pause')} disabled={busy}>
            {paused?<Play size={15}/>:<Pause size={15}/>}{paused?'恢复跟进':'暂停'}</button>}
        </div>
      </div>
      <h2>{job.goal}</h2>
      <div className="live-line">
        <span className="live-fine">{job.nextAt&&!working?'下次复查 '+scheduledTime(job):working?'管家正在处理，可以离开页面。':stopped?'已停止调查，仅保留资料和历史。':job.bindingLost?'已暂停。重新确认文件授权后才能恢复跟进。':'恢复后将立即重新调查。'}</span>
        <span className="live-fine">{[job.bid?'投标档案':'',job.workFile?'工作区文件':job.feed?'本机文件':job.notes?'本机资料':'',job.urls.length?job.urls.length+' 个网址':'',job.query?'公开搜索':'',job.research?'自主查证':''].filter(Boolean).join(' · ')}</span>
      </div>
      <RecoveryNotice job={job}/>
      {job.reviewAt&&!stopped&&<p className="live-remind-at"><Clock3 size={15}/>{job.reviewAt===job.reviewedAt?'已到点提醒':'到点提醒'}　<time dateTime={job.reviewAt}>{new Date(job.reviewAt).toLocaleString('zh-CN',{hour12:false})}</time>{paused&&'（暂停中）'}</p>}
    </section>
    {job.error&&<div role="alert" className="live-error"><AlertCircle size={16}/>{job.error}</div>}
    {!paused&&!stopped&&actor!=='guest'&&actor!=='status'&&<AgencyPanel job={job} revision={sessionRev}/>}
    <div className="live-grid">
      <div className="live-stack">
        {latest?<Results key={latest.at} run={latest} job={job} busy={busy} submit={submit}
          ask={job.status==='active'&&!working&&!job.bindingLost?()=>askAboutReport(job,actor,sessionRev):undefined}/>:<section className="panel live-empty" role="status">
          {working?<LoaderCircle size={26} className="spin"/>:<ClipboardList size={26}/>}
          <h2>{working?'等待本轮调查结果':'暂时没有已完成的调查'}</h2>
          <p className="live-fine">{working?'完成后，这里会显示结论、原始依据和执行记录。':job.status==='failed'?'请检查资料和网址，再点击「立即复查」。':paused?job.bindingLost?'请重新选择并授权工作文件。':'可恢复跟进，继续核对资料。':'任务已停止。'}</p>
        </section>}
      </div>
      <aside className="live-stack">
        {job.feed&&<FeedCard job={job}/>}
        {(job.workFile||job.bindingLost)&&<WorkSourceCard job={job}/>}
        {!stopped&&<Notebook job={job} submit={submit} busy={busy} sessionRev={sessionRev} actor={actor}/>}
        <ToolPanel job={job} busy={busy} approve={()=>localSnapshot(job)?run('approve'):show({kind:'review',action:'approve',job})}/>
        {job.runs.length>0&&<section className="panel live-history">
          <div className="live-line"><h2><History size={18} className="live-panel-icon"/>调查历史</h2><span className="live-fine">最近 {job.runs.length} 轮</span></div>
          {job.runs.map((r,i)=><button key={r.at} onClick={()=>show({kind:'history',job,run:r})}>
            <span><small><time dateTime={r.at}>{when(r.at)}</time>{!i?'　最近完成':''}{r.reused?'　已复用':''}</small><span>{r.summary}</span></span>
            <ArrowUpRight size={16}/>
          </button>)}
        </section>}
        <section className="panel live-controls">
          <h2><LockKeyhole size={17} className="live-panel-icon"/>管理职责</h2>
          <p className="live-fine">创建于 {when(job.createdAt)}。{stopped?'删除后资料和历史将一并清除。':'撤权后停止跟进，保留原有记录。'}</p>
          <div className="actions-row">
            {!stopped&&<button className="text-button" disabled={busy} onClick={()=>show({kind:'review',action:'revoke',job})}>撤销授权</button>}
            <button className="text-button live-danger" disabled={busy} onClick={()=>show({kind:'review',action:'delete',job})}><Trash2 size={14}/>删除职责</button>
          </div>
        </section>
      </aside>
    </div>
  </>
}

// Preserve the selected duty on a round-trip to the browser. Keep the id
// in this tab only; never put the underlying materials in navigation state.
let previous:{owner:object;id:string}|undefined
const jobFromLink=()=>new URLSearchParams(location.hash.split('?')[1]).get('job')||''
export function Live({sessionRev,actor}:Props){
  const entry=useOpeningDraft(watchEntry)
  const [draft,setDraft]=useState(()=>entry?.rev===sessionRev&&entry.actor===actor?entry.draft:undefined)
  // An incoming one-hop editor must not replace an unrelated unsent draft.
  const [prior]=useState(()=>!!draft&&!!dutyDraft.read(workspaceOwner()))
  const keepDraft=!!draft&&prior
  const [state,setState]=useState<LiveState>()
  const [requested,setRequested]=useState(jobFromLink)
  const [checked,selectCheck]=useState(checkedFromLink)
  const [selected,select]=useState(()=>requested||(previous?.owner===workspaceOwner()?previous.id:''))
  const setSelected=(id:string)=>{
    select(id);setRequested('');selectCheck('')
    if(location.hash.startsWith('#/live')&&jobFromLink())history.replaceState(history.state,'',id?'#/live?job='+id:'#/live')
  }
  const [busy,setBusy]=useState(false)
  const [problem,setProblem]=useState('')
  const [notice,setNotice]=useState('')
  const [failure,setFailure]=useState('')
  const [dialog,setDialog]=useState<Dialog>()
  // Another paired device may create a job while the first inline editor has
  // unsubmitted data. Keep that editor (and its retry ID) mounted until done.
  const [editingFirst,pinEditor]=useState(false)
  const writer=useRef<AbortController|null>(null)
  const reader=useRef<AbortController|null>(null)
  const lookup=useRef<string|undefined>(undefined)
  const [checking,setChecking]=useState(false)
  const load=useCallback(async()=>{
    if(writer.current||reader.current)return
    const ticket=new AbortController()
    reader.current=ticket
    try{
      const key=lookup.current
      const next=await request(sessionRev,ticket.signal,undefined,key)
      if(ticket.signal.aborted)return
      setState(next);setFailure('')
      if(key&&key===lookup.current){
        lookup.current=undefined;setChecking(false)
        if(next.createdId){
          setSelected(next.createdId);pinEditor(false);setDialog(undefined);setDraft(undefined)
          setProblem('');setNotice('已核实原职责，当前显示它的最新状态。没有重复登记。')
          window.scrollTo(0,0)
        }else setProblem('暂未查到原登记。请在本页核对后原样重试，系统将沿用原操作号。')
      }
    }catch(e){
      if(ticket.signal.aborted)return
      if([401,403,409].includes((e as {code?:number}).code??0)){setState(undefined);setDialog(undefined)}
      setFailure(humanError(e))
    }finally{if(reader.current===ticket)reader.current=null}
  },[sessionRev])
  const jobs=state?.jobs??[]
  const localJobs=jobs.filter(j=>j.status==='active'&&localSnapshot(j))
  useEffect(()=>{
    if(!draft||!state)return
    if(!jobs.length)pinEditor(true)
    else if(!editingFirst)setDialog({kind:'new'})
  },[!!draft,!!state,!!jobs.length,editingFirst])
  const unavailable=!!requested&&!jobs.some(j=>j.id===requested)
  const job=editingFirst||unavailable?undefined:jobs.find(j=>j.id===selected)??jobs[0]
  const processing=jobs.some(inProgress)
  useEffect(()=>{if(!processing&&notice==='职责已登记，准备首次调查。')setNotice('')},[processing,notice])
  const [dismissed,dismiss]=useState<Record<string,string>>({})
  const reminders=jobs.flatMap(j=>{
    const lost=j.status==='paused'&&j.bindingLost
    const a=lost?{at:j.bindingLostAt??j.createdAt,text:'工作文件或授权失效，职责已暂停。请重新选择并确认。'}:j.pendingDue??j.runs[0]?.attention
    const visible=lost||!['paused','revoked'].includes(j.status)&&(j.status!=='failed'||!!j.pendingDue)
    return a&&visible&&a.at!==dismissed[j.id]&&unread({id:j.id,at:a.at})?[{...a,id:j.id,goal:j.goal}]:[]
  })
  const signature=reminders.map(a=>a.id+a.at).join(',')
  useEffect(()=>{badgeChanged()},[signature])
  useEffect(()=>{if(job)previous={owner:workspaceOwner(),id:job.id}},[job?.id])
  useEffect(()=>{
    if(!checked||!requested||job?.id!==requested||dialog||writer.current)return
    const match=job.runs.find(item=>item.at===checked)
    selectCheck('')
    history.replaceState(history.state,'','#/live?job='+encodeURIComponent(requested))
    if(!match||job.status==='paused'||job.status==='revoked'){
      setProblem('这次复查已不在可查看的记录中。下方是职责当前的状态。')
      return
    }
    setDialog({kind:'history',job,run:match})
  },[checked,requested,job,dialog])
  useEffect(()=>{
    const change=()=>{
      if(!location.hash.startsWith('#/live')||writer.current)return
      if(dialog||editingFirst){
        setNotice('已保留未提交的内容，请先完成或取消编辑，再打开另一项职责。')
        return
      }
      const id=jobFromLink()
      setRequested(id);select(id);selectCheck(checkedFromLink());setProblem('');setNotice('')
      void load()
    }
    window.addEventListener('hashchange',change)
    return ()=>window.removeEventListener('hashchange',change)
  },[dialog,editingFirst,load])
  useEffect(()=>{
    void load()
    return ()=>{writer.current?.abort();writer.current=null;reader.current?.abort();reader.current=null}
  },[load])
  useEffect(()=>{
    const poll=()=>{if(!document.hidden)void load()}
    const timer=window.setInterval(poll,processing?1200:8000)
    const reconnect=()=>{if(lookup.current)void load()}
    document.addEventListener('visibilitychange',poll)
    window.addEventListener('online',reconnect)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',poll);window.removeEventListener('online',reconnect)}
  },[load,processing])
  useEffect(()=>{
    if(!notice)return
    const timer=window.setTimeout(()=>setNotice(''),4800)
    return ()=>clearTimeout(timer)
  },[notice])
  function show(next?:Dialog){
    if(!writer.current){setProblem('');setNotice('');setDialog(next)}
    if(next?.kind==='review'&&next.action==='revoke'&&inProgress(next.job))void load()
  }
  const submit:Submit=async cmd=>{
    if(writer.current)return false
    const owner=workspaceOwner()
    // Clear before sending to avoid a duplicate on a lost receipt. A
    // definitive rejection can restore the original text-only draft.
    const previousDraft=cmd.op==='create'&&cmd.input.workFile&&!keepDraft?dutyDraft.read(owner):undefined
    if(cmd.op==='create'&&!keepDraft)dutyDraft.save(owner,undefined)
    const ticket=new AbortController()
    writer.current=ticket
    reader.current?.abort();reader.current=null;setBusy(true);setProblem('');setNotice('')
    try{
      const next=await request(sessionRev,ticket.signal,cmd)
      if(ticket.signal.aborted)return false
      setState(next);setFailure('');setDialog(undefined);setDraft(undefined)
      if(cmd.op==='create'){
        lookup.current=undefined;setChecking(false);pinEditor(false)
        setSelected(next.createdId??next.jobs.find(j=>!jobs.some(old=>old.id===j.id))?.id??'')
      }
      if(cmd.op==='delete')setSelected('')
      if(cmd.op==='create'||cmd.op==='delete'||cmd.op==='update')window.scrollTo(0,0)
      setNotice({policyProof:'已记录本版页面复验结果。',policyReview:'已保留本版条款的人工作业记录。',case:'跟进状态已更新。',remember:'核查口径已更新。',create:next.replayed?'已核实原职责，没有重复登记。':'职责已登记，准备首次调查。',update:'资料已更新。',approve:'工具获准复用，已安排复算。',pause:'跟进已暂停。',resume:'跟进已恢复。',run:'已安排复查。',revoke:'授权已撤销。',delete:'职责及历史已删除。'}[cmd.op])
      return true
    }catch(e){
      if(!ticket.signal.aborted){
        setProblem(humanError(e))
        const code=(e as {code?:number}).code
        if(previousDraft&&(code===409||code===422))dutyDraft.save(owner,previousDraft)
        if(cmd.op==='create'&&cmd.key&&(!code||code>=500||code===408)){
          // Losing a reply isn't permission to submit again. Look up only the
          // signed-in role's existing record. A manual retry keeps its key.
          lookup.current=cmd.key;setChecking(true)
          setProblem('没有收到登记结果，正在核对。请保留本页，恢复连接后将自动查单。')
          writer.current=null
          void load()
        }
        if(code===401||code===403){setState(undefined);setDialog(undefined)}
        if(code===409||code===404){
          if(code===404||cmd.op!=='update'&&cmd.op!=='revoke'&&!(cmd.op==='create'&&cmd.input.workFile))setDialog(undefined)
          writer.current=null
          void load()
        }
      }
      return false
    }finally{
      if(!ticket.signal.aborted){setBusy(false);writer.current=null}
    }
  }
  async function recheckLocal(){
    // Keep the list and revisions from the click. If a job is edited (e.g.
    // to add a web source), the server rejects its old revision. Never retry
    // that job using the new scope or automatically replay earlier requests.
    const owner=workspaceOwner()
    let sent=0
    for(const {id,rev} of localJobs){
      if(workspaceOwner()!==owner||writer.current)return
      if(!await submit({op:'run',id,rev})){
        if(sent&&workspaceOwner()===owner)setNotice('已安排 '+sent+' 项复查，后续操作已停止。')
        return
      }
      sent++
    }
    setNotice('已安排 '+sent+' 项本地资料复查。')
  }
  if(!state)return failure?<div className="panel no-access"><AlertCircle size={24}/><h2>暂时无法读取职责</h2><p>{failure}</p><button className="btn" onClick={()=>void load()}>重试</button></div>:<Loading/>
  const close=()=>{
    if(busy||checking)return
    setDraft(undefined);pinEditor(false);show()
  }
  // Let controlled fields consume the event before pinning. A capture-phase
  // render can restore a checkbox's old value before React reads the change.
  // Remove the handler once pinned so clicking Cancel can release the editor.
  const beginEditing=editingFirst?undefined:()=>pinEditor(true)
  const missingJob=Boolean(dialog&&dialog.kind!=='new'&&!jobs.some(j=>j.id===dialog.job.id))
  const editing=dialog?.kind==='edit'?jobs.find(j=>j.id===dialog.job.id):undefined
  const revoking=dialog?.kind==='review'&&dialog.action==='revoke'?jobs.find(j=>j.id===dialog.job.id):undefined
  return <div className="live-page">
    <div className="page-header">
      <div><div className="live-with-icon"><h1>主动调查</h1><span className="live-fine">{people[actor][0]}</span></div>
        {!job&&!unavailable&&<p className="lv-lead">选好资料和复查时间。保持服务在线，关掉页面也能持续跟进。</p>}</div>
      {job&&<button className="btn primary" onClick={()=>show({kind:'new'})} disabled={busy}><Plus size={16}/>新建职责</button>}
    </div>
    {editingFirst&&jobs.length>0&&<div role="status" className="live-warning">其他设备已登记职责。当前填写的资料仍在此页，完成或取消后可查看已有职责。</div>}
    {failure&&<div role="alert" className="live-warning"><AlertCircle size={16}/><span>{failure} 当前内容可能已过期。</span><button className="text-button" onClick={()=>void load()}>刷新</button></div>}
    {problem&&!dialog&&job&&<div role="alert" className="live-error"><AlertCircle size={16}/>{problem}</div>}
    {notice&&<div className="live-notice" role="status"><Check size={16}/><span>{notice}</span><button className="icon" onClick={()=>setNotice('')} aria-label="关闭提示"><X size={15}/></button></div>}
    {reminders.length>0&&<section className="live-alerts" aria-label="管家提醒">
      {reminders.map(r=><div key={r.id}>
        <button onClick={()=>setSelected(r.id)} title={r.goal}><strong>{when(r.at)}　{r.id===job?.id?'新提醒':r.goal}</strong>{r.id===job?.id&&r.text===job.runs[0]?.summary?<span>本轮有新发现，请查看下方调查和待跟进事项。</span>:<span>{r.text}</span>}</button>
        <button className="text-button" onClick={()=>{acknowledge(r);dismiss(d=>({...d,[r.id]:r.at}))}}>已读</button>
      </div>)}
    </section>}
    {unavailable?<section className="panel no-access">
      <h2>当前岗位找不到这项职责</h2>
      <p>请核对工作区，或从当前可见的职责中重新选择。</p>
      <button type="button" className="btn" onClick={()=>setSelected('')}>返回主动调查</button>
    </section>:!job?<div onChange={beginEditing} onClick={beginEditing}>
      <JobForm key={draft?'incoming':'editor'} sessionRev={sessionRev} standalone draft={draft} keepDraft={keepDraft} submit={submit} busy={busy||checking} cancel={jobs.length||keepDraft?close:undefined} error={problem} clearError={()=>setProblem('')}/>
    </div>:<>
      {jobs.length>1&&<div className="live-picker">
        <label htmlFor="lv-selected">切换职责 · {jobs.length}</label>
        <select id="lv-selected" value={job.id} onChange={e=>{setSelected(e.target.value);setProblem('');setNotice('')}} disabled={busy}>
          {jobs.map(j=><option key={j.id} value={j.id}>{statusFor(j)}　{j.goal}</option>)}
        </select>
        {localJobs.length>1&&<button className="btn" type="button" onClick={()=>void recheckLocal()} disabled={busy||!!failure}
          title="仅复查持续跟进中的已导入资料，跳过文件、联网来源和专项核验。">
          <RefreshCw size={15}/>复查 {localJobs.length} 项本地资料
        </button>}
      </div>}
      <JobCard actor={actor} sessionRev={sessionRev} submit={submit} job={job} key={job.id} busy={busy} run={op=>void submit({id:job.id,rev:job.rev,op})} show={show}/>
    </>}
    {missingJob?<Overlay title="职责已删除" close={close}>当前职责已在其他页面删除。</Overlay>
      :dialog?.kind==='edit'||dialog?.kind==='new'?<Overlay title={dialog.kind==='edit'?'编辑职责与资料':'新建职责'} close={close} wide>
        <JobForm sessionRev={sessionRev} draft={draft} keepDraft={keepDraft} submit={submit} cancel={close} busy={busy||checking} error={problem} clearError={()=>setProblem('')} job={editing}
          conflict={dialog.kind==='edit'&&editing&&!sameSettings(dialog.job,editing)}/>
      </Overlay>:dialog?.kind==='review'?revoking&&!sameSettings(dialog.job,revoking)
        ?<Overlay title="职责已更新" close={close}>请关闭此窗口，核对最新状态后再操作。</Overlay>
        :<Review job={revoking??dialog.job} action={dialog.action} close={close} busy={busy} submit={submit} error={problem}/>
      :dialog?.kind==='history'?<Overlay title="调查记录" sub={when(dialog.run.at)} close={close} wide>
        <div className="live-dialog"><Results job={dialog.job} run={dialog.run} past/></div>
      </Overlay>:null}
  </div>
}
