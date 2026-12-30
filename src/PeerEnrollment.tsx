import {useEffect,useRef,useState,type ClipboardEvent} from 'react'
import {Check,Copy,UserPlus} from 'lucide-react'
import {time} from './HandoffScope.tsx'
import type {Actions} from './PeerPanel.tsx'
import {Overlay} from './ui.tsx'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'

const validCode=/^[A-Za-z0-9_-]{32}$/
const validName=/^[a-z][a-z0-9_-]{1,31}$/

// Only take the bare HTTPS host. The backend also verifies DNS before connecting.
function relay(value:string){
  if(!/^https:\/\/[a-z0-9.-]+(?::443)?\/?$/i.test(value))return ''
  const host=value.toLowerCase().slice(8).replace(/(:443)?\/?$/,'')
  const parts=host.split('.')
  if(host.length>253||parts.length<2||/^\d+$/.test(parts.at(-1)!)||
    parts.some(p=>!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(p)))return ''
  return 'https://'+host
}

export function RequestInvite({joined=false}:{joined?:boolean}){
  const [status,setStatus]=useState('')
  const text=joined?'请在管理员设备上打开「小组管家 → 邀请队友」，为新队友生成一次性邀请，把地址和邀请码私发给本人。':
    '我想加入小组，请在管理员设备上打开「小组管家 → 邀请队友」，为我生成一次性邀请，把地址和邀请码私发给我。'
  async function copy(){
    try{await navigator.clipboard.writeText(text);setStatus('已复制，请自行发给管理员。')}
    catch{setStatus('浏览器未允许复制，请手动选取上面的文字。')}
  }
  return <details className="peer-request" onToggle={e=>{if(!e.currentTarget.open)setStatus('')}}>
    <summary>{joined?'如何邀请队友':'还没有邀请码？'}</summary>
    <p>{joined?'本机没有签发权限。':''}可把下面的请求发给小组管理员。</p>
    <blockquote>{text}</blockquote>
    <div className="ho-tools">
      <button type="button" className="text-button" onClick={copy}><Copy size={14}/>复制请求</button>
      <small role="status">{status||'复制后不会自动发送。'}</small>
    </div>
  </details>
}

export function Join({send,busy,origin,pending}:Actions&{origin:string;pending?:boolean}){
  const [address,setAddress]=useState('')
  const [code,setCode]=useState('')
  const [issue,setIssue]=useState('')
  const [cancel,setCancel]=useState(false)
  const endpoint=origin||relay(address)
  const codeFor=useRef('')

  function changeAddress(value:string,pasted=false){
    // When a code comes first, don't bind it to a half-typed domain.
    const url=relay(value)
    if(codeFor.current&&url!==codeFor.current){
      setCode('')
      codeFor.current=''
    }else if(pasted&&code)codeFor.current=url
    setAddress(value)
    setIssue('')
  }
  function paste(e:ClipboardEvent<HTMLInputElement>){
    const value=e.clipboardData.getData('text').trim()
    const fields=value.split(/\s+/)
    if(fields.length===1&&!validCode.test(value)){
      if(e.currentTarget.type==='password')return
      e.preventDefault()
      if(relay(value))changeAddress(value,true)
      else{setCode('');setIssue('请粘贴完整的两行邀请，或单独粘贴 HTTPS 中继地址。')}
      return
    }
    e.preventDefault()
    const [host,key]=fields.length===1?['',value]:fields
    const url=relay(host)
    setIssue('')
    setCode('')
    if(fields.length>2||!validCode.test(key)||host&&!url&&host!==origin){
      setIssue('邀请格式有误，请复制管理员发来的完整地址和邀请码。')
      return
    }
    if(host&&origin&&host!==origin&&url!==origin){
      setIssue('邀请中的地址与本机小组不一致，请向管理员核对。')
      return
    }
    if(url&&!origin)setAddress(url)
    codeFor.current=url||endpoint
    setCode(key)
  }
  return <fieldset disabled={busy} className="peer-join">
    {pending?<div className="peer-join-note">
      <p>上次加入还没有确认。请使用原邀请码重试。</p>
      {cancel?<div className="ho-tools">
        <small>放弃后可能需要管理员重新邀请。</small>
        <button className="btn" onClick={()=>setCancel(false)}>保留</button>
        <button className="btn ho-danger" onClick={()=>void send({op:'leave'})}>确认放弃</button>
      </div>:<button className="text-button" onClick={()=>setCancel(true)}>放弃本次加入</button>}
    </div>:<p className="peer-join-note">{origin?'粘贴管理员发来的一次性邀请码或两行邀请。':
      '将管理员私发的中继地址和邀请码两行一起粘贴到任一输入框。'}邀请 15 分钟内有效，仅限一台设备。</p>}
    {!origin&&<label className="live-field peer-address">中继地址
      <input type="url" autoComplete="off" spellCheck={false} autoCapitalize="none" value={address} maxLength={272}
        placeholder="粘贴完整邀请，或输入 https:// 开头的地址" onPaste={paste}
        onBlur={()=>{if(code)codeFor.current=endpoint}}
        onChange={e=>changeAddress(e.target.value.trim())}/>
    </label>}
    <label className="live-field">一次性邀请码
      <input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} maxLength={64}
        placeholder="向小组管理员获取 32 位邀请码" onPaste={paste}
        onChange={e=>{codeFor.current=endpoint;setCode(e.target.value.trim());setIssue('')}}/>
    </label>
    <button className="btn primary" disabled={!endpoint||!validCode.test(code)||!!issue||cancel}
      onClick={()=>void send({op:'join',code,...(origin?{}:{origin:endpoint})})}>{busy?'正在加入…':'加入小组'}</button>
    {issue?<p className="peer-join-note ho-error" role="alert">{issue}</p>:
      <small className="peer-join-note" role="status">
        {address&&!endpoint?'请输入完整的 HTTPS 域名，不含路径和参数。':
          code&&!validCode.test(code)?'邀请码需为 32 位，请核对后重试。':
          !endpoint?code?'已填入邀请码，还需填写管理员提供的中继地址。':'':
          !code?'请填入该中继的邀请码。':'请核对中继地址，点击加入后才会把邀请码发往 '+endpoint+'。'}
      </small>}
    {!pending&&<RequestInvite/>}
  </fieldset>
}

