import {useEffect,useRef,useState} from 'react'
import {Check,ChevronDown,Copy,KeyRound,Laptop,LogOut,MonitorSmartphone,RefreshCw,Search,ShieldCheck,UserPlus,X} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import {teamRoles,type TeamAction,type TeamDevice,type TeamIdentity,type TeamResult,type TeamRole,type TeamView} from '../shared/team.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Props={
  team:TeamIdentity
  data:TeamView
  actor:Actor
  busy:boolean
  reading:boolean
  refresh:()=>void
  submit:(cmd:TeamAction)=>Promise<TeamResult|undefined>
}
const when=(s:string)=>new Date(s).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const role=(a:Actor)=>people[a][1]

export function Secret({result,hide}:{result:TeamResult;hide:()=>void}){
  const [copied,setCopied]=useState(false),[error,setError]=useState(false)
  const {grant,code}=result
  const dismiss=useRef<HTMLButtonElement>(null)
  useEffect(()=>{dismiss.current?.focus({preventScroll:true})},[])
  if(!code)return null
  async function copy(){
    try{
      await navigator.clipboard.writeText(code!)
      setCopied(true);setError(false)
    }catch{setCopied(false);setError(true)}
  }
  return <section className="panel tm-secret" aria-labelledby="tm-secret-title" onKeyDown={e=>{
    if(e.key==='Escape'){e.preventDefault();hide()}
  }}>
    <div className="live-line"><h2 id="tm-secret-title"><KeyRound size={18}/>{grant?(grant.kind==='pair'?'本岗位配对码':role(grant.actor)+'邀请码'):'管理员离线恢复码'}</h2>
      <button ref={dismiss} className="icon" aria-label="隐藏凭证" title="隐藏凭证" onClick={hide}><X size={18}/></button></div>
    <p>{grant?'仅展示一次，'+when(grant.expiresAt)+' 失效。'+(grant.kind==='pair'?'只在你自己的设备使用。':'通过可信渠道单独交给指定成员。'):
      '仅展示一次，3 分钟后隐藏。持有人可恢复管理权，请离线保管。重新生成会废止旧码。'}</p>
    <div className="tm-code"><output aria-label="一次性凭证" aria-live="off">{code}</output>
      <button className="btn" onClick={copy}>{copied?<Check size={15}/>:<Copy size={15}/>}{copied?'已复制':'复制'}</button>
    </div>
    {grant&&<p className="tm-hint">在另一台设备选择「使用凭证加入」。隐藏后如需作废，请点「取消凭证」。</p>}
    {error&&<p role="alert">浏览器未允许复制，请手动选取凭证。</p>}
  </section>
}

function Invite({data,submit,busy}:Pick<Props,'data'|'submit'|'busy'>){
  const options=teamRoles.filter(a=>!data.devices.some(d=>d.actor===a))
  const [target,setTarget]=useState<TeamRole>()
  const [verified,verify]=useState<TeamRole>()
  // An invitation must remain tied to the role the operator actually chose.
  // A refresh may remove it when a colleague redeems a code on another device.
  const current=options.find(a=>a===target)
  const returning=!!current&&data.retired.includes(current)
  const replacement=!!current&&data.invites.some(i=>i.actor===current&&i.kind==='invite')
  const [changed,notify]=useState(false)
  useEffect(()=>{
    if(target&&!current){
      setTarget(undefined)
      verify(undefined)
      notify(true)
    }
  },[target,current])
  return <section className="tm-action">
    <h2><UserPlus size={19}/>邀请成员</h2>
    <p>每个岗位绑定一位成员。邀请码仅可使用一次，10 分钟内有效。</p>
    {options.length?<><label>分配岗位<NexusSelect aria-label="分配岗位" disabled={busy} value={current??''} onChange={e=>{
      verify(undefined);notify(false);setTarget(options.find(a=>a===e.target.value))
    }}>
      <NexusOption value="">选择同事的岗位</NexusOption>
      {options.map(a=><NexusOption key={a} value={a}>{role(a)}{data.retired.includes(a)?' · 原成员':''}</NexusOption>)}
    </NexusSelect></label>
    {changed&&<p role="status" className="tm-hint">所选岗位已绑定设备。邀请其他同事时，请重新选择岗位。</p>}
    {current&&replacement&&<p className="tm-caution">此岗位已有待领取的邀请码，重新生成会使原码失效。</p>}
    {returning&&<label className="tm-check"><input type="checkbox" disabled={busy} checked={verified===current}
      onChange={e=>verify(e.target.checked?current:undefined)}/>已核实为原成员，允许重新访问该岗位历史资料。</label>}
    <button className="btn primary" disabled={busy||!current||returning&&verified!==current} onClick={async()=>{
      if(!current||returning&&verified!==current)return
      if(await submit({op:'invite',actor:current,restore:returning&&verified===current})){
        verify(undefined)
        setTarget(undefined)
      }
    }}>生成邀请码</button></>:<small>所有岗位都已绑定设备。已加入的同事可以自行配对。</small>}
  </section>
}

