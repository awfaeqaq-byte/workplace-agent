import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpLeft, ChevronRight, CornerDownLeft, History, LoaderCircle, Search, X } from 'lucide-react'
import type { Actor } from '../shared/flows.ts'
import { matchingJumps, overviewJumps, readOverview, type Jump } from './overview.ts'

type Props = {
  pages:Jump[]
  actor:Actor
  revision:number
  close:(reason?:'revisit')=>void
}
const keyOf = (v:Jump) => JSON.stringify([v.href,v.title])

// The search string never becomes a URL, a server parameter or a persistent
// history item. Only the current session's read-only overview may feed results.
export function QuickFind({pages,actor,revision,close}:Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const list = useId()
  const canRead = actor!=='guest' && actor!=='status'
  const [query,search] = useState('')
  const [items,receive] = useState<Jump[]>([])
  const [state,update] = useState<'loading'|'ready'|'failed'>(canRead?'loading':'ready')
  const [chosen,choose] = useState('')
  const hits = useMemo(()=>matchingJumps(query,pages,items),[query,pages,items])
  const selected = Math.max(0,hits.findIndex(v=>keyOf(v)===chosen))
  const selection = hits[selected]
  const go = (hit:Jump)=>{
    if((location.hash||'#/today')===hit.href)return close('revisit')
    close()
    location.hash=hit.href
  }

  useLayoutEffect(()=>{
    const dialog=ref.current!
    const before=document.body.style.overflow
    dialog.showModal()
    document.body.style.overflow='hidden'
    field.current?.focus()
    return ()=>{ dialog.close(); document.body.style.overflow=before }
  },[])
  useEffect(()=>{
    if(!canRead)return
    const ctrl=new AbortController()
    let reading=false
    const refresh=async()=>{
      if(reading || document.hidden)return
      reading=true
      try{
        const data=await readOverview(actor,revision,ctrl.signal)
        if(ctrl.signal.aborted)return
        receive(overviewJumps(data))
        update('ready')
      }catch{
        if(!ctrl.signal.aborted){receive([]);update('failed')}
      }finally{reading=false}
    }
    void refresh()
    const timer=setInterval(refresh,12000)
    return ()=>{clearInterval(timer);ctrl.abort()}
  },[actor,revision,canRead])
  useEffect(()=>{
    const hide=()=>{if(document.hidden)close()}
    document.addEventListener('visibilitychange',hide)
    return ()=>document.removeEventListener('visibilitychange',hide)
  },[close])
  useLayoutEffect(()=>{
    if(chosen)document.getElementById(list+'-'+selected)?.scrollIntoView({block:'nearest'})
    else document.getElementById(list)?.scrollTo({top:0})
  },[chosen,selected,list,query])

  return <dialog ref={ref} className="nx-palette" aria-label="查找工作台"
    onCancel={e=>{e.preventDefault();close()}}
    onClick={e=>{
      if(e.target!==e.currentTarget)return
      const b=e.currentTarget.getBoundingClientRect()
      if(e.clientX<b.left || e.clientX>b.right || e.clientY<b.top || e.clientY>b.bottom)close()
    }}>
    <div className="nx-palette-entry">
      <Search size={21}/>
      <input ref={field} type="text" role="combobox" autoComplete="off" spellCheck={false}
        aria-label="搜索功能与近期事项" aria-controls={list} aria-expanded="true"
        aria-activedescendant={selection?list+'-'+selected:undefined} aria-autocomplete="list"
        placeholder={canRead?'搜功能、调查或近期事项':'搜索功能'} maxLength={160} value={query}
        onChange={e=>{search(e.target.value);choose('')}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing||!hits.length)return
          if(e.key==='ArrowDown'||e.key==='ArrowUp'){
            e.preventDefault()
            const i=(selected+(e.key==='ArrowDown'?1:-1)+hits.length)%hits.length
            choose(keyOf(hits[i]))
          }else if(e.key==='Enter'&&selection){
            e.preventDefault()
            go(selection)
          }
        }}/>
      <button type="button" className="icon" aria-label="关闭搜索" onClick={()=>close()}><X size={18}/></button>
    </div>
    <div className="nx-palette-caption" role="status">
      {state==='loading'?<><LoaderCircle className="spin" size={14}/>正在读取当前岗位的事项</>:
       state==='failed'?'暂时无法读取事项，仍可查找功能':query.trim()?('找到 '+hits.length+' 个结果'):
       items.length?'近期事项和常用功能':'常用功能'}
    </div>
    <div role="listbox" aria-label="搜索结果" id={list} className="nx-palette-list">
      {hits.map((item,i)=>{
        const Icon = item.kind?History:ArrowUpLeft
        return <div role="option" key={keyOf(item)} id={list+'-'+i} aria-selected={i===selected}
          onMouseDown={e=>e.preventDefault()} onClick={()=>go(item)}>
          <Icon size={17}/><span><strong>{item.title}</strong><small>{item.note}</small></span>
          {i===selected?<CornerDownLeft size={16}/>:<ChevronRight size={15}/>}
        </div>
      })}
    </div>
    {!hits.length&&state!=='loading'&&<div className="nx-palette-empty">
      <strong>没有找到匹配项</strong>
      <p>试试更短的关键词。这里不检索原始文件或聊天正文。</p>
    </div>}
    <footer><span>仅在本页匹配</span><span><kbd>↑</kbd><kbd>↓</kbd> 选择　<kbd>Enter</kbd> 打开　<kbd>Esc</kbd> 关闭</span></footer>
  </dialog>
}
