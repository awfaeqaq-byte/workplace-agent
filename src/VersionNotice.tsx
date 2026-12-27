import {useState} from 'react'
import {ChevronDown,Info} from 'lucide-react'
import './version-notice.css'

const loaded=import.meta.env.NEXUS_UI_BUILD as string|undefined
const identified=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)

// A build change must not reset the session, reload a page, or interrupt
// an existing leave confirmation for a meeting, recorder or editor.
export function VersionNotice({running}:{running?:string}){
  const [expanded,setExpanded]=useState(true)
  if(!identified(loaded)||!identified(running)||running===loaded)return null
  return <section className="nx-version-notice" aria-label="版本提醒">
    <Info aria-hidden="true" size={17}/>
    <div role="status">
      <strong title={'页面 '+loaded.slice(0,10)+' · 服务 '+running.slice(0,10)}>页面与本机服务版本不同</strong>
      <span id="nx-version-guidance" hidden={!expanded}>请先留存草稿，确认录音和任务已结束、已交还电脑，再手动刷新。</span>
    </div>
    <button type="button" aria-label={expanded?'收起版本提醒':'展开版本提醒'}
      aria-controls="nx-version-guidance" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded?'收起':'展开'}<ChevronDown aria-hidden="true" size={15}/>
    </button>
  </section>
}