function Filter({query,setQuery}:{query:string;setQuery:(s:string)=>void}){
  const input=useRef<HTMLInputElement>(null)
  return <div className="tm-filter">
    <Search size={16}/>
    <input ref={input} type="text" maxLength={80} autoComplete="off" placeholder="搜设备名称、岗位或编号" aria-label="查找设备"
      value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{
        if(e.key==='Escape'&&!e.nativeEvent.isComposing)setQuery('')
      }}/>
    {query&&<button className="icon" aria-label="清空设备搜索" onClick={()=>{setQuery('');input.current?.focus()}}><X size={16}/></button>}
  </div>
}
const normalize=(s:string)=>s.normalize('NFKC').trim().toLowerCase()
const matches=(device:TeamDevice,q:string)=>q.split(/\s+/).every(word=>
  normalize([device.name,role(device.actor),device.id.slice(0,8)].join(' ')).includes(word))

export function TeamMembers({actor,team,data,busy,submit,reading,refresh}:Props){
  const [confirm,ask]=useState('')
  const [query,setQuery]=useState('')
  const own=data.devices.filter(d=>d.actor===actor).length
  const last=team.owner&&own===1
  const atLimit=own>=8
  const oldPair=data.invites.find(i=>i.kind==='pair'&&i.actor===actor)
  const devices=data.devices.filter(d=>matches(d,normalize(query)))
    .sort((a,b)=>Number(b.id===team.device)-Number(a.id===team.device))
  const count=new Set(data.devices.map(d=>d.actor)).size
  async function perform(cmd:TeamAction){
    if(await submit(cmd))ask('')
  }
  return <div className="tm-columns">
    <div className="tm-roster">
      <section className="panel tm-devices">
        <div className="live-line">
          <h2><MonitorSmartphone size={19}/>{team.owner?'团队设备':'我的设备'}</h2>
          <button className="icon" title="刷新设备" aria-label="刷新设备" disabled={busy||reading} onClick={refresh}>
            <RefreshCw className={reading?'spin':''} size={16}/>
          </button>
        </div>
        <p>{team.owner?count+' 个在用岗位 · '+data.devices.length+' 台已登录设备':role(actor)+' · '+own+' / 8 台设备'} · 登录有效期 30 天</p>
        {(data.devices.length>1||query)&&<Filter query={query} setQuery={value=>{ask('');setQuery(value)}}/>}
        {normalize(query)&&<div className="tm-result" role="status">
          {devices.length?'匹配 '+devices.length+' 台设备':'没找到匹配的设备，请更换关键词或清空搜索。'}
        </div>}
        {devices.map(d=>{
          const here=team.device===d.id
          return <article className={'tm-device'+(here?' tm-current':'')} key={d.id}>
            <Laptop size={19}/>
            <div className="tm-description">
              <div className="tm-name"><strong>{d.name}</strong>{here&&<span>当前设备</span>}</div>
              <small>{role(d.actor)} · 编号 <bdi>{d.id.slice(0,8)}</bdi></small>
              <small>登录 <time dateTime={d.createdAt}>{when(d.createdAt)}</time> · 到期 <time dateTime={d.expiresAt}>{when(d.expiresAt)}</time></small>
            </div>
            {here?<button className="text-button" disabled={busy} onClick={()=>ask('leave')}><LogOut size={14}/>退出本设备</button>:
              <button className="btn" disabled={busy} onClick={()=>ask(d.id)}>撤销设备</button>}
            {confirm===d.id&&<div className="tm-confirm">
              <p>撤销「{d.name}」后，这台设备及它签发的未用短期凭证立即失效。岗位资料仍保留。</p>
              <button className="btn live-danger" disabled={busy} onClick={()=>void perform({op:'revoke',id:d.id})}>确认撤销</button>
              <button className="btn ghost" disabled={busy} onClick={()=>ask('')}>取消</button>
            </div>}
            {here&&confirm==='leave'&&<div className="tm-confirm">
              <p>{last&&!data.hasRecovery?'没有其他管理设备或恢复码。退出后将无法管理工作区。':last?'这是最后一台管理设备，请先确认已保存恢复码。':'这台设备将需要新的凭证才能回来。'}</p>
              <button className="btn live-danger" disabled={busy} onClick={()=>void perform({op:'logout',allowLoss:last&&!data.hasRecovery})}>
                {last&&!data.hasRecovery?'仍要退出并失去管理权':'确认退出'}
              </button>
              <button className="btn ghost" disabled={busy} onClick={()=>ask('')}>取消</button>
            </div>}
          </article>
        })}
        {team.owner&&data.tenant&&<details className="tm-id">
          <summary>企业连接所需的团队编号<ChevronDown size={15}/></summary>
          <code>{data.tenant}</code>
          <p>填入模型、工具或办理服务配置的 tenant 字段。编号无法用于登录或授权。</p>
        </details>}
      </section>
      {data.invites.length>0&&<section className="panel tm-grants">
        <h2><KeyRound size={18}/>尚未使用的凭证</h2>
        {data.invites.map(i=><div className="tm-pending" key={i.id}>
          <div>{role(i.actor)} · {i.kind==='pair'?'设备配对':'新成员邀请'}<small>{when(i.expiresAt)} 到期</small></div>
          <button className="btn" disabled={busy} onClick={()=>void perform({op:'cancel',id:i.id})}>取消凭证</button>
        </div>)}
      </section>}
    </div>
    <aside className="panel tm-actions" aria-label="岗位与设备授权">
      {team.owner&&<Invite data={data} submit={submit} busy={busy}/>}
      <section className="tm-action">
        <h2><MonitorSmartphone size={19}/>添加我的设备</h2>
        <p>仅限本人使用。新设备共享{role(actor)}的全部资料{team.owner?'及管理员权限':''}。</p>
        {atLimit?<p className="tm-hint">本岗位已用满 8 台设备，请先撤销闲置设备。</p>:
          oldPair&&<p className="tm-caution">重新生成会使原配对码失效。</p>}
        <button className={'btn'+(team.owner?'':' primary')} disabled={busy||atLimit} onClick={()=>void perform({op:'pair'})}>生成配对码</button>
      </section>
      {team.owner&&<section className="tm-action">
        <h2><ShieldCheck size={19}/>登录与恢复</h2>
        <p>{data.hasRecovery?'已设置离线恢复码。新码会立即停用旧码。':
          '尚未设置恢复码。失去最后一台管理设备后，需凭恢复码重新登录。生成后请离线保存。'}</p>
        <button className="btn" disabled={busy} onClick={()=>data.hasRecovery?ask('rotate'):void perform({op:'recovery'})}>
          {data.hasRecovery?'更换恢复码':'生成离线恢复码'}
        </button>
        {confirm==='rotate'&&data.hasRecovery&&<div className="tm-confirm">
          <p>确认废止原恢复码并重新签发？</p>
          <button className="btn" disabled={busy} onClick={()=>void perform({op:'recovery'})}>确认更换</button>
          <button className="btn ghost" disabled={busy} onClick={()=>ask('')}>取消</button>
        </div>}
      </section>}
    </aside>
  </div>
}
