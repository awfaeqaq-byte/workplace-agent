import {useEffect,useState} from 'react'
import {ArrowRight,Building2,KeyRound,Laptop,ShieldCheck,UserPlus} from 'lucide-react'
import {people} from '../shared/flows.ts'
import {teamRoles,type TeamAction,type TeamRole} from '../shared/team.ts'
import {SwipeDeck} from './SwipeDeck.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Props={loginOnly:boolean;busy:boolean;submit:(cmd:TeamAction)=>Promise<unknown>;clearError:()=>void}

function Instructions({create,local}:{create:boolean;local:boolean}){
  return <aside className="tm-guide" aria-label={create?'建好团队后':'选择凭证'}>
    <h2>{create?'建好团队后':'我该用哪种凭证？'}</h2>
    <dl>
      {create&&<div>
        <dt><ShieldCheck size={18}/>保存离线恢复码</dt>
        <dd>创建后手动生成，单独保管。失去最后一台管理设备时可凭此重新登录。</dd>
      </div>}
      <div>
        <dt><UserPlus size={18}/>{create?'邀请同事':'首次加入，用邀请码'}</dt>
        <dd>{create?'按岗位分别生成邀请码，交给对应的同事。一个岗位只分配给一人。':'向管理员领取本人岗位的邀请码。领取后只进入该岗位。'}</dd>
      </div>
      <div>
        <dt><Laptop size={18}/>{create?'添加自己的设备':'另一台设备，用配对码'}</dt>
        <dd>{create?'配对码会授予你的全部岗位权限，只能自己使用。':'在本人已登录的设备上生成。新设备会共享你的全部岗位资料与权限。'}</dd>
      </div>
      {!create&&<div>
        <dt><KeyRound size={18}/>找回管理权，用恢复码</dt>
        <dd>仅限管理员。恢复后原管理设备全部退出，需重新生成并保存恢复码。</dd>
      </div>}
    </dl>
    <p className="tm-tip">{local?'当前通过本机访问。同机试用请另开浏览器配置，跨设备访问需使用同一服务的可信 HTTPS 入口。':'仅在可信的企业服务上输入凭证。请勿在聊天或工单里转发。'}</p>
  </aside>
}

export function TeamEntry({loginOnly,busy,submit,clearError}:Props){
  const [create,setCreate]=useState(!loginOnly)
  const [label,setLabel]=useState('')
  const [name,setName]=useState('')
  const [actor,setActor]=useState<TeamRole>('boss')
  const [code,setCode]=useState('')
  const [orientation,setOrientation]=useState<'horizontal'|'vertical'>(()=>matchMedia('(max-width:620px)').matches?'vertical':'horizontal')
  useEffect(()=>{
    const query=matchMedia('(max-width:620px)')
    const update=()=>setOrientation(query.matches?'vertical':'horizontal')
    query.addEventListener('change',update)
    return ()=>query.removeEventListener('change',update)
  },[])
  const local=location.protocol==='http:'
  const recovery=!create&&/^NR-/i.test(code.trim())
  const ready=!!label.trim()&&!!(create?name:code).trim()
  const switchMode=(next:boolean)=>{
    if(next===create)return
    setCode('')
    clearError()
    setCreate(next)
  }
  return <section className="panel tm-enter">
    <form className="tm-signin" onSubmit={event=>{
      event.preventDefault()
      if(busy||!ready)return
      if(create)void submit({op:'create',name:name.trim(),label:label.trim(),actor})
      else void submit({op:'join',code:code.trim(),label:label.trim()})
    }}>
      {!loginOnly&&<div className="tm-modes" role="group" aria-label="进入团队的方式" data-mode={create?'create':'join'} data-orientation={orientation}
        onKeyDown={event=>{
          let next=create?0:1
          if(event.key==='ArrowRight'||event.key==='ArrowDown')next=Math.min(1,next+1)
          else if(event.key==='ArrowLeft'||event.key==='ArrowUp')next=Math.max(0,next-1)
          else if(event.key==='Home')next=0
          else if(event.key==='End')next=1
          else return
          event.preventDefault()
          switchMode(next===0)
          event.currentTarget.querySelectorAll('button')[next]?.focus()
        }}>
        <button type="button" disabled={busy} aria-pressed={create} onClick={()=>switchMode(true)}>新建工作区</button>
        <button type="button" disabled={busy} aria-pressed={!create} onClick={()=>switchMode(false)}>使用凭证加入</button>
      </div>}
      <SwipeDeck index={create?0:1} orientation={orientation} label="工作区进入方式" disabled={busy} onChange={next=>switchMode(next===0)} pages={[
        <div className="tm-mode-page">
          <div className="tm-heading"><h2><Building2 size={20}/>创建团队工作区</h2><p>你将成为管理员。新空间从空白开始，本机演示资料保留在原处。</p></div>
          <label>工作区名称<input disabled={busy} maxLength={40} autoComplete="off" value={name} onChange={e=>setName(e.target.value)} placeholder="团队或企业名称"/></label>
          <label>我的固定岗位<NexusSelect disabled={busy} aria-label="我的固定岗位" value={actor} onChange={e=>setActor(e.target.value as TeamRole)}>
            {teamRoles.map(a=><NexusOption key={a} value={a}>{people[a][1]}</NexusOption>)}
          </NexusSelect></label>
        </div>,
        <div className="tm-mode-page">
          <div className="tm-heading"><h2><KeyRound size={20}/>登录这台设备</h2><p>粘贴完整凭证。邀请码和配对码只可使用一次，10 分钟内有效。</p></div>
          <label>邀请码、配对码或管理员恢复码<input disabled={busy} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false}
            maxLength={60} value={code} onChange={e=>setCode(e.target.value)} placeholder="请粘贴完整凭证"/></label>
        </div>,
      ]}/>
      <label>本设备名称<input disabled={busy} autoComplete="off" maxLength={40} value={label} onChange={e=>setLabel(e.target.value)} placeholder="例如 办公室电脑"/></label>
      {recovery&&<p className="tm-caution" role="alert">恢复登录会使所有旧管理设备退出，并消耗此恢复码。请在进入后重新生成。</p>}
      <button className="btn primary" type="submit" disabled={busy||!ready}>
        {create?'创建并进入':'验证并加入'}<ArrowRight size={16}/>
      </button>
      {loginOnly&&local&&<button type="button" className="text-button" disabled={busy} onClick={()=>void submit({op:'clear'})}>清除失效登录并返回本机演示</button>}
    </form>
    <SwipeDeck index={create?0:1} orientation={orientation} label="工作区说明" disabled={busy} onChange={next=>switchMode(next===0)} pages={[
      <Instructions create={true} local={local}/>,
      <Instructions create={false} local={local}/>,
    ]}/>
  </section>
}
