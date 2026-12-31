import {workspaceFetch} from './workspace-intent.ts'
import {useRef,useState} from 'react'
import type {ReportRef,SavedFile} from '../shared/computer.ts'
import {redact} from '../shared/bridge.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './computer-report.css'

type Props={
  sessionRev:number
  limit:number
  current:string
  selected?:ReportRef
  use:(text:string,ref?:ReportRef)=>void
}
export const reportLabel=(ref:ReportRef)=>ref.name+' · 第 '+ref.line+' 行 · 版本 '+ref.version.slice(0,8)
export const bridgeLink=(ref:ReportRef)=>'#/bridge?report='+ref.version+'&line='+ref.line

// The source stays inside this role's browser. Only an explicit selection
// fills the editable field. The destination never receives these identifiers.
export function ComputerReport({sessionRev,limit,current,selected,use:fill}:Props){
  const panel=useRef<HTMLDetailsElement>(null)
  const serial=useRef(0)
  const [files,setFiles]=useState<SavedFile[]>()
  const [source,setSource]=useState<SavedFile>()
  const [rows,setRows]=useState<string[]>([])
  const [line,setLine]=useState(0)
  const [filter,setFilter]=useState('')
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(false)
  const [clip,setClip]=useState('')
  const [replace,setReplace]=useState('')
  function clear(){
    ++serial.current
    setSource(undefined);setRows([]);setLine(0);setFilter('');setError('');setClip('');setReplace('');setLoading(false)
  }
  async function load(file?:SavedFile,preferred=0){
    clear()
    const seq=serial.current
    setSource(file);setLoading(true)
    try{
      const res=await workspaceFetch('/v1/bridge/reports',{method:file?'POST':'GET',cache:'no-store',
        headers:{'x-session-revision':String(sessionRev),...(file?{'Content-Type':'application/json'}:{})},
        body:file?JSON.stringify({name:file.name,version:file.version}):undefined,signal:AbortSignal.timeout(8000)})
      const data=await res.json()
      if(seq!==serial.current)return
      if(!res.ok){setError(data.message||'请重新打开报告。');return}
      if(file){
        const lines:string[]=data.text.split(/\r\n?|\n/)
        setRows(lines)
        if(preferred>0&&lines[preferred-1]?.trim())setLine(preferred)
      }else{
        const options:SavedFile[]=data.files
        setFiles(options)
        const params=new URLSearchParams(location.hash.split('?')[1])
        const version=params.get('report')
        if(version){
          const match=options.find(f=>f.version===version)
          if(match)void load(match,Number(params.get('line')))
          else setError('原报告版本不可用，请选择当前版本。')
        }
      }
    }catch{if(serial.current===seq)setError('读取报告失败，请重试。')}
    finally{if(serial.current===seq)setLoading(false)}
  }
  const text=rows[line-1]||''
  const clean=redact(clip||text).replaceAll('\t','，')
  const acceptable=clean.length>0&&clean.length<=limit&&!/[<>]/.test(clean)
  const needle=filter.trim().toLowerCase()
  const matches:{line:number;label:string}[]=[]
  for(let i=0;i<rows.length&&matches.length<81;i++){
    if(rows[i].trim()&&(!needle||rows[i].toLowerCase().includes(needle)))
      matches.push({line:i+1,label:redact(rows[i].slice(0,180)).slice(0,82)})
  }
  const overwrite=current.trim()!==''&&current!==clean
  const change=()=>{setReplace('');setClip('')}
  return <div className="cr">
    {selected&&<div className="cr-source"><small>已绑定 {reportLabel(selected)}</small>
      <button type="button" className="text-button" onClick={()=>fill('')}>清除摘录和绑定</button>
    </div>}
    <details ref={panel} onToggle={e=>{
      if(e.currentTarget.open){setFiles(undefined);void load()}else{clear();setFiles(undefined)}
    }}>
      <summary>{selected?'重新选择报告片段':'从工作区选取报告片段'}</summary>
      <div className="cr-body">
        {loading&&<small>正在读取本人工作区…</small>}
        {error&&<div role="alert">{error}</div>}
        {files?.length===0?<small>当前没有持久文件。可在工作区保存分析结果，或从执行中心导出报告。</small>:files&&<>
          <NexusSelect aria-label="选择工作区报告" value={source?.version||''} onChange={e=>{
            const next=files.find(f=>f.version===e.target.value)
            if(next)void load(next);else clear()
          }}>
            <NexusOption value="">选择文件</NexusOption>
            {files.map(f=><NexusOption value={f.version} key={f.version}>{f.name}</NexusOption>)}
          </NexusSelect>
          {rows.length>0&&<>
            {(rows.length>16||needle)&&<input aria-label="筛选报告行" placeholder="输入关键词筛选行" value={filter}
              onChange={e=>{setFilter(e.target.value);setLine(0);change()}}/>}
            <NexusSelect aria-label="选择报告行" value={line} onChange={e=>{setLine(Number(e.target.value));change()}}>
              <NexusOption value={0}>选一行，查看将要填入的内容</NexusOption>
              {line>0&&!matches.slice(0,80).some(m=>m.line===line)&&<NexusOption value={line}>第 {line} 行</NexusOption>}
              {matches.slice(0,80).map(m=><NexusOption value={m.line} key={m.line}>{m.line} · {m.label}</NexusOption>)}
            </NexusSelect>
            {matches.length>80&&<small>显示前 80 个匹配行，可输入关键词缩小范围。</small>}
            {line>0&&source&&<>
              <small>本地原文，可拖选部分文字。未选中的行不会带入。</small>
              <textarea aria-label="报告原文，仅本机可见" rows={2} readOnly value={text} onSelect={e=>{
                const t=e.currentTarget
                setClip(text.slice(t.selectionStart,t.selectionEnd));setReplace('')
              }}/>
              <div className="cr-clip"><small>脱敏后将填入 · {clean.length}/{limit}</small><p>{clean}</p></div>
              <small>{acceptable?'请自行去除姓名和内部标识。填入后仍可编辑，提交需另行确认。':'请重新选取不含尖括号且符合字数的片段。'}</small>
              <button type="button" className="btn" disabled={!acceptable} onClick={()=>{
                if(overwrite&&replace!==current){setReplace(current);return}
                fill(clean,{name:source.name,version:source.version,line})
                if(panel.current)panel.current.open=false
              }}>{overwrite&&replace===current?'确认替换原内容':'填入所选片段'}</button>
            </>}
          </>}
        </>}
      </div>
    </details>
  </div>
}
