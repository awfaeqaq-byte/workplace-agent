import {useEffect,useRef,useState,type RefObject} from 'react'
import {Mic,Square} from 'lucide-react'
import {speechEngine,type Speech} from './speech-engine.ts'
import {workspaceOwner} from './workspace-intent.ts'
import {Confirm} from './ui.tsx'

// One utterance edits the current draft only. Never auto-send a transcript.
export function ChatDictation({input,update}:{input:RefObject<HTMLTextAreaElement|null>;update:(text:string)=>void}){
  const current=useRef<Speech|undefined>(undefined)
  const [owner]=useState(workspaceOwner)
  const [confirm,show]=useState(false)
  const [listening,setListening]=useState(false)
  const [error,warn]=useState('')
  const engine=speechEngine()
  function stop(){
    const recorder=current.current
    current.current=undefined
    recorder?.abort()
    setListening(false)
  }
  useEffect(()=>{
    const hidden=()=>{if(document.hidden)stop()}
    document.addEventListener('visibilitychange',hidden)
    return ()=>{
      document.removeEventListener('visibilitychange',hidden)
      const recorder=current.current
      current.current=undefined
      recorder?.abort()
    }
  },[])
  if(!engine)return null
  function start(){
    show(false)
    const Engine=speechEngine()
    if(!Engine||document.hidden||current.current||owner!==workspaceOwner())return
    warn('')
    try{
      const recorder=current.current=new Engine()
      recorder.lang='zh-CN'
      recorder.continuous=false
      recorder.interimResults=false
      recorder.onresult=event=>{
        if(current.current!==recorder||owner!==workspaceOwner()||document.hidden)return
        const result=event.results[event.resultIndex]
        if(!result?.isFinal||!input.current)return
        const value=result[0].transcript.trim()
        stop()
        if(value)update(input.current.value+value)
        input.current.focus()
      }
      recorder.onerror=()=>{
        if(current.current!==recorder)return
        stop()
        warn('听写中断，请检查麦克风权限或改用文字。')
      }
      recorder.onend=()=>{
        if(current.current===recorder){current.current=undefined;setListening(false)}
      }
      recorder.start()
      setListening(true)
    }catch{stop();warn('无法开始听写，请改用文字。')}
  }
  return <>
    {error&&<button type="button" className="nx-voice-issue" onClick={()=>warn('')}>{error} ×</button>}
    <button type="button" className="nx-voice" aria-label={listening?'停止听写':'语音输入'} title={listening?'停止听写':'语音输入'}
      aria-pressed={listening} onClick={listening?stop:()=>show(true)}>
      {listening?<><Square size={13} fill="currentColor"/>听写中</>:<Mic size={18}/>}
    </button>
    {confirm&&<Confirm title="使用语音输入？" copy="浏览器会使用麦克风，可能将音频发给它的语音识别服务商。识别出的文字会追加到草稿，等你确认后再发送。"
      ok="开始听写" close={()=>show(false)} onConfirm={start}/>}
  </>
}
