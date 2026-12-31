import {useCallback,useEffect,useRef,useState} from 'react'
import {FileSpreadsheet,FileText,FolderOpen,LockKeyhole,RefreshCw,SquareArrowOutUpRight} from 'lucide-react'
import type {SavedFile} from '../shared/computer.ts'
import type {LiveInput,LiveJob} from '../shared/live.ts'
import {textFile} from '../shared/workspace.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './live-work-source.css'

export type SourceMode='notes'|'workspace'|'feed'
type Reference=NonNullable<LiveInput['workFile']>
type Catalog={loading:boolean;files:SavedFile[];error?:string;notice?:string;selected?:SavedFile}
const initial:Catalog={loading:false,files:[]}
const allowed=(file:SavedFile)=>file&&typeof file.name==='string'&&textFile.test(file.name)
  &&typeof file.version==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(file.version)
  &&Number.isSafeInteger(file.size)&&file.size>0
const size=(bytes:number)=>bytes>=1024?(bytes/1024).toFixed(1)+' KB':bytes+' B'

// Only the chosen source opens this directory. Never read file bodies into
// the form. A label alone does not identify a file, even after deletion.
export function useWorkSource(active:boolean,sessionRev:number,scope:object,original?:Pick<Reference,'name'|'version'>){
  const [catalog,show]=useState<Catalog>(initial)
  const [owner]=useState(workspaceOwner)
  const [permission,authorize]=useState<{name:string;version:string;scope:object}>()
  const [revision,reload]=useState(0)
  const originalFile=useRef(original)
  const refresh=useCallback(()=>reload(n=>n+1),[])
  const select=(version:string)=>{
    authorize(undefined)
    show(c=>({...c,notice:undefined,selected:c.files.find(f=>f.version===version)}))
  }
  useEffect(()=>{
    if(!active){
      originalFile.current=undefined
      authorize(undefined)
      show(initial)
      return
    }
    if(workspaceOwner()!==owner)return
    const controller=new AbortController()
    const live=()=>!controller.signal.aborted&&workspaceOwner()===owner
    show(old=>({...old,loading:true,error:undefined}))
    async function load(){
      try{
        const response=await workspaceFetch('/v1/live/work-files',{cache:'no-store',redirect:'error',
          headers:{'x-session-revision':String(sessionRev)},signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])})
        if(!live())return
        if(!response.ok)throw Error()
        const payload:{files:SavedFile[]}=await response.json()
        if(!live())return
        if(!Array.isArray(payload.files)||!payload.files.every(allowed))throw Error()
        const files=payload.files.map(({name,version,size})=>({name,version,size}))
        if(new Set(files.map(file=>file.version)).size!==files.length)throw Error()
        const prior=originalFile.current
        originalFile.current=undefined
        show(old=>{
          const wanted=old.selected??prior
          const selected=wanted&&files.find(f=>f.name===wanted.name&&f.version===wanted.version)
          const notice=wanted&&!selected?'原文件版本已变化或不可用。请重新选择文件并确认授权。':old.notice
          return {loading:false,files,selected,notice}
        })
      }catch{
        if(!live())return
        authorize(undefined)
        show({...initial,error:'无法核对本岗位的文件清单。请确认工作区连接和岗位权限后重试。'})
      }
    }
    void load()
    const visible=()=>{if(!document.hidden)refresh()}
    document.addEventListener('visibilitychange',visible)
    return ()=>{controller.abort();document.removeEventListener('visibilitychange',visible)}
  },[active,owner,sessionRev,revision,refresh])
  const selected=active?catalog.selected:undefined
  const ready=!!selected&&!catalog.loading&&!catalog.error&&workspaceOwner()===owner
  const confirmed=!!selected&&permission?.scope===scope&&permission.name===selected.name&&permission.version===selected.version
  const confirm=(value:boolean)=>authorize(value&&selected&&ready?{name:selected.name,version:selected.version,scope}:undefined)
  const grant:Reference|undefined=ready&&confirmed?{name:selected.name,version:selected.version,confirmed:true}:undefined
  return {catalog,selected,ready,grant,confirmed,confirm,refresh,select}
}
type WorkSource=ReturnType<typeof useWorkSource>