type Invitation={origin:string;member:string;code:string;expires:number}
type Identity={origin:string;as:string;peers:string[];sessionRev:number;peerBinding?:string}
export function Invite(props:Identity&{busy:boolean}){
  const [open,setOpen]=useState(false)
  return <>
    <button className="btn primary" disabled={props.busy} onClick={()=>setOpen(true)}><UserPlus size={16}/>邀请队友</button>
    {open&&<InviteForm {...props} close={()=>setOpen(false)}/>}
  </>
}

function InviteForm({origin,as,peers,sessionRev,peerBinding,close}:Identity&{close:()=>void}){
  const [member,setMember]=useState('')
  const [review,setReview]=useState(false)
  const [invite,setInvite]=useState<Invitation>()
  const [copied,setCopied]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [owner]=useState(workspaceOwner)
  const request=useRef<AbortController|undefined>(undefined)
  const taken=member===as||peers.includes(member)
  const valid=validName.test(member)&&!taken
  useEffect(()=>()=>request.current?.abort(),[])
  useEffect(()=>{
    if(!invite)return
    const clear=()=>{
      setInvite(undefined)
      setReview(false)
      setError(taken?'这位队友已加入小组。':'邀请已过期，请重新生成。')
    }
    if(taken){clear();return}
    const timer=setTimeout(clear,Math.max(0,invite.expires-Date.now()))
    return ()=>clearTimeout(timer)
  },[invite,taken])

  async function generate(){
    if(!valid||!review||request.current||owner!==workspaceOwner())return
    const task=new AbortController()
    request.current=task
    setBusy(true);setError('');setCopied(false)
    try{
      const res=await workspaceFetch('/v1/chat/peers',{method:'POST',cache:'no-store',
        headers:{'x-session-revision':String(sessionRev),'content-type':'application/json',
          ...(peerBinding?{'x-peer-binding':peerBinding}:{})},
        body:JSON.stringify({op:'invite',as,member,confirmed:true}),
        signal:AbortSignal.any([task.signal,AbortSignal.timeout(18000)])})
      const value=await res.json()
      if(task.signal.aborted||owner!==workspaceOwner())return
      if(!res.ok){setError(value.message||'未能生成邀请，请核对小组状态。');return}
      if(value.origin!==origin||value.member!==member||!validCode.test(value.code)||
        !Number.isSafeInteger(value.expires)||value.expires<=Date.now())throw Error()
      setInvite(value)
    }catch{
      if(!task.signal.aborted)setError('无法确认邀请码是否已生成。请先核对成员，原邀请最多 15 分钟后失效。')
    }finally{
      request.current=undefined
      if(!task.signal.aborted)setBusy(false)
    }
  }
  const invitation=invite?invite.origin+'\n'+invite.code:''
  async function copy(){
    if(!invite||invite.expires<=Date.now()||owner!==workspaceOwner()||taken)return
    try{
      await navigator.clipboard.writeText(invitation)
      setCopied(true);setError('')
    }catch{setError('浏览器未允许复制，请手动选取上面的两行邀请。')}
  }
  return <Overlay title={invite?'邀请已生成':review?'核对邀请':'邀请队友'} sub="小组管家" close={()=>{if(!request.current)close()}}>
    <div className="live-form peer-invite">
      {invite?<><p>把以下两行私发给 <b>{member}</b>，请对方在「小组管家」粘贴并加入。</p>
        <pre aria-label="小组邀请">{invitation}</pre>
        <small>一次有效，{time(invite.expires)} 到期。关闭后无法再次查看，已复制的内容仍会留在剪贴板中。</small>
        <div className="ho-tools">
          <button className="btn primary" onClick={copy}>{copied?<Check size={16}/>:<Copy size={16}/>}{copied?'已复制邀请':'复制邀请'}</button>
          <button className="btn" onClick={close}>关闭邀请</button>
        </div>
      </>:review?<><p>将为 <b>{member}</b> 生成加入 <b>{origin}</b> 的一次性邀请，15 分钟内有效。</p>
        <small>持有邀请的人可用这个代号加入小组、查看成员代号和发送委托。请只交给指定队友。</small>
        <div className="ho-tools">
          <button className="btn" disabled={busy} onClick={()=>{setReview(false);setError('')}}>返回修改</button>
          <button className="btn primary" disabled={busy||!valid} onClick={generate}>{busy?'正在生成…':'确认生成邀请码'}</button>
        </div>
      </>:<>
        <label className="live-field">队友代号
          <input type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} value={member}
            placeholder="例如 harness" maxLength={32} onChange={e=>{setMember(e.target.value.trim());setError('')}}/>
        </label>
        <small>以小写字母开头，可含小写字母、数字、下划线和短横线，共 2 至 32 位。</small>
        <button className="btn primary" disabled={!valid} onClick={()=>{setError('');setReview(true)}}>预览邀请</button>
      </>}
      {error?<p role="alert" className="ho-error">{error}</p>:!invite&&taken&&<p role="status">这个代号已加入小组，请换一个。</p>}
    </div>
  </Overlay>
}
