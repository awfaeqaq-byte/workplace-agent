import {useState} from 'react'
import {Monitor} from 'lucide-react'
import {workspaceFetch} from './workspace-intent.ts'

// An accepted request merely opens a tab. Keep the current page unpaired
// until its normal status check sees the browser's HttpOnly pairing cookie.
export function PairLocal({peers=false}:{peers?:boolean}){
  const [busy,setBusy]=useState(false)
  const [note,setNote]=useState('')
  async function pair(){
    if(busy)return
    setBusy(true)
    setNote('')
    try{
      const response=await workspaceFetch('/v1/chat/pair-local',{method:'POST',cache:'no-store',
        headers:{'content-type':'application/json'},body:JSON.stringify({to:peers?'peers':location.hash.startsWith('#/home')||!location.hash?'home':'assistant'}),
        signal:AbortSignal.timeout(7500)})
      if(response.status===404)setNote('当前服务不支持网页配对。请从本机 Nexus 启动入口打开工作区。')
      else if(response.status===429)setNote('请先查看默认浏览器，10 秒后可重试。')
      else if([403,409].includes(response.status))setNote('请刷新本机工作区后再试。')
      else if(response.ok&&(await response.json()).opened===true)
        setNote(peers?'请在本机默认浏览器打开的小组页面继续。':'请查看默认浏览器。当前草稿已保留，回到这里点「重新检查」即可核对配对状态。')
      else throw Error()
    }catch{setNote('未能确认是否打开。请检查本机默认浏览器，稍后再试。')}
    finally{setBusy(false)}
  }
  return <div className="nx-reconnect">
    <button type="button" className={peers?'btn primary':undefined} disabled={busy}
      title="在这台电脑的默认浏览器中打开当前工作区" onClick={()=>void pair()}>
      <Monitor size={15}/>{busy?'正在打开…':'在本机重新配对'}
    </button>
    {note&&<p role="status">{note}</p>}
  </div>
}