export function SourceChoices({mode,pick,locked}:{mode:SourceMode;pick:(mode:SourceMode)=>void;locked:boolean}){
  return <div className="lws-modes" role="group" aria-label="内部资料来源">
    <button type="button" aria-pressed={mode==='notes'} disabled={locked} onClick={()=>pick('notes')}>
      <FileText size={15}/>本次导入
    </button>
    <button type="button" aria-pressed={mode==='workspace'} onClick={()=>pick('workspace')}>
      <FolderOpen size={16}/>工作区文件
    </button>
    <label title="持续读取本机专属 CSV">
      <input type="checkbox" aria-label="持续读取本机文件" disabled={locked} checked={mode==='feed'}
        onChange={e=>pick(e.target.checked?'feed':'notes')}/>
      <FileSpreadsheet size={15}/>专属 CSV
    </label>
  </div>
}

export function WorkSourcePicker({work,lost,onPick}:{work:WorkSource;lost:boolean;onPick:()=>void}){
  const {loading,files,error,notice}=work.catalog
  const file=work.selected
  const empty=!loading&&!files.length&&!error
  return <section className="lws-picker" aria-label="选择工作文件">
    {lost&&<p className="live-warning">上次授权已失效。请重新选择文件，保存授权后再恢复跟进。</p>}
    <div className="lws-row">
      <NexusSelect id="lv-work-file" aria-label="工作区文件" value={file?.version??''} disabled={loading||!files.length}
        onChange={e=>{work.select(e.target.value);onPick()}}>
        <NexusOption value="">{loading?'正在核对文件…':error?'未取得文件清单':files.length?'选择一份工作文件':'暂无工作文件'}</NexusOption>
        {files.map(f=><NexusOption key={f.version} value={f.version}>{f.name}</NexusOption>)}
      </NexusSelect>
      <button type="button" className="text-button" disabled={loading} onClick={work.refresh}>
        <RefreshCw size={14} className={loading?'spin':''}/>刷新清单
      </button>
    </div>
    {error?<p className="live-error" role="alert">{error}</p>:notice&&<p className="live-warning" role="status">{notice}</p>}
    <div className="live-fine lws-line">
      <span>{file?<>{size(file.size)} · 版本 <WorkVersion value={file.version}/></>:empty?'在新标签页保存文件，回到本页刷新清单并选择。':'仅显示本岗位的文件名、大小与版本。'}</span>
      {!loading&&!error&&<a className="text-button" href={empty?'#/studio?newFile=1':'#/studio'} target="_blank" rel="noopener noreferrer">
        {empty?'在执行中心新建工作文件':'打开执行中心'}<SquareArrowOutUpRight size={13}/>
      </a>}
    </div>
    <small>支持 UTF-8 的 TXT、MD、CSV、TSV、JSON 和 LOG，最多 30,000 字。含访问凭据等受限内容无法使用。</small>
  </section>
}

export function WorkSourceConsent({work,disabled,online}:{work:WorkSource;disabled:boolean;online:boolean}){
  return <label className="lws-consent">
    <input type="checkbox" checked={work.confirmed} disabled={disabled||!work.ready} onChange={e=>work.confirm(e.target.checked)}/>
    <span>允许本职责持续只读所选文件及其后续更新{online?'，并按上方范围联网':''}
      <small>不读取其他文件。同名重建须重新授权。</small>
      <small>本岗最近 10 轮报告会保留核对过的正文或摘录。删除原文件不会清除历史报告。</small>
    </span>
  </label>
}

export function WorkVersion({value}:{value:string}){
  return <code className="lws-version" title={value}>{value.slice(0,8)}</code>
}
export function WorkSourceCard({job}:{job:LiveJob}){
  const stopped=job.status==='revoked',paused=job.status==='paused'
  const file=job.workFile
  return <section className="panel lws-card" aria-label="工作文件读取范围">
    <h2><FolderOpen size={18} className="live-panel-icon"/>工作区文件</h2>
    {file&&<div><strong>{file.name}</strong><small>授权时版本 <WorkVersion value={file.version}/></small></div>}
    <p>{stopped?'已停止读取。工作区原文件仍由你保留。':job.bindingLost?'原授权已失效。即使新文件同名，也要重新选择并确认。':
      paused?'已暂停读取。恢复跟进后会核对文件的最新版本。':job.onFileChange?'文件更新时提前复查，仍保留定时检查。':'每轮读取最新版本。也可以点「立即复查」。'}</p>
    {!stopped&&<small><LockKeyhole size={13}/>只读本文件 · 不修改原件</small>}
  </section>
}
