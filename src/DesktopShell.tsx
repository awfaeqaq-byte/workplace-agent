import {useEffect,useState,type ReactNode} from 'react'
import {ArrowUpRight,Check,Compass,FileText,FolderClosed,Maximize2,Minimize2,Minus,PanelRightClose,RefreshCw,Terminal,X} from 'lucide-react'
import type {DesktopState} from '../shared/desktop.ts'

export type DesktopApp='files'|'run'|'open'
const apps=[
  ['files','文件',FolderClosed],
  ['open','浏览器',Compass],
  ['run','终端',Terminal],
] as const
const timeFormat=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const dateFormat=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',weekday:'short'})

function Clock(){
  const [now,setNow]=useState(()=>new Date())
  useEffect(()=>{
    const timer=setInterval(()=>setNow(new Date()),10000)
    return ()=>clearInterval(timer)
  },[])
  return <time dateTime={now.toISOString()}><span>{dateFormat.format(now)}</span> {timeFormat.format(now)}</time>
}

type Props={
  requestId:string;owner:string;state?:DesktopState;app?:DesktopApp;select:(app?:DesktopApp)=>void
  close:()=>void;refresh:()=>void;preview:(name:string)=>void;busy:boolean
  minimize:()=>void
  issue:ReactNode;children:ReactNode;progress?:ReactNode
}

export function DesktopShell({requestId,owner,state,app,select,close,refresh,preview,busy,issue,children,minimize,progress}:Props){
  const [expanded,setExpanded]=useState(false)
  const [minimized,setMinimized]=useState(false)
  const running=state?.job?.reason==='running'
  const title=apps.find(([key])=>key===app)?.[1]
  useEffect(()=>{setMinimized(false)},[app,requestId])
  const open=(id:DesktopApp)=>{setMinimized(false);select(id)}
  const visible=app&&!minimized
  return <>
    <div className="ld-bar">
      <span className="ld-identity"><strong>云电脑</strong><span>{owner}</span></span>
      <span className={'ld-health'+(state?.available?' ready':'')}>
        {state?.available&&<Check size={13}/>}{state?state.available?'终端就绪':'终端不可用':issue?'连接受限':'正在连接'}
      </span>
      <button title="刷新" aria-label="刷新云电脑状态" disabled={busy} onClick={refresh}><RefreshCw size={15}/></button>
      <button title="收起云电脑，任务会继续" aria-label="收起云电脑" onClick={close}><PanelRightClose size={17}/></button>
    </div>
    {progress}
    <div className="ld-display" onKeyDown={e=>{
      if(e.key==='Escape'&&!e.nativeEvent.isComposing&&e.target===e.currentTarget)close()
    }}>
      <div className="ld-menubar">
        <span className="ld-device" title="使用这台 Mac 上的专属工作目录">
          <span className="ld-dot"/>Nexus <span>· {visible?title:'桌面'}</span>
        </span>
        {running&&<button onClick={()=>open('run')}>终端运行中<ArrowUpRight size={12}/></button>}
        <Clock/>
      </div>
      {!visible&&<div className="ld-launchers">
        <button onClick={()=>open('files')}><span className="ld-folder-icon"/>工作文件</button>
        {state?.files.slice(0,5).map(file=><button key={file.path} disabled={busy||running||file.size>8388608}
          title={file.path} onClick={()=>{open('files');preview(file.path)}}>
          <span className="ld-paper"><FileText size={23}/></span><span>{file.path}</span>
        </button>)}
      </div>}
      {visible&&<div className={'ld-window ld-win-'+app+(expanded?' ld-max':'')} role="group" aria-label={title+'窗口'}>
        <div className="ld-titlebar">
          <b>{title}</b>
          <button title="最小化" aria-label="最小化窗口" onClick={()=>{setMinimized(true);minimize()}}><Minus size={15}/></button>
          <button title={expanded?'还原窗口':'最大化窗口'} aria-label={expanded?'还原窗口':'最大化窗口'} onClick={()=>setExpanded(!expanded)}>
            {expanded?<Minimize2 size={14}/>:<Maximize2 size={14}/>}
          </button>
          <button title="关闭窗口" aria-label="关闭窗口" onClick={()=>{setExpanded(false);select()}}><X size={17}/></button>
        </div>
        <div className="ld-content">{children}</div>
      </div>}
      {issue}
      <div className="ld-dock" role="group" aria-label="应用程序">
        {apps.map(([id,name,Icon])=><button key={id} aria-label={name} data-app={id}
          aria-pressed={!!visible&&app===id} className={app===id||id==='run'&&running||id==='open'&&state?.connected?'ld-on':''}
          onClick={()=>open(id)}>
          <span className="ld-app-icon">{id==='files'?<span className="ld-folder-icon"/>:<Icon size={30}/>}</span>
          <span>{name}</span>
        </button>)}
      </div>
    </div>
  </>
}
