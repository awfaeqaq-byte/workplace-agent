import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowRight,Building2,Check,Copy,KeyRound,Laptop,LogOut,MonitorSmartphone,ShieldCheck,UserPlus,Users,X} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import {teamRoles,type TeamAction,type TeamIdentity,type TeamResult,type TeamRole,type TeamView} from '../shared/team.ts'
import './live.css'
import './team.css'

type Props={actor:Actor;sessionRev:number;team?:TeamIdentity|null}
type Submit=(cmd:TeamAction)=>Promise<TeamResult|undefined>
const when=(s:string)=>new Date(s).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const role=(a:Actor)=>people[a][1]
async function request<T>(sessionRev:number,signal:AbortSignal,cmd?:TeamAction):Promise<T>{
  const res=await fetch('/v1/team',{method:cmd?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(sessionRev),...(cmd?{'content-type':'application/json'}:{})},
    body:cmd&&JSON.stringify(cmd),signal:AbortSignal.any([signal,AbortSignal.timeout(12_000)])})
  const result=await res.json()
  if(!res.ok)throw Object.assign(new Error(result.message||'登录状态已变化，请重新核对。'),{status:res.status})
  return result
}

function Enter({expired,busy,submit}:{expired:boolean;busy:boolean;submit:Submit}){
  const [mode,setMode]=useState(expired?'join':'create')
  const [label,setLabel]=useState(''),[name,setName]=useState(''),[actor,setActor]=useState<TeamRole>('boss')
  const [code,setCode]=useState('')
  const local=location.protocol==='http:'
  const create=mode==='create'
  return <section className="tm-enter">
    <div className="panel tm-signin">
      <h2><Building2 size={20}/>{create?'新建独立工作区':'登录一台设备'}</h2>
      <p className="live-fine">{create?'你将成为管理员。演示记录留在原处，新空间从空白开始。':'输入由管理员或当前在线设备签发的凭证。岗位由签发人指定。'}</p>
      {!expired&&<div className="tm-modes">
        <button aria-pressed={create} onClick={()=>{setCode('');setMode('create')}}>新建工作区</button>
        <button aria-pressed={!create} onClick={()=>setMode('join')}>使用凭证加入</button>
      </div>}
      {create?<><label>工作区名称<input maxLength={40} autoComplete="off" value={name} onChange={e=>setName(e.target.value)} placeholder="团队或企业名称"/></label>
        <label>我的固定岗位<select aria-label="我的固定岗位" value={actor} onChange={e=>setActor(e.target.value as TeamRole)}>{teamRoles.map(a=><option key={a} value={a}>{role(a)}</option>)}</select></label></>:
        <label>邀请码、配对码或管理员恢复码<input type="password" autoComplete="off" maxLength={60} value={code} onChange={e=>setCode(e.target.value)} placeholder="请粘贴完整凭证"/></label>}
      <label>本设备名称<input autoComplete="off" maxLength={40} value={label} onChange={e=>setLabel(e.target.value)} placeholder="例如 办公室电脑"/></label>
      {!create&&/^NR-/i.test(code.trim())&&<p className="live-warning">恢复登录会使所有旧管理设备退出，并消耗此恢复码。请在进入后重新生成。</p>}
      <button className="btn primary" disabled={busy||!label.trim()||!(create?name:code).trim()} onClick={async()=>{
        if(create)await submit({op:'create',name:name.trim(),label:label.trim(),actor})
        else await submit({op:'join',code:code.trim(),label:label.trim()})
      }}>{create?'创建并进入':'验证并加入'}<ArrowRight size={15}/></button>
      {expired&&local&&<button className="text-button" disabled={busy} onClick={()=>void submit({op:'clear'})}>清除失效登录并返回本机演示</button>}
    </div>
    <aside className="tm-guide">
      <span><Users size={23}/></span>
      <h2>各自的岗位，共用一个工作区</h2>
      <p>每个岗位对应一位成员。不同岗位分别保存自己的记忆、职责和调查资料，协作时由本人选择分享内容。</p>
      <h3>另一位同事</h3>
      <p>由管理员为尚未绑定的岗位签发邀请码。在另一个浏览器或独立浏览器配置中输入，10 分钟内仅可用一次。</p>
      <h3>自己的另一台设备</h3>
      <p>已登录的成员可为自己生成配对码。同一岗位的设备共享全部岗位数据，请勿把配对码给同事。</p>
      <div className="live-fine">{local?'当前是本机访问。跨设备接入需要同一服务的可信 HTTPS 入口。':'仅在你信任的企业服务上输入凭证。'}</div>
    </aside>
  </section>
}

