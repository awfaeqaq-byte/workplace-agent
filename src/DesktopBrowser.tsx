import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowLeft,ArrowRight,Compass,Globe2,LoaderCircle,Maximize,Minimize,Pause,Play,Power,RotateCw,ScanText} from 'lucide-react'
import {DesktopScreen,type ScreenState} from './DesktopScreen.tsx'
import {workspaceFetch} from './workspace-intent.ts'

type Props={
  revision:number;shown:boolean;connected:boolean;disabled:boolean;busy:string;screenSupported:boolean
  url:string;change:(s:string)=>void;open:()=>void;read:()=>void;close:()=>void;human?:boolean
  onHumanInput:(active:boolean)=>void
  issue:(message:string)=>void;navigation:string;onView:(view:string,stop:boolean,feed?:boolean)=>void
}
const phases={live:'实时',paused:'已暂停',loading:'连接中',syncing:'同步中',offline:'已断开'}

export function DesktopBrowser({revision,shown,connected,disabled,busy,screenSupported,url,change,open,read,close,issue,navigation,onView,human,onHumanInput}:Props){
  const [frame,setFrame]=useState<{phase:ScreenState;host:string;view:string}>({phase:'loading',host:'',view:''})
  const [paused,setPaused]=useState(false)
  const [moving,setMoving]=useState(false)
  const [sending,setSending]=useState(false)
  const [slow,setSlow]=useState(false)
  const [natural,setNatural]=useState(false)
  const [full,setFull]=useState(false)
  const bar=useRef<HTMLFormElement>(null)
  const pending=useRef<AbortController|null>(null)
  const loading=!human&&(busy==='open'||busy==='site')
  const display=screenSupported&&(connected||loading||busy==='browse'||busy==='agent'||!!human)
  const active=shown&&display&&!paused
  const inFlight=moving||sending
  // Block hand-back immediately, but avoid a flashing status on each keystroke.
  useLayoutEffect(()=>{
    if(!inFlight)return
    if(human)onHumanInput(true)
    const timer=window.setTimeout(()=>setSlow(true),220)
    return ()=>{
      clearTimeout(timer)
      setSlow(false)
      if(human)onHumanInput(false)
    }
  },[inFlight,human,onHumanInput])
  // A minimized window unmounts the screen. Never keep its last UUID as
  // a substitute for a live, visible document.
  useLayoutEffect(()=>()=>onView('',true),[onView,display,revision])
  useEffect(()=>{
    if(loading||!connected)setPaused(false)
  },[loading,connected])
  useEffect(()=>{
    if(!active)setNatural(false)
  },[active])
  useEffect(()=>()=>pending.current?.abort(),[revision,active])
  useEffect(()=>{
    const window=bar.current?.closest('.ld-win-open')
    const sync=()=>setFull(!!window&&document.fullscreenElement===window)
    document.addEventListener('fullscreenchange',sync)
    return ()=>document.removeEventListener('fullscreenchange',sync)
  },[])
  useEffect(()=>{
    if((!shown||!connected&&!human)&&full&&document.fullscreenElement)void document.exitFullscreen().catch(()=>{})
  },[shown,connected,human,full])
  useEffect(()=>{
    if(!human)return
    setPaused(false)
    // Reveal the handoff controls above the window once on entry.
    if(document.fullscreenElement&&bar.current?.closest('.ld-win-open')===document.fullscreenElement)
      void document.exitFullscreen().catch(()=>{})
  },[human])
  async function toggleFull(){
    try{
      if(full)await document.exitFullscreen()
      else await bar.current?.closest('.ld-win-open')?.requestFullscreen()
    }catch{issue('当前浏览器无法进入全屏，可使用窗口右上角的最大化按钮。')}
  }
  const readOnly=disabled&&!human&&busy!=='assist'&&busy!=='browse'&&busy!=='agent'
  const canMove=active&&frame.phase==='live'&&!!frame.view&&!inFlight&&!readOnly
  async function travel(action:'back'|'forward'|'reload'){
    if(!canMove||pending.current)return
    const controller=new AbortController()
    pending.current=controller
    setMoving(true)
    try{
      const result=await workspaceFetch('/v1/chat/desktop',{
        method:'POST',cache:'no-store',headers:{'content-type':'application/json','x-session-revision':String(revision)},
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]),
        body:JSON.stringify({op:'input',view:frame.view,input:{kind:'history',action}})
      })
      if(!result.ok)throw Error()
    }catch{
      if(!controller.signal.aborted)issue('网页导航未完成，请核对当前画面。')
    }finally{
      if(pending.current===controller){pending.current=null;setMoving(false)}
    }
  }
  return <>
    <form ref={bar} className="ld-address" onSubmit={e=>{e.preventDefault();if(!inFlight)open()}}>
      <button type="button" aria-label="后退" title="后退" disabled={!canMove} onClick={()=>void travel('back')}><ArrowLeft size={15}/></button>
      <button type="button" aria-label="前进" title="前进" disabled={!canMove} onClick={()=>void travel('forward')}><ArrowRight size={15}/></button>
      <button type="button" aria-label="重新加载网页" title="重新加载网页" disabled={!canMove} onClick={()=>void travel('reload')}>
        {loading||moving?<LoaderCircle size={15} className="spin"/>:<RotateCw size={14}/>}
      </button>
      <label>
        <Globe2 size={14}/>
        <input id="ld-url" aria-label="专属浏览器" placeholder={active&&frame.host?frame.host+' · 当前网页':'输入网址，如 www.baidu.com'} inputMode="url"
          autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={4096} value={url} disabled={disabled||moving}
          onFocus={e=>e.currentTarget.select()} onChange={e=>change(e.target.value)}/>
      </label>
      <button type="submit" className="ld-cta" aria-label={connected?'打开网址':'打开窗口'} title="访问网址，留空打开空白页"
        disabled={disabled||inFlight}>打开</button>
    </form>
    {display?<DesktopScreen revision={revision} active={active} readOnly={readOnly||moving} natural={natural} onPending={setSending}
      onStatus={(phase,host,view)=>{
        setFrame({phase,host,view})
        // Navigation can briefly have no frame. Do not target it or cancel
        // a model that is waiting for the new page to finish loading.
        onView(phase==='live'&&active?view:'',phase==='paused'||phase==='offline',host==='www.douyin.com')
      }}/>:
      <div className="ld-browser-start">
        <Compass size={34} strokeWidth={1.5}/>
        <b>{connected?'浏览器正在独立窗口运行':'云电脑浏览器'}</b>
        <span>{!screenSupported&&connected?'请重启工作台以启用实时画面。':'在上方输入网址，或在对话里说「打开百度」。'}</span>
      </div>}
    <div className="ld-browser-footer">
      <span className={'ld-live '+(display?frame.phase:'idle')} role="status" title={navigation||frame.host}>
        <i/>{!display?'待打开':slow&&frame.phase==='live'?'操作中':phases[frame.phase]}
      </span>
      <span className="ld-host" title={display?frame.host:''}>{display?frame.host||(
        loading?'正在打开网页…':frame.phase==='live'?'空白页':''):'实时画面在本机预览'}</span>
      {display&&<button type="button" className="ld-natural" aria-label={natural?'适应窗口':'按原尺寸查看网页'}
        title={natural?'适应窗口，恢复网页滚动':'按原尺寸查看，滚动或轻扫可移动画面'} aria-pressed={natural}
        disabled={!active||frame.phase!=='live'} onClick={()=>setNatural(!natural)}>{natural?'适应':'1:1'}</button>}
      {display&&(connected||human)&&document.fullscreenEnabled&&<button aria-label={full?'退出全屏':'全屏查看网页'} title={full?'退出全屏':'全屏查看网页'}
        onClick={()=>void toggleFull()}>{full?<Minimize size={14}/>:<Maximize size={14}/>}</button>}
      {connected&&<>
        {display&&<button aria-label={paused?'恢复实时画面':'暂停实时画面'} title={paused?'恢复实时画面':'暂停实时画面'}
          onClick={()=>setPaused(!paused)}>{paused?<Play size={14}/>:<Pause size={14}/>}</button>}
        <button aria-label="读取当前可见文字" title="读取当前可见文字" disabled={disabled||inFlight||paused||display&&frame.phase!=='live'} onClick={read}><ScanText size={15}/><span>提取文字</span></button>
        <button aria-label="关闭专属浏览器" title="关闭专属浏览器" disabled={disabled||inFlight} onClick={close}><Power size={14}/></button>
      </>}
    </div>
  </>
}
