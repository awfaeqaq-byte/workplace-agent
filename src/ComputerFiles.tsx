import {useEffect,useMemo,useRef,useState} from 'react'
import {ArrowLeft,Download,FileText,FolderOpen,Play,Plus,Trash2,Upload} from 'lucide-react'
import {fileName,textFile,type WorkspaceState} from '../shared/workspace.ts'
import {maxText,comparisons,operations,type Recipe,type SavedFile} from '../shared/computer.ts'
import {readTable} from '../shared/computer-table.ts'
import {Confirm} from './ui.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './computer.css'

type FilePreview={file:SavedFile;text:string}
export type FileDraft={name:string;body:string;preview?:FilePreview}
type Props={
  s:WorkspaceState; enabled:boolean; ready:boolean
  draft?:FileDraft; setDraft:(draft?:FileDraft)=>void
  request:(route:string,body?:object,signal?:AbortSignal)=>Promise<Response>
  apply:(route:string,body:object)=>Promise<boolean>
  error:(message:string)=>void
}
const size=(bytes:number)=>bytes<1024?bytes+' B':Math.ceil(bytes/1024)+' KB'
const stem=(name:string)=>name.replace(/\.[^.]+$/,'').slice(0,40)
function base64(data:Uint8Array){
  let raw=''
  for(let i=0;i<data.length;i+=8192)raw+=String.fromCharCode(...data.subarray(i,i+8192))
  return btoa(raw)
}
export function ComputerFiles({s,enabled,ready,request,apply,error,draft,setDraft}:Props){
  const files=s.files as SavedFile[]
  const [reading,setReading]=useState(false)
  const [preview,setPreview]=useState(draft?.preview)
  const [confirm,setConfirm]=useState<'update'|'delete'>()
  const {name='',body=''}=draft??{}
  const [goal,setGoal]=useState('')
  const [showTable,setShowTable]=useState(false)
  const input=useRef<HTMLInputElement>(null)
  const controller=useRef(new AbortController())
  const blocked=!ready||reading
  const table=useMemo(()=>{
    if(!preview||!/\.(csv|tsv)$/i.test(preview.file.name))return
    try{return readTable(preview.text,/\.tsv$/i.test(preview.file.name)?'\t':',')}
    catch(e){return e instanceof Error?e.message:'表格解析失败'}
  },[preview])
  useEffect(()=>{
    const c=controller.current=new AbortController()
    return ()=>c.abort()
  },[])
  const stale=!!preview&&!files.some(f=>f.name===preview.file.name&&f.version===preview.file.version)
  useEffect(()=>{setConfirm(undefined)},[enabled,s.epoch,stale])
  const reset=()=>{setPreview(undefined);setDraft(undefined);setConfirm(undefined);setShowTable(false)}
  async function get(file:SavedFile,download=false){
    if(blocked)return
    setReading(true);error('')
    try{
      const query=new URLSearchParams({id:s.id,name:file.name,version:file.version})
      const response=await request('file?'+query,undefined,controller.current.signal)
      const blob=await response.blob()
      if(controller.current.signal.aborted)return
      if(download){
        const a=document.createElement('a')
        a.href=URL.createObjectURL(blob)
        a.download=file.name
        a.click()
        window.setTimeout(()=>URL.revokeObjectURL(a.href),2000)
      }else setPreview({file,text:await blob.text()})
    }catch(e){if(!controller.current.signal.aborted)error(e instanceof Error?e.message:'文件读取失败。')}
    finally{setReading(false)}
  }
  async function create(name:string,bytes:Uint8Array){
    if(!enabled||controller.current.signal.aborted)return false
    if(!fileName(name)||!textFile.test(name))return error('请使用简短的 TXT、MD、CSV、TSV、JSON 或 LOG 文件名。')
    if(!bytes.length||bytes.length>maxText)return error('文件必须非空，不能超过 400 KB。')
    if(files.some(f=>f.name.toLowerCase()===name.toLowerCase()))return error('已有同名文件，请更换名称后重试。')
    return apply('upload',{name,base64:base64(bytes)})
  }
  async function upload(file?:File){
    if(!file||!enabled)return
    if(file.size>maxText)return error('请选取不超过 400 KB 的文本文件。')
    try{await create(file.name,new Uint8Array(await file.arrayBuffer()))}
    catch{error('无法读取这个文件，请重新选择。')}
  }
  const manage=async(op:'update'|'delete')=>{
    setConfirm(undefined)
    if(!preview||!enabled||blocked||stale)return
    if(await apply('edit',{op,name:preview.file.name,version:preview.file.version,
      confirmed:true,...op==='update'?{text:body}:{}}))reset()
  }
  const header=(title:string)=><div className="cf-head">
    <button className="icon" aria-label="返回文件列表" title="返回文件列表" onClick={reset}><ArrowLeft size={16}/></button>
    <strong title={title}>{title}</strong>
    {preview&&<button className="btn" disabled={blocked} onClick={()=>void get(preview.file,true)}><Download size={14}/>下载</button>}
  </div>
  const ask=confirm&&enabled&&!stale&&<Confirm title={confirm==='delete'?'删除这个文件？':'用编辑后的内容更新文件？'}
    copy={preview?.file.name+' 的原始版本将被移除。需要保留时请先下载。'} close={()=>setConfirm(undefined)}
    ok={confirm==='delete'?'确认删除':'确认更新'} onConfirm={()=>void manage(confirm)}/>
  if(draft)return <div className="cf">
    {header(preview?.file.name||'新建文本文件')}
    {!preview&&<input placeholder="名称，例如 记录.md" aria-label="新文件名" disabled={!enabled} value={name} onChange={e=>setDraft({...draft,name:e.target.value})}/>}
    <textarea className="cf-editor" aria-label="编辑文件内容" disabled={!enabled} value={body} onChange={e=>setDraft({...draft,body:e.target.value})} spellCheck={false}/>
    <div className="cf-row">
      <span>{!enabled?'请先接管工作区':stale?'文件版本已变化，请重新打开':size(new TextEncoder().encode(body).length)+' / 400 KB'}</span>
      <button className="btn" onClick={()=>setDraft(undefined)}>取消</button>
      <button className="btn primary" disabled={!enabled||blocked||!!stale||!body||!preview&&!name.trim()||body===preview?.text}
        onClick={async()=>{if(preview)setConfirm('update');else if(await create(name.trim(),new TextEncoder().encode(body)))reset()}}>
        {preview?'更新文件':'保存文件'}</button>
    </div>{ask}
  </div>
  if(preview)return <div className="cf">
    {header(preview.file.name)}
    <div className="cf-row">
      <span>{stale?'版本已变化，请返回重读':!enabled?'接管后可编辑或删除':size(preview.file.size)}</span>
      <button className="btn" disabled={!enabled||blocked||stale} onClick={()=>setDraft({name:preview.file.name,body:preview.text,preview})}>编辑</button>
      <button className="icon" aria-label="删除文件" title="删除文件" disabled={!enabled||blocked||stale} onClick={()=>setConfirm('delete')}><Trash2 size={15}/></button>
    </div>
    {table&&typeof table!=='string'&&<button className="cf-switch" aria-expanded={showTable} onClick={()=>setShowTable(v=>!v)}>
      <strong>{showTable?'收起表格分析':'分析这张表'}</strong> {table.rows.length} 行 · {table.headers.length} 列
    </button>}
    {typeof table==='string'&&<small>{table}</small>}
    {showTable&&table&&typeof table!=='string'?<Builder headers={table.headers} file={preview.file.name} enabled={enabled}
      idle={s.state==='idle'&&!blocked&&!stale} save={async(name,text)=>!!await create(name,new TextEncoder().encode(text))}
      run={async(program,output)=>await apply('work',{program,output:output.trim()||undefined})}/>:
      <pre className="cf-content">{preview.text}</pre>}
    {ask}
  </div>
  return <div className="cf">
    <div className="cf-head">
      <strong>我的文件</strong>
      <input hidden type="file" ref={input} accept=".txt,.md,.json,.csv,.tsv,.log" onChange={e=>{void upload(e.target.files?.[0]);e.target.value=''}}/>
      <button className="btn" disabled={!enabled||blocked} onClick={()=>{reset();setDraft({name:'',body:''})}}><Plus size={14}/>新建</button>
      <button className="btn" disabled={!enabled||blocked} onClick={()=>input.current?.click()}><Upload size={14}/>导入文件</button>
    </div>
    <small>{!enabled?'接管后可导入和编辑。':''}本会话、本岗位可用，重启后保留。限 UTF-8 文本，每个 400 KB。</small>
    {files.length?<div className="ws-filelist">{files.map(file=><div key={file.version}>
      <button disabled={blocked} title={file.name} onClick={()=>void get(file)}>
        <FileText size={16}/><span>{file.name}</span><small>{size(file.size)}</small>
      </button>
      <button className="icon" disabled={blocked} aria-label={'下载 '+file.name} onClick={()=>void get(file,true)}><Download size={16}/></button>
    </div>)}</div>:<div className="cf-empty"><FolderOpen size={26}/><b>等待工作文件</b><small>支持 TXT、MD、JSON、CSV、TSV、LOG。打开表格可分组分析。</small></div>}
    <form className="cf-task" onSubmit={async e=>{e.preventDefault();if(await apply('work',{goal}))setGoal('')}}>
      <label>本机文件任务<input aria-label="本机文件任务" value={goal} maxLength={1200}
        placeholder="按产线统计 生产.csv 的停机分钟，保存为 汇总.csv" onChange={e=>setGoal(e.target.value)}/></label>
      <button className="btn primary" disabled={s.state!=='idle'||blocked||goal.trim().length<2}><Play size={13}/>执行</button>
      <small>{s.owner==='human'?'交还管家后可执行。':'可执行受限命令，或输入“运行 方案.json，保存为 结果.csv”。'}</small>
    </form>
  </div>
}

