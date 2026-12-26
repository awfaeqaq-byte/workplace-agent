import {workspaceFetch} from './workspace-intent.ts'
import {useEffect,useRef,useState} from 'react'
import {ArrowUpRight,CheckCircle2,Inbox,PlugZap,RefreshCw,ShieldCheck} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import {actionLabels,eventLabels,objectName,redact,statusLabels,type ActionView,type BridgeState,type Kind} from '../shared/bridge.ts'
import {Confirm} from './ui.tsx'
import type {ReportRef} from '../shared/computer.ts'
import {ComputerReport,reportLabel} from './ComputerReport.tsx'
import './live.css'
import './bridge.css'

type Props={actor:Actor;sessionRev:number}
const query=()=>new URLSearchParams(location.hash.split('?')[1])
const time=(at:string)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const pages={send:'业务办理',events:'接收回调',audit:'审计记录'}
const action=(a:ActionView)=>({id:a.id,rev:a.rev})

export function Bridge(props:Props){
  if(props.actor==='guest'||props.actor==='status')return <div className="panel br-empty">当前身份无企业连接权限。</div>
  return <Session key={props.actor+'-'+props.sessionRev} {...props}/>
}

function Session({actor,sessionRev}:Props){
  const [state,setState]=useState<BridgeState>()
  const [job,setJob]=useState(query().get('job')||'')
  const [targetAction,selectAction]=useState(()=>query().get('action')||'')
  const marked=useRef<HTMLElement>(null)
  const [caseId,setCase]=useState(query().get('case')||'')
  const [target,setTarget]=useState('')
  const [source,setSource]=useState('')
  const [kind,setKind]=useState<Kind>()
  const [text,setText]=useState('')
  const [report,setReport]=useState<ReportRef>()
  const [secret,setSecret]=useState<BridgeState['issued']>()
  const [page,setPage]=useState<keyof typeof pages>('send')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [confirm,setConfirm]=useState<{title:string;copy:string;ok:string;command:object}>()
  const serial=useRef(0)
  const locked=useRef(false)
  async function load(command?:object){
    if(locked.current)return
    const token=++serial.current
    if(command){locked.current=true;setBusy(true);setError('');setConfirm(undefined)}
    try{
      const res=await workspaceFetch('/v1/bridge',{method:command?'POST':'GET',cache:'no-store',body:command?JSON.stringify(command):undefined,
        headers:{'x-session-revision':String(sessionRev),...(command?{'Content-Type':'application/json'}:{})},
        signal:AbortSignal.timeout(22000)})
      const data=await res.json()
      if(token!==serial.current)return
      if(!res.ok){
        if(!command||[401,403,404,409].includes(res.status)){setState(undefined);setSecret(undefined);setConfirm(undefined)}
        setError(data.message||'操作已失效，请刷新。')
        return
      }
      const {issued,...view}=data as BridgeState
      setState(view)
      setSecret(prev=>issued||view.keys.some(k=>k.id===prev?.id)?issued||prev:undefined)
      if(command&&'op' in command&&command.op==='preview'){setText('');setReport(undefined)}
      if(!command)setError(e=>e.startsWith('连接暂时')?'':e)
    }catch{
      if(token===serial.current){
        setState(undefined);setSecret(undefined);setConfirm(undefined)
        setError('连接暂时中断。请先查看发件箱核对原动作号，不要重新提交。')
      }
    }finally{if(command){locked.current=false;setBusy(false)}}
  }
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden)void load()}
    const change=()=>{
      const params=query()
      const actionId=params.get('action')||''
      selectAction(actionId)
      setPage('send');setSecret(undefined);setConfirm(undefined)
      // Opening a receipt only changes the highlighted outbox entry. It must
      // not reinterpret an unsent message as belonging to a different job.
      if(actionId)return
      setJob(params.get('job')||'');setCase(params.get('case')||'')
      setText('');setTarget('');setReport(undefined)
    }
    void load()
    const interval=setInterval(refresh,5000)
    window.addEventListener('hashchange',change)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{serial.current++;clearInterval(interval);window.removeEventListener('hashchange',change);document.removeEventListener('visibilitychange',refresh)}
  },[])
  const available=!!targetAction&&!!state?.outbox.some(a=>a.id===targetAction)
  useEffect(()=>{
    if(page!=='send'||!available||!marked.current)return
    marked.current.focus({preventScroll:true})
    marked.current.scrollIntoView({block:'center'})
  },[page,targetAction,available])
  const selected=state?.jobs.find(j=>j.id===job)
  const access=state?.keys.find(k=>k.job===job)
  const service=state?.service
  const type=kind&&service?.kinds.includes(kind)?kind:service?.kinds[0]
  const redacted=redact(text)
  const approve=(a:ActionView)=>setConfirm({title:'批准并提交这一次办理？',
    copy:service?.name+' · '+actionLabels[a.kind]+' · '+a.target+'\n'+a.message+'\n动作号 '+a.id,
    ok:'确认提交一次',command:{op:'approve',...action(a),confirmed:true}})
  return <div className="live-page br-page">
    <div className="page-header">
      <h1 className="live-with-icon"><PlugZap size={22}/>企业连接</h1>
      <div className="br-line"><small>{people[actor][0]}</small>
        <button className="btn" disabled={busy} onClick={()=>{setError('');void load()}}><RefreshCw size={14}/>刷新</button>
      </div>
    </div>
    <nav className="br-tabs" aria-label="连接与对账">{(Object.keys(pages) as (keyof typeof pages)[]).map(k=>
      <button key={k} aria-pressed={page===k} onClick={()=>{setPage(k);setError('');setSecret(undefined)}}>{pages[k]}</button>)}</nav>
    {error&&<p className="br-alert" role="alert">{error}</p>}
    {!state?!error&&<div className="panel br-empty">正在核实当前岗位权限…</div>:page==='audit'?
      <section className="panel br-panel"><h2>最近 60 条操作</h2>
        {state.audit.length?state.audit.map((a,i)=><div className="br-audit" key={a.at+i}>
          <time>{time(a.at)}</time><span>{a.detail}</span><code>{a.ref}</code></div>):<p>还没有企业操作。</p>}
      </section>:
      <div className="br-layout">
        <section className="panel br-panel">
          <h2>{page==='send'?'选择办理依据':'授权单个业务对象'}</h2>
          <fieldset disabled={busy}>
            <label>关联职责<select value={selected?.id||''} onChange={e=>{setJob(e.target.value);setCase('');setSecret(undefined);setSource('');setTarget('');setText('');setReport(undefined)}}>
              <option value="">{page==='send'?'选择本人职责，或仅用下方报告':'选择本人职责'}</option>
              {state.jobs.map(j=><option value={j.id} key={j.id}>{j.goal}</option>)}
            </select></label>
            <a className="text-button" href={selected?'#/live?job='+job:'#/live'}>{selected?'查看本轮调查依据':'前往主动调查'} <ArrowUpRight size={14}/></a>
            {page==='send'?<>
              {selected&&selected.cases.length>0&&<label>办理来源<select value={caseId} onChange={e=>setCase(e.target.value)}>
                <option value="">最新调查</option>{selected.cases.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
              </select></label>}
              {!service?<div className="br-tip"><strong>当前岗位未配置办理服务</strong><p>可在「接收回调」授权收件。请管理员在服务端配置目标服务和获准岗位后再提交。</p></div>:<>
                <div className="br-tip"><ShieldCheck size={16}/><b>{service.name}</b></div>
                <label>办理动作<select value={type} onChange={e=>setKind(e.target.value as Kind)}>
                  {service.kinds.map(k=><option key={k} value={k}>{actionLabels[k]}</option>)}</select></label>
                <label>{type==='ticket_note'?'工单编号':'客户编号'}<input value={target} maxLength={64} placeholder="仅字母、数字、连字符和下划线"
                  onChange={e=>setTarget(e.target.value.trim())}/></label>
                <ComputerReport key={job} sessionRev={sessionRev} limit={300} selected={report} current={text}
                  use={(value,ref)=>{setReport(ref);setText(value)}}/>
                <label>允许披露的内容<textarea aria-label="允许披露的内容" rows={4} maxLength={300} value={text} placeholder="手写必要信息。职责、原文、附件和历史不会自动带出。"
                  onChange={e=>setText(e.target.value)}/></label>
                <small>仅辅助遮盖常见手机号、长号码、邮箱和网址。姓名与内部标识仍需本人检查。</small>
                {redacted!==text.trim()&&<div className="br-tip">脱敏后将预览<p>{redacted}</p></div>}
                {selected&&!selected.active&&<small>需等调查完成且职责处于跟进状态，才能发起。</small>}
                {caseId&&!selected?.cases.some(c=>c.id===caseId)&&<button className="text-button" onClick={()=>setCase('')}>原待办已变化，改用最新调查</button>}
                {job&&!selected&&<small>原职责不可用。请重新选择有效的办理依据。</small>}
                <button className="btn primary" disabled={(job?!selected?.active:!report)||!objectName.test(target)||redacted.length<4||redacted.length>300||
                  !!caseId&&!selected?.cases.some(c=>c.id===caseId)}
                  onClick={()=>void load({op:'preview',job:job||undefined,rev:selected?.rev,caseId:caseId||undefined,kind:type,target,message:redacted,report})}>生成预览，不发送</button>
              </>}
            </>:<>
              <small>只接收绑定编号的状态、事件号和版本。新版本会提前复查，不代表事项已办结。</small>
              {access&&<div className="br-tip"><b>{access.target}</b> · {time(access.expires)} 到期
                <button className="text-button" onClick={()=>setConfirm({title:'撤销此令牌？',copy:'撤销后不能再接收该令牌提交的新事件。',ok:'确认撤销',command:{op:'revoke',id:access.id}})}>撤销令牌</button>
              </div>}
              {secret&&secret.id===access?.id&&<div className="br-tip"><b>仅本次显示，交给获准的本机接收程序</b>
                <input readOnly aria-label="本机回调令牌" value={secret.secret} onFocus={e=>e.target.select()}/>
                <button className="text-button" onClick={()=>setSecret(undefined)}>我已保存，隐藏</button>
              </div>}
              <label>允许接收的业务编号<input maxLength={64} placeholder="例如 T-138" value={source} onChange={e=>setSource(e.target.value.trim())}/></label>
              <button className="btn primary" disabled={!selected||!objectName.test(source)} onClick={()=>setConfirm({title:'签发七天回调令牌？',
                copy:'仅允许 '+source+' 触发所选职责复查。该职责之前的令牌将立即失效。',ok:'确认签发',
                command:{op:'issue',job,rev:selected?.rev,target:source,confirmed:true}})}>{access?'更换令牌':'生成接收令牌'}</button>
              <small>本机接口 <code>POST /v1/bridge/events</code>。回调令牌只用于接收，不能获取职责或批准办理。</small>
            </>}
          </fieldset>
        </section>
        <section className="panel br-panel">
          <h2 className="br-line"><Inbox size={17}/>{page==='send'?'发件箱与回执':'收到的企业事件'}</h2>
          {page==='send'?<>
            <small>预览保留十分钟。提交超时后只按原动作号查询，不重复发起写请求。</small>
            {!state.outbox.length&&<p className="br-empty">还没有办理记录。预览会列出发给企业服务的内容。</p>}
            {targetAction&&!available&&<p role="status" className="br-empty">当前岗位无法显示这条记录，请核对发件箱。</p>}
            {state.outbox.map(a=><article className="br-entry" key={a.id}
              ref={a.id===targetAction?marked:undefined} tabIndex={a.id===targetAction?-1:undefined}
              aria-current={a.id===targetAction?'true':undefined}>
              <div className="br-line"><strong>{actionLabels[a.kind]} · {a.target}</strong><span className={'br-badge '+a.status}>{statusLabels[a.status]}</span></div>
              <p>{a.message||'原职责已撤销或移除，正文已清除。'}</p>
              {a.report&&<small>本地依据 {reportLabel(a.report)} · 文件名和版本不会提交</small>}
              <small>动作号 <code>{a.id}</code></small>
              {a.status==='preview'&&<small>提交时附动作号、动作类型、业务编号和内容摘要值。预览于 {time(a.expires)} 失效。</small>}
              {a.receipt&&<strong className="br-line"><CheckCircle2 size={14}/>凭证 {a.receipt}</strong>}
              {a.note&&<small>{a.note}</small>}
              <div className="br-line">
                {a.status==='preview'&&<>
                  <button className="btn primary" disabled={busy||!service||Date.parse(a.expires)<=Date.now()} onClick={()=>approve(a)}>核对并批准</button>
                  <button className="btn" disabled={busy} onClick={()=>void load({op:'cancel',...action(a)})}>作废</button>
                </>}
                {['unknown','pending'].includes(a.status)&&a.message&&<button className="btn" disabled={busy||!service} onClick={()=>void load({op:'check',...action(a)})}>按原号核对</button>}
                {a.job&&a.message&&<a className="text-button" href={'#/live?job='+a.job}>原职责 <ArrowUpRight size={14}/></a>}
              </div>
            </article>)}
          </>:<>
            {!state.inbox.length&&<p className="br-empty">尚未收到事件。重复事件与旧版本的处理情况可在审计记录中查看。</p>}
            {state.inbox.map(e=><article className="br-entry" key={e.job+e.target+e.event}>
              <div className="br-line"><strong>{e.target} · {eventLabels[e.state]}</strong><span className="br-badge">{e.processed?'已复查':'待复查'}</span></div>
              <small>{time(e.at)} · 事件 {e.event} · 版本 {e.version}</small>
              <a className="text-button" href={'#/live?job='+e.job}>查看对应职责 <ArrowUpRight size={14}/></a>
            </article>)}
          </>}
        </section>
      </div>}
    {confirm&&<Confirm {...confirm} close={()=>setConfirm(undefined)} onConfirm={()=>void load(confirm.command)}/>}
  </div>
}
