import {lazy,Suspense,useLayoutEffect,useMemo,useRef,useState,type DragEvent} from 'react'
import {Confirm,Overlay} from './ui.tsx'
import {workspaceOwner} from './workspace-intent.ts'
import './draft-files.css'

const Workbook=lazy(()=>import('./WorkbookImport.tsx').catch(()=>({
  default:({onClose}:{onClose:()=>void})=><Overlay title="工作表预览不可用" close={onClose}>
    <p role="alert">预览组件未能加载，原稿已保留。请检查工作区连接，或另存为 UTF-8 CSV 后导入。</p>
  </Overlay>
})))
export const draftFileTypes='.csv,.tsv,.txt,.log,.md,.json,.xlsx'

type Options={
  form:'live'|'studio'; scope:object; text:string; locked:boolean
  apply:(text:string)=>void; warn:(message:string)=>void
}
type Checkpoint={scope:object;text:string;locked:boolean}
type Replacement={text:string;original:Checkpoint}

// Only this form and the current authenticated workspace may consume a file.
// A later edit, new selection, route change or remount invalidates a pending read.
export function useDraftFiles({form,scope,text,locked,apply,warn}:Options){
  const [owner]=useState(workspaceOwner)
  const [reading,read]=useState(false)
  const [hover,over]=useState(false)
  const [replacement,replace]=useState<Replacement>()
  const [book,open]=useState<{file:File;original:Checkpoint}>()
  const checkpoint=useMemo(()=>({scope,text,locked}),[scope,text,locked])
  const latest=useRef(checkpoint)
  useLayoutEffect(()=>{latest.current=checkpoint},[checkpoint])
  const version=useRef(0)
  useLayoutEffect(()=>()=>{version.current++},[])
  const live=form==='live'
  const active=(id:number)=>id===version.current&&workspaceOwner()===owner

  function valid(original:Checkpoint){
    if(workspaceOwner()!==owner)return false
    if(original!==latest.current||original.locked){
      warn('草稿或资料来源已修改，已保留新输入。若仍需导入，请重新选择文件。')
      return false
    }
    return true
  }
  function propose(original:Checkpoint,value:string){
    if(!valid(original))return
    if(original.text&&value!==original.text)replace({text:value,original})
    else apply(value)
  }
  async function select(file?:File){
    if(!file||locked||replacement||book||workspaceOwner()!==owner)return
    const id=++version.current
    read(true)
    warn('')
    try{
      if(/\.xlsx$/i.test(file.name)){
        open({file,original:checkpoint})
        return
      }
      if(/\.(?:xls|xlsb|xlsm)$/i.test(file.name))
        throw Error('无法读取此工作簿格式。请将需要的工作表另存为普通 .xlsx 或 UTF-8 CSV。')
      if(!/\.(?:csv|json|tsv|txt|log|md)$/i.test(file.name))
        throw Error('请选择 XLSX、CSV、TSV、JSON、TXT、MD 或 LOG 文件。')
      if(file.size>(live?128000:400000))throw Error(live?'文件过大，请先截取 30,000 字以内的文本。':'请上传 400 KB 以内的纯文本。')
      const value=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).replace(/\r\n?/g,'\n')
      if(!active(id))return
      if(value.length>(live?30000:100000))throw Error(live?'文件内容超过 30,000 字，请截取后再导入。':'资料超过十万字，请先截取需要的部分。')
      if(!value.trim()||value.includes('\0'))throw Error('文件没有可用文字，已保留原资料。')
      propose(checkpoint,value)
    }catch(e){
      if(active(id))warn(e instanceof TypeError?'请先将文件转为 UTF-8 编码。':e instanceof Error?e.message:'文件未能读完，请重新选择文件。')
    }finally{if(active(id))read(false)}
  }
  const drop={
    'data-file-drop':!locked&&hover?'ready':undefined,
    onDragOver(event:DragEvent<HTMLTextAreaElement>){
      if(!event.dataTransfer.types.includes('Files'))return
      event.preventDefault()
      event.dataTransfer.dropEffect=locked?'none':'copy'
      if(!hover&&!locked)over(true)
    },
    onDragLeave(){over(false)},
    onDrop(event:DragEvent<HTMLTextAreaElement>){
      over(false)
      const files=event.dataTransfer.files
      if(!files.length&&!event.dataTransfer.types.includes('Files'))return
      event.preventDefault()
      if(locked||book||replacement||workspaceOwner()!==owner)return
      if(files.length!==1){
        version.current++
        read(false)
        warn('每次只能导入一份文件。请分别选择，原有输入已保留。')
        return
      }
      void select(files[0])
    }
  }
  const close=()=>open(undefined)
  const dialog=book?<Suspense fallback={<Overlay title="选择工作表" close={close}><p role="status">正在打开预览…</p></Overlay>}>
    <Workbook file={book.file} onClose={close} onApply={value=>{
      // Only transfer the selected cells, never the file or its sheet name.
      close()
      propose(book.original,value)
    }}/>
  </Suspense>:replacement&&<Confirm title="替换本次资料？"
    copy={'当前输入包含 '+replacement.original.text.length+' 个字符，新资料包含 '+replacement.text.length+' 个字符。替换只修改草稿，不会提交或改动原文件。'}
    ok="确认替换" close={()=>replace(undefined)} onConfirm={()=>{
      if(valid(replacement.original))apply(replacement.text)
      replace(undefined)
    }}/>
  return {select,reading,blocked:reading||!!book||!!replacement,dialog,drop}
}
