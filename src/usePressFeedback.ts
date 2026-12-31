import {useEffect} from 'react'

export function usePressFeedback(){
  useEffect(()=>{
    const pressed=new Map<number,{button:HTMLButtonElement;cancelled:boolean}>()
    const release=(id:number)=>{
      const entry=pressed.get(id)
      if(!entry)return
      entry.button.classList.remove('nx-pressing','touch-active','nx-press-cancelled')
      pressed.delete(id)
    }
    const releaseAll=()=>{
      for(const id of pressed.keys())release(id)
    }
    const down=(event:PointerEvent)=>{
      if(!event.isPrimary||event.button!==0)return
      const button=event.target instanceof Element?event.target.closest<HTMLButtonElement>('button'):null
      if(!button||button.disabled||button.getAttribute('aria-disabled')==='true'||button.classList.contains('curtain')||button.closest('[inert]'))return
      pressed.set(event.pointerId,{button,cancelled:false})
      button.classList.remove('nx-press-cancelled')
      button.classList.add('nx-pressing')
      if(event.pointerType==='touch')button.classList.add('touch-active')
    }
    const move=(event:PointerEvent)=>{
      const entry=pressed.get(event.pointerId)
      if(!entry||entry.cancelled)return
      const hit=document.elementFromPoint(event.clientX,event.clientY)
      if(hit===entry.button||hit&&entry.button.contains(hit))return
      entry.cancelled=true
      entry.button.classList.remove('nx-pressing','touch-active')
      entry.button.classList.add('nx-press-cancelled')
    }
    const up=(event:PointerEvent)=>release(event.pointerId)
    document.addEventListener('pointerdown',down,true)
    document.addEventListener('pointermove',move,true)
    document.addEventListener('pointerup',up,true)
    document.addEventListener('pointercancel',up,true)
    window.addEventListener('blur',releaseAll)
    return ()=>{
      document.removeEventListener('pointerdown',down,true)
      document.removeEventListener('pointermove',move,true)
      document.removeEventListener('pointerup',up,true)
      document.removeEventListener('pointercancel',up,true)
      window.removeEventListener('blur',releaseAll)
      releaseAll()
    }
  },[])
}
