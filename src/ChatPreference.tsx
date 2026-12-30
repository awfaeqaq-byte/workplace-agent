import {useEffect,useRef,useState} from 'react'
import type {CompanionCommand,CompanionView} from '../shared/companion.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {Overlay} from './ui.tsx'

// A user-authored line is confirmed locally before any HTTP write. Neither
// imported data nor the model can open a confirmation or change settings.
export function ChatPreference({text,revision,close,saved}:{
  text:string;revision:number;close:()=>void;saved:(recall:boolean)=>void
}){
  const [owner]=useState(workspaceOwner)
  const [book,setBook]=useState<{rev:number;recall:boolean}>()
  const [enable,setEnable]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const writing=useRef(false)
  useEffect(()=>{
    const controller=new AbortController()
    async function load(){
      const r=await workspaceFetch('/v1/companion',{cache:'no-store',signal:controller.signal,
        headers:{'x-session-revision':String(revision)}})
      if(!r.ok)throw Error()
      const v:CompanionView=await r.json()
      if(!controller.signal.aborted&&owner===workspaceOwner())setBook({rev:v.rev,recall:v.settings.recall})
    }
    void load().catch(()=>{if(!controller.signal.aborted)setError('暂时无法读取管家收件箱，请稍后再试。')})
    return ()=>controller.abort()
  },[owner,revision])
  async function save(){
    if(!book||writing.current||owner!==workspaceOwner())return
    writing.current=true
    setBusy(true)
    try{
      const command:CompanionCommand={op:'rememberPreference',rev:book.rev,text,confirmed:true,enableRecall:enable}
      const r=await workspaceFetch('/v1/companion',{method:'POST',headers:{
        'content-type':'application/json','x-session-revision':String(revision)},body:JSON.stringify(command),signal:AbortSignal.timeout(12000)})
      if(owner!==workspaceOwner())return
      const data=await r.json()
      if(!r.ok){setError(data.message||'暂时无法保存，请到管家收件箱核对。');return}
      saved(data.settings.recall)
    }catch{setError('保存结果暂未确认，请到管家收件箱核对。')}
    finally{writing.current=false;setBusy(false)}
  }
  return <Overlay title="记住这条偏好？" close={()=>{if(!busy)close()}}>
    <p className="confirm-text">{text}</p>
    <p className="hint">在本机管家收件箱保存 30 天，可随时撤回。这句话不会发送给模型。</p>
    {book&&!book.recall&&<label className="nx-chat-style"><input type="checkbox" checked={enable}
      disabled={busy} onChange={e=>setEnable(e.target.checked)}/>同时开启收件箱的「在新对话中引用记忆」</label>}
    {(enable||book?.recall)&&<p className="hint">Nexus · DSH 只使用可识别的表达偏好标签，每次发送前由你选择。</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="actions-row end"><button className="btn" disabled={busy} onClick={close}>取消</button>
      <button className="btn primary" disabled={!!error||!book||busy} onClick={()=>void save()}>{busy?'保存中':'记住 30 天'}</button>
    </div>
  </Overlay>
}