function Secret({result,hide}:{result:TeamResult;hide:()=>void}){
  const [copied,setCopied]=useState(false),[error,setError]=useState(false)
  const {grant,code}=result
  if(!code)return null
  async function copy(){
    try{
      await navigator.clipboard.writeText(code!)
      setCopied(true);setError(false)
    }catch{setError(true)}
  }
  return <section className="panel tm-secret">
    <div className="live-line"><h2><KeyRound size={18}/>{grant?(grant.kind==='pair'?'本岗位配对码':role(grant.actor)+'邀请码'):'管理员离线恢复码'}</h2>
      <button className="icon" aria-label="隐藏凭证" onClick={hide}><X size={16}/></button></div>
    <p>{grant?'仅展示一次，'+when(grant.expiresAt)+' 失效。'+(grant.kind==='pair'?'只在你自己的设备使用。':'请通过可信渠道单独交给指定成员。'):'仅展示一次。离线妥善保管，持有人可重新登录管理员岗位。再次生成会使旧码失效。'}</p>
    <div className="tm-code"><output aria-label="一次性凭证">{code}</output><button className="btn" onClick={copy}>{copied?<Check size={14}/>:<Copy size={14}/>}{copied?'已复制':'复制'}</button></div>
    {error&&<p>浏览器未允许复制，请手动选取凭证。</p>}
  </section>
}

function Members({actor,team,data,busy,submit}:{actor:Actor;team:TeamIdentity;data:TeamView;busy:boolean;submit:Submit}){
  const options=teamRoles.filter(a=>!data.devices.some(d=>d.actor===a))
  const [target,setTarget]=useState<TeamRole>(),[checked,verify]=useState(false)
  const [confirm,ask]=useState('')
  const current=target&&options.includes(target)?target:options[0]
  const returning=data.retired.includes(current)
  const last=team.owner&&data.devices.filter(d=>d.actor===actor).length===1
  async function perform(cmd:TeamAction){
    if(await submit(cmd)){ask('');verify(false)}
  }
  return <div className="tm-columns">
    <section className="live-stack">
      <div className="panel">
        <div className="live-line"><h2><MonitorSmartphone size={19}/>{team.owner?'团队设备':'我的设备'} · {data.devices.length}</h2>
          <span className="tag">{team.secure?'HTTPS 登录':'本机登录'}</span></div>
        <p className="live-fine tm-gap">设备登录有效期 30 天。撤销会同时停用该设备尚未使用的短期凭证。</p>
        {team.owner&&data.tenant&&<details className="tm-id">
          <summary>企业连接所需的团队编号</summary>
          <code>{data.tenant}</code>
          <p className="live-fine">由服务管理员填入模型、工具或办理服务配置的 tenant 字段。编号不具备登录或授权能力。</p>
        </details>}
        {data.devices.map(d=><article className="tm-device" key={d.id}>
          <Laptop size={20}/>
          <div><strong>{d.name}</strong> <small>{role(d.actor)}</small>
            <small>登录 {when(d.createdAt)} · 到期 {when(d.expiresAt)}</small><small>编号 {d.id.slice(0,8)}</small></div>
          {team.device===d.id?<span className="tag dim">当前设备</span>:<button className="btn" disabled={busy} onClick={()=>ask(d.id)}>撤销设备</button>}
          {confirm===d.id&&<div className="tm-confirm"><p>立即撤销「{d.name}」的登录？岗位资料仍保留。</p>
            <button className="btn live-danger" disabled={busy} onClick={()=>void perform({op:'revoke',id:d.id})}>确认撤销</button>
            <button className="btn ghost" disabled={busy} onClick={()=>ask('')}>取消</button></div>}
        </article>)}
      </div>
      {data.invites.length>0&&<div className="panel"><h2><KeyRound size={18}/>尚未使用的凭证</h2>
        {data.invites.map(i=><div className="tm-pending live-line" key={i.id}><div>{role(i.actor)} · {i.kind==='pair'?'设备配对':'新成员邀请'}<small>{when(i.expiresAt)} 到期</small></div>
          <button className="btn" disabled={busy} onClick={()=>void perform({op:'cancel',id:i.id})}>取消凭证</button></div>)}
      </div>}
    </section>
    <aside className="live-stack">
      {team.owner&&<div className="panel tm-action">
        <h2><UserPlus size={18}/>邀请成员</h2>
        <p className="live-fine">每个岗位只对应一位成员。已有设备的岗位需本人配对。重新签发会替换该岗位的旧邀请码。</p>
        {options.length?<><label>分配岗位<select aria-label="分配岗位" value={current} onChange={e=>{verify(false);setTarget(e.target.value as TeamRole)}}>
          {options.map(a=><option key={a} value={a}>{role(a)}{data.retired.includes(a)?' · 原成员':''}</option>)}
        </select></label>
        {returning&&<label className="tm-check"><input type="checkbox" checked={checked} onChange={e=>verify(e.target.checked)}/>已核实为原成员，允许重新访问该岗位历史资料。</label>}
        <button className="btn primary" disabled={busy||returning&&!checked} onClick={()=>void perform({op:'invite',actor:current,restore:returning&&checked})}>生成邀请码</button></>:<small>所有可用岗位已绑定。</small>}
      </div>}
      <div className="panel tm-action"><h2><MonitorSmartphone size={18}/>添加我的设备</h2>
        <p className="live-fine">仅用于本人的其他浏览器。新设备将获得{role(actor)}的全部资料{team.owner?'及管理员权限':''}。每次生成都会替换旧配对码。</p>
        <button className="btn" disabled={busy} onClick={()=>void perform({op:'pair'})}>生成配对码</button>
      </div>
      <div className="panel tm-action">
        <h2><ShieldCheck size={18}/>登录与恢复</h2>
        {team.owner&&<><p className="live-fine">{data.hasRecovery?'已设置离线恢复码。新码会立即停用旧码。':'建议在退出最后一台管理设备前，生成并离线保存一次性恢复码。'}</p>
          <button className="btn" disabled={busy} onClick={()=>data.hasRecovery?ask('rotate'):void perform({op:'recovery'})}>{data.hasRecovery?'更换恢复码':'生成离线恢复码'}</button>
          {confirm==='rotate'&&<div className="tm-confirm"><p>确认废止原恢复码并重新签发？</p><button className="btn" disabled={busy} onClick={()=>void perform({op:'recovery'})}>确认更换</button>
            <button className="btn ghost" onClick={()=>ask('')}>取消</button></div>}</>}
        <button className="text-button live-danger" disabled={busy} onClick={()=>ask('leave')}><LogOut size={15}/>退出本设备</button>
        {confirm==='leave'&&<div className="tm-confirm"><p>{last&&!data.hasRecovery?'没有其他管理设备或恢复码。退出后将无法管理工作区。':last?'这是最后一台管理设备，请先确认已保存恢复码。':'这台设备将需要新的凭证才能回来。'}</p>
          <button className="btn live-danger" disabled={busy} onClick={()=>void perform({op:'logout',allowLoss:last&&!data.hasRecovery})}>{last&&!data.hasRecovery?'仍要退出并失去管理权':'确认退出'}</button>
          <button className="btn ghost" disabled={busy} onClick={()=>ask('')}>取消</button></div>}
      </div>
    </aside>
  </div>
}

