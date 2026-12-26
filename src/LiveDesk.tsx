import {useEffect,useState,type FormEvent} from 'react'
import {AlertCircle,ArrowLeft,BookOpenCheck,Globe2,LoaderCircle,ScanSearch,ShieldCheck} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import {Workspace,workspaceClient,type WorkspaceTask} from './Workspace.tsx'
import {reviewEntry} from './workbench-intent.ts'
import {useOpeningDraft} from './use-opening-draft.ts'
import './live.css'

function readLink(){
  const link=new URLSearchParams(location.hash.slice(location.hash.indexOf('?')+1)).get('url')?.trim()??''
  if(link.length>1200||!/^https?:\/\//i.test(link)||!URL.canParse(link))return ''
  const url=new URL(link)
  return url.username||url.password?'':link
}
const example='https://www.python.org/downloads/'
const prompt='核对页面中的关键事实、时间和数字，保留原文依据。'
function Review({state,busy,offline,submit,initial}:WorkspaceTask&{initial?:string}){
  const [address,setAddress]=useState(()=>readLink()||initial||'')
  const [goal,setGoal]=useState(prompt)
  const [error,setError]=useState('')
  useEffect(()=>{
    const update=()=>{setAddress(readLink());setError('')}
    window.addEventListener('hashchange',update)
    return ()=>window.removeEventListener('hashchange',update)
  },[])
  const fileOnly=state?.state==='idle'&&'fileOnly' in state&&state.fileOnly===true
  const allowed=!offline&&!busy&&!fileOnly&&state?.state==='idle'&&!state.running&&state.owner==='agent'
  const steps=state?.steps??[]
  const current=steps.slice(Math.max(0,steps.findLastIndex(s=>s.title==='开始只读调查')))
  const latest=current.findLast(s=>['网页摘要','原文摘录','已读取网页','任务未完成','请补充信息','已停止本轮任务'].includes(s.title))
  const source=current.findLast(s=>s.title==='原文摘录')?.detail.split('\n')[0]
  function run(e:FormEvent){
    e.preventDefault()
    if(!allowed)return
    const raw=address.trim()
    if(!/^https?:\/\//i.test(raw)||/\s/.test(raw)||!URL.canParse(raw))return setError('请填写一个完整的 http 或 https 公开网址。')
    const url=new URL(raw)
    if(url.username||url.password||/https?:\/\//i.test(raw.slice(8)))return setError('请使用单个公开网址，不要包含密码或嵌套网址。')
    if(goal.trim().length<2||/https?:\/\//i.test(goal))return setError('请用至少两个字描述核阅目标，网址请单独填写。')
    const task=goal.trim()+'\n'+raw
    if(task.length>1200)return setError('目标和网址合计过长，请再精简 '+(task.length-1200)+' 个字符。')
    setError('')
    void submit(task)
  }
  const info=offline?'正在连接工作区…':state?.state==='closed'?'工作区已销毁，可重新启动':
    state?.state==='error'?'请先重启工作区':state?.owner==='human'?'交还管家后可继续':
    fileOnly?'浏览器暂不可用':
    state?.running?'正在核阅网页…':!state||state.state==='starting'?'等待工作区就绪':'开始核阅'
  return <div className="live-stack">
    <form className="panel live-form" onSubmit={run} noValidate>
      <h2><ScanSearch size={19}/>单次核阅</h2>
      <fieldset disabled={busy||state?.running}>
        <div className="live-field">
          <div className="live-line">
            <label htmlFor="desk-address" className="live-label">公开网址</label>
            {!address&&<button type="button" className="text-button" onClick={()=>{setAddress(example);setError('')}}>
              <Globe2 size={14}/>填入 Python 官网</button>}
          </div>
          <input type="url" id="desk-address" value={address} placeholder="https://" inputMode="url" autoComplete="off"
            maxLength={1200} spellCheck={false} required onChange={e=>{setAddress(e.target.value);setError('')}}/>
        </div>
        <div className="live-field">
          <label htmlFor="desk-goal">核阅目标</label>
          <textarea id="desk-goal" rows={3} value={goal} maxLength={1100} required
            onChange={e=>{setGoal(e.target.value);setError('')}}/>
        </div>
        <p className="hint">{fileOnly?'文件和终端仍可用。请先核对现场，再关闭临时桌面并重新启动工作区。':
          '点击开始后，管家会在临时浏览器打开网页并提取正文。可随时接管或停止。'}</p>
        {error&&<div className="live-error" role="alert"><AlertCircle size={16}/>{error}</div>}
        <button type="submit" className="btn primary" disabled={!allowed}>
          {state?.running||busy?<LoaderCircle className="spin" size={16}/>:<BookOpenCheck size={16}/>}{info}
        </button>
      </fieldset>
      <p className="live-fine live-with-icon"><ShieldCheck size={16}/>仅核阅公开网页。请勿登录或输入敏感信息。</p>
    </form>
    {latest&&<section className="panel live-desk-result" key={latest.id} aria-live="polite">
      <div className="live-line"><h2>{latest.title}</h2><time className="live-fine">{new Date(latest.at).toLocaleTimeString('zh-CN',{hour12:false})}</time></div>
      {source&&latest.title!=='原文摘录'&&<div className="live-fine">{source}</div>}
      <p>{latest.detail}</p>
      <small className="live-fine">请在「过程」中核对原始记录。</small>
    </section>}
  </div>
}

export function LiveDesk({sessionRev,actor}:{sessionRev:number;actor:Actor}){
  const entry=useOpeningDraft(reviewEntry)
  return <div className="live-page">
    <div className="page-header">
      <div className="live-with-icon"><h1>网页核阅</h1><span className="live-fine">{people[actor][0]}</span></div>
      <a href="#/live" className="text-button"><ArrowLeft size={16}/>主动管家</a>
    </div>
    <div className="live-desk">
      <Workspace sessionRev={sessionRev} client={workspaceClient} taskPanel={props=><Review {...props} initial={entry?.address}/>}/>
    </div>
  </div>
}
