import {Children,forwardRef,useEffect,useId,useRef,useState,type ButtonHTMLAttributes,type ReactNode} from 'react'
import {Check,ChevronDown} from 'lucide-react'
import './nexus-select.css'

type Change={target:{value:string};currentTarget:{value:string}}
type OptionProps={value?:string|number;disabled?:boolean;children:ReactNode}
type Props=Omit<ButtonHTMLAttributes<HTMLButtonElement>,'children'|'onChange'|'value'> & {
  value?:string|number;onChange?:(event:Change)=>void;children:ReactNode;required?:boolean;autoComplete?:string
}

export function NexusOption(_props:OptionProps){return null}

export const NexusSelect=forwardRef<HTMLButtonElement,Props>(function NexusSelect({value,onChange,children,className='',disabled,required,id,title,style,...rest},ref){
  const uid=useId()
  const root=useRef<HTMLDivElement>(null)
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const [open,setOpen]=useState(false)
  const [closing,setClosing]=useState(false)
  const [active,setActive]=useState(-1)
  const [query,setQuery]=useState('')
  const options=Children.toArray(children).flatMap(child=>{
    if(!child||typeof child!=='object')return []
    const props=(child as {props?:OptionProps}).props
    if(!props)return []
    const label=Children.toArray(props.children).join('')
    return [{value:String(props.value??label),label,disabled:!!props.disabled}]
  })
  const visible=query?options.filter(option=>option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())):options
  const selected=options.find(option=>option.value===String(value??''))
  const selectId=id??'nx-select-'+uid
  const menuId=selectId+'-menu'
  function close(){
    if(!open)return
    clearTimeout(timer.current)
    setClosing(true)
    timer.current=setTimeout(()=>{setOpen(false);setClosing(false)},120)
  }
  function show(){
    if(disabled)return
    clearTimeout(timer.current)
    setClosing(false);setOpen(true)
    setActive(Math.max(0,options.findIndex(option=>option.value===String(value??''))))
  }
  function choose(index:number){
    const option=visible[index]
    if(!option||option.disabled)return
    onChange?.({target:{value:option.value},currentTarget:{value:option.value}})
    close()
  }
  function move(delta:number){
    if(!open){show();return}
    if(!visible.length)return
    setActive(current=>(current+delta+visible.length)%visible.length)
  }
  useEffect(()=>{
    if(!open)return
    const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))close()}
    document.addEventListener('pointerdown',outside)
    return ()=>document.removeEventListener('pointerdown',outside)
  },[open])
  useEffect(()=>{setActive(-1);setQuery('')},[value])
  useEffect(()=>{
    if(open&&active>=0)document.getElementById(menuId+'-option-'+active)?.scrollIntoView({block:'nearest'})
  },[active,open,menuId])
  useEffect(()=>()=>clearTimeout(timer.current),[])
  function onKeyDown(event:React.KeyboardEvent){
    if(event.key==='Escape'){event.preventDefault();close();return}
    if(event.key==='ArrowDown'){event.preventDefault();move(1)}
    else if(event.key==='ArrowUp'){event.preventDefault();move(-1)}
    else if(event.key==='Home'){event.preventDefault();setActive(0)}
    else if(event.key==='End'){event.preventDefault();setActive(visible.length-1)}
    else if(event.key==='Enter'||event.key===' '){
      event.preventDefault()
      if(open&&active>=0)choose(active)
      else if(open)close()
      else show()
    }
  }
  return <div className={'nx-select '+className} ref={root} style={style}>
    <input type="hidden" name={rest.name} value={value??''} required={required} tabIndex={-1} aria-hidden="true"/>
    <button {...rest} ref={ref} id={selectId} type="button" className="nx-select-trigger" disabled={disabled} title={title}
      role="combobox" data-value={value??''} aria-haspopup="listbox" aria-expanded={open} aria-required={required||undefined} aria-controls={open?menuId:undefined} aria-activedescendant={open&&active>=0?menuId+'-option-'+active:undefined}
      onClick={()=>open?close():show()} onKeyDown={onKeyDown}>
      <span>{selected?.label??String(value??'')}</span><ChevronDown size={15} aria-hidden="true"/>
    </button>
    {open&&<div className={'nx-select-menu'+(closing?' nx-select-closing':'')} id={menuId} role="listbox" aria-labelledby={selectId}>
      {options.length>8&&<div className="nx-select-filter"><input aria-label="筛选选项" placeholder="输入文字筛选" value={query} onChange={event=>{setQuery(event.target.value);setActive(0)}} onKeyDown={onKeyDown}/></div>}
      {visible.map((option,index)=><button type="button" role="option" key={option.value} id={menuId+'-option-'+index} tabIndex={-1}
        className="nx-select-option" aria-selected={option.value===String(value??'')} aria-disabled={option.disabled} data-active={index===active||undefined} data-value={option.value}
        onMouseEnter={()=>setActive(index)} onPointerDown={event=>event.preventDefault()} onClick={()=>choose(index)}>
        <span>{option.label}</span>{option.value===String(value??'')&&<Check size={14} aria-hidden="true"/>}
      </button>)}
      {!visible.length&&<p className="nx-select-empty">没有匹配的选项</p>}
    </div>}
  </div>
})