export function Team({actor,sessionRev,team}:Props){
  const [data,setData]=useState<TeamView>(),[error,fail]=useState(''),[busy,setBusy]=useState(false)
  const [secret,show]=useState<TeamResult>()
  const ctrl=useRef<AbortController|null>(null),seq=useRef(0),flight=useRef(false)
  const top=useRef<HTMLDivElement>(null)
  const refresh=useCallback(async()=>{
    const signal=ctrl.current?.signal
    if(!team||!signal||signal.aborted||flight.current||document.hidden)return
    const n=++seq.current
    try{
      const state=await request<TeamView>(sessionRev,signal)
      if(signal.aborted||n!==seq.current)return
      setData(state)
      show(prev=>prev?.grant&&!state.invites.some(i=>i.id===prev.grant!.id)?undefined:prev)
    }catch(e){
      if(!signal.aborted&&n===seq.current){
        setData(undefined);show(undefined);fail((e as Error).message)
        if((e as {status?:number}).status===401)location.reload()
      }
    }
  },[sessionRev,team])
  useEffect(()=>{
    ctrl.current=new AbortController()
    void refresh()
    const timer=setInterval(refresh,10_000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh);ctrl.current?.abort()}
  },[refresh])
  useEffect(()=>{
    if(!secret&&!error)return
    top.current?.scrollIntoView({block:'start'})
    if(secret){
      const id=setTimeout(()=>show(undefined),secret.grant?Math.max(0,+new Date(secret.grant.expiresAt)-Date.now()):180_000)
      return ()=>clearTimeout(id)
    }
  },[secret,error])
  const submit:Submit=async cmd=>{
    const signal=ctrl.current?.signal
    if(flight.current||!signal||signal.aborted)return
    flight.current=true;setBusy(true);fail('');show(undefined)
    ++seq.current
    try{
      const result=await request<TeamResult>(sessionRev,signal,cmd)
      if(signal.aborted)return
      if(result.reload){location.hash='/team';location.reload();return}
      if(result.code)show(result)
      return result
    }catch(e){if(!signal.aborted)fail((e as Error).message)}
    finally{
      flight.current=false
      if(!signal.aborted){setBusy(false);void refresh()}
    }
  }
  return <div className="live-page tm-page" ref={top}>
    <div className="page-header"><h1>{team?team.name:'成员与设备'}</h1>
      {team&&<span className="tag">{role(actor)} · {team.owner?'管理员':'成员'}</span>}</div>
    {error&&<div className="live-error" role="alert">{error}</div>}
    {secret&&<Secret key={secret.grant?.id||'recovery'} result={secret} hide={()=>show(undefined)}/>}
    {team?data?<Members team={team} actor={actor} data={data} busy={busy} submit={submit}/>:
      <div className="panel no-access">{error?<button className="btn" onClick={refresh}>重试</button>:'正在核实设备…'}</div>:
      <Enter expired={team===null} busy={busy} submit={submit}/>}
  </div>
}