function Builder({headers,file,enabled,idle,save,run}:{
  headers:string[];file:string;enabled:boolean;idle:boolean
  save:(name:string,text:string)=>Promise<boolean>;run:(program:Recipe,output:string)=>Promise<boolean>
}){
  const [op,setOp]=useState<Recipe['operation']>('stats')
  const [column,setColumn]=useState(headers.at(-1)!)
  const [expression,setExpression]=useState('')
  const [groupBy,setGroup]=useState('')
  const [filter,setFilter]=useState('')
  const [value,setValue]=useState('')
  const [cmp,setCmp]=useState<keyof typeof comparisons>('eq')
  const [output,setOutput]=useState(stem(file)+'-统计.csv')
  const [name,setName]=useState(stem(file)+'-方案.json')
  const [saved,setSaved]=useState('')
  const program:Recipe={source:file,operation:op,groupBy:groupBy||undefined,
    where:filter?{column:filter,test:cmp,value}:undefined,
    ...op==='count'?{}:column?{column}:{expression}}
  const json=JSON.stringify(program,null,2)
  const valid=(!filter||value.trim())&&(op==='count'||column||expression.trim())
  const options=headers.map(h=><NexusOption key={h} value={h}>{h}</NexusOption>)
  return <div className="cf-builder">
    <label>分组<NexusSelect aria-label="分组" value={groupBy} onChange={e=>setGroup(e.target.value)}><NexusOption value="">全部记录</NexusOption>{options}</NexusSelect></label>
    <label>统计方式<NexusSelect value={op} onChange={e=>setOp(e.target.value as typeof op)}>{Object.entries(operations).map(([k,v])=>
      <NexusOption key={k} value={k}>{v}</NexusOption>)}</NexusSelect></label>
    {op!=='count'&&<label>数值列<NexusSelect value={column} onChange={e=>setColumn(e.target.value)}>{options}<NexusOption value="">自定义算式</NexusOption></NexusSelect></label>}
    <label>筛选列<NexusSelect value={filter} onChange={e=>setFilter(e.target.value)}><NexusOption value="">不筛选</NexusOption>{options}</NexusSelect></label>
    {op!=='count'&&!column&&<label className="cf-wide">算式<input placeholder="[单价] * [数量]" value={expression} onChange={e=>setExpression(e.target.value)}/></label>}
    {filter&&<><label>条件<NexusSelect value={cmp} onChange={e=>setCmp(e.target.value as typeof cmp)}>{Object.entries(comparisons).map(([k,v])=>
      <NexusOption key={k} value={k}>{v}</NexusOption>)}</NexusSelect></label><label>筛选值<input value={value} onChange={e=>setValue(e.target.value)}/></label></>}
    <div className="cf-task cf-wide">
      <label>导出 CSV，留空仅预览<input value={output} onChange={e=>setOutput(e.target.value)}/></label>
      <button className="btn primary" disabled={!valid||!idle||!!output.trim()&&!/\.csv$/i.test(output.trim())} onClick={()=>void run(program,output)}>运行分析</button>
      <small>交还管家后可运行。缺失或无法解析的数字会停止计算。</small>
    </div>
    <details className="cf-wide">
      <summary>查看并复用分析方案</summary>
      <pre className="cf-content">{json}</pre>
      <div className="cf-task">
        <label>保存方案到本目录<input value={name} onChange={e=>setName(e.target.value)}/></label>
        <button className="btn" disabled={!enabled||!valid||!/\.json$/i.test(name.trim())} onClick={async()=>{if(await save(name.trim(),json))setSaved(name)}}>保存方案</button>
        <small>{saved?'终端输入 run "'+saved+'" 可重新计算。':'接管后可保存。方案记录本岗位的源文件名和计算方式。'}</small>
      </div>
    </details>
  </div>
}
