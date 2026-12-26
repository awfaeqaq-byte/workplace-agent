import {workspaceFetch} from './workspace-intent.ts'
import {useEffect,useState} from 'react'

type Stamp={id:string;at:string}
const prefix='nx.live.read.'
export function unread({id,at}:Stamp){
  try{return localStorage.getItem(prefix+id)!==at}catch{return true}
}
export const badgeChanged=()=>window.dispatchEvent(new Event('live-badges'))
export function acknowledge({id,at}:Stamp){
  try{localStorage.setItem(prefix+id,at)}catch{}
  badgeChanged()
}
export function useBadges(revision?:number){
  const [n,set]=useState(0)
  useEffect(()=>{
    set(0)
    if(!revision)return
    const ctrl=new AbortController()
    let seq=0
    const refresh=async()=>{
      if(document.hidden)return
      const run=++seq
      try{
        const r=await workspaceFetch('/v1/live/badges',{signal:ctrl.signal,cache:'no-store',headers:{'x-session-revision':String(revision)}})
        const stamps:Stamp[]=r.ok?await r.json():[]
        if(!ctrl.signal.aborted&&run===seq)set(stamps.filter(unread).length)
      }catch{}
    }
    void refresh()
    const timer=setInterval(refresh,15000)
    window.addEventListener('live-badges',refresh)
    window.addEventListener('storage',refresh)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      ctrl.abort()
      clearInterval(timer)
      window.removeEventListener('live-badges',refresh)
      window.removeEventListener('storage',refresh)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[revision])
  return n
}
