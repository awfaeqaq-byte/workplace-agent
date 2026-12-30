const channel={work:'nexus-runtime-changed',desktop:'nexus-desktop-tasks-changed',peer:'nexus-peers-changed',notices:'nexus-notices-changed',meeting:'nexus-meeting-changed'}
type Source=keyof typeof channel

// The event has no task content or identifiers. Read the current authorized
// projection on the existing channel only while a consumer is visible.
export function notifyTaskChange(source:Source){
  window.dispatchEvent(new Event(channel[source]))
}

export function onTaskChange(source:Source,refresh:()=>void,busy:()=>boolean=()=>false,invalidate?:()=>void){
  let timer:number|undefined
  const read=()=>{
    timer=undefined
    if(document.hidden)return
    // A read or a user-approved write may still be in flight. Coalesce the
    // burst into one later lookup instead of aborting or replaying it.
    if(busy())timer=window.setTimeout(read,250)
    else refresh()
  }
  const wake=()=>{
    invalidate?.()
    if(!document.hidden&&timer===undefined)timer=window.setTimeout(read,source==='notices'?550:150)
  }
  // Each subscriber rechecks its own permissions on becoming visible.
  // Don't run a second, previously queued check after the tab wakes up.
  const hide=()=>{
    if(document.hidden){clearTimeout(timer);timer=undefined}
  }
  window.addEventListener(channel[source],wake)
  document.addEventListener('visibilitychange',hide)
  return ()=>{
    clearTimeout(timer)
    window.removeEventListener(channel[source],wake)
    document.removeEventListener('visibilitychange',hide)
  }
}
