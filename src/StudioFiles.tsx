import {workspaceFetch} from './workspace-intent.ts'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {FilePlus2,Pencil,Trash2} from 'lucide-react'
import type {StudioState} from '../shared/kernel.ts'
import {Overlay} from './ui.tsx'
type FileRef=StudioState['files'][number]
type Props={state:StudioState;rev:number;text:string;file?:FileRef;use:(f?:FileRef)=>Promise<void>}
export function StudioFiles({state,rev,file,text,use}:Props){
  // The Live shortcut opens a blank form once. No name, content or grant
  // crosses tabs. Consume the flag before a refresh or identity change.
  const [shortcut,setShortcut]=useState(()=>location.hash==='#/studio?newFile=1'&&!file)
  const [mode,setMode]=useState<'new'|'edit'|'remove'|undefined>(shortcut?'new':undefined)
  useLayoutEffect(()=>{
    if(location.hash==='#/studio?newFile=1')history.replaceState(history.state,'','#/studio')
  },[])
  const [draft,setDraft]=useState('')
  const tooLong=shortcut&&draft.trim().length>30000
  const [name,setName]=useState('')
  const [error,warn]=useState('')
  const [pending,busy]=useState(false)
  const [confirmed,confirm]=useState(false)
  const ctrl=useRef<AbortController|undefined>(undefined)
  const source=useRef<FileRef|undefined>(undefined)
  useEffect(()=>()=>ctrl.current?.abort(),[])
  const execute=async(op:'read'|'new'|'edit'|'remove')=>{
    const request=ctrl.current=new AbortController()
    busy(true);warn('')
    try{
      const ref=source.current
      const payload=op==='new'?{op,name,text:draft}:{
        op,name:ref!.name,version:ref!.version,...(op==='read'?{}:{confirmed}),...(op==='edit'?{text:draft}:{})
      }
      const r=await workspaceFetch('/v1/studio/files',{method:'POST',headers:{'x-session-revision':String(rev),'content-type':'application/json'},
        body:JSON.stringify(payload),cache:'no-store',signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)])})
      const answer=await r.json()
      if(request.signal.aborted)return
      if(!r.ok)throw Error(answer.message||'请核对文件版本和资料范围。')
      if(op==='read')setDraft(answer.text)
      else{await use(answer.file);setMode(undefined)}
    }catch(e){
      if(!request.signal.aborted)warn(e instanceof TypeError||e instanceof DOMException?'连接中断，请刷新后核对文件版本。':(e as Error).message)
    }finally{if(!request.signal.aborted)busy(false)}
  }
  const start=(next:'new'|'edit'|'remove')=>{
    setShortcut(false);setMode(next);warn('');confirm(false);source.current=file
    setName(file?.name??'')
    setDraft(next==='new'?text:'')
    if(next==='edit')void execute('read')
  }
  const scheduled=state.watches.filter(w=>w.next&&w.name===name).length
  return <div className="st-file-actions">
    {file?<><button type="button" className="st-link" onClick={()=>start('edit')}><Pencil size={14}/>查看与更新</button>
      <button type="button" className="st-link st-danger" onClick={()=>start('remove')}><Trash2 size={14}/>移除文件</button></>:
      <button type="button" className="st-link" onClick={()=>start('new')}><FilePlus2 size={14}/>{text?'把本次资料存为工作文件':'新建工作文件'}</button>}
    {mode&&<Overlay title={mode==='edit'?'更新工作文件':mode==='remove'?'移除工作文件':'保存到管家电脑'} close={()=>{if(!pending)setMode(undefined)}} wide={mode!=='remove'}>
      <div className="st-consent">
        {mode==='new'?<label>文件名（含扩展名）<input value={name} maxLength={110} placeholder="本周生产.csv" onChange={e=>setName(e.target.value)}/></label>:<strong>{name}</strong>}
        {mode!=='remove'&&<label>内容<textarea aria-label="工作文件内容" rows={shortcut?5:10} value={draft} disabled={pending} maxLength={100000} aria-invalid={tooLong} onChange={e=>{setDraft(e.target.value);confirm(false)}}/></label>}
        <p>{shortcut?'本岗位的已授权设备可读。主动调查最多 30,000 字，保存后回原页面选择并授权。':
          mode==='new'?'本岗位的已授权设备可以读取此文件。支持 CSV、TSV、JSON、TXT、MD 和 LOG，可保存十万字。':
          '旧版报告和待办的预览将失效。'+(scheduled?scheduled+' 项持续复算'+(mode==='edit'?'会自动处理新版。':'会暂停。'):'')}</p>
        {tooLong&&<div role="alert" className="st-issue">已超出 {String(draft.trim().length-30000)} 字，请缩短后保存。</div>}
        {mode!=='new'&&<label className="st-check"><input type="checkbox" checked={confirmed} onChange={e=>confirm(e.target.checked)}/>
          {mode==='edit'?'确认将当前文件更新为以上内容':'确认删除这个版本的文件'}</label>}
        {error&&<div role="alert" className="st-issue">{error}</div>}
        <div className="actions-row end"><button type="button" className="btn" disabled={pending} onClick={()=>setMode(undefined)}>取消</button>
          <button type="button" className="btn primary" disabled={pending||tooLong||!name.trim()||mode!=='new'&&!confirmed||mode!=='remove'&&!draft.trim()}
            onClick={()=>void execute(mode)}>{mode==='new'?'保存并选择':mode==='edit'?'保存新版本':'确认删除'}</button>
        </div>
      </div>
    </Overlay>}
  </div>
}
