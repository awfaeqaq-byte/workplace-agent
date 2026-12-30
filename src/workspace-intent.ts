// A one-hop draft belongs to this authenticated browser session only. Actor
// names and revision numbers can coincide after a cookie or device change.
let owner:{key:string;scope:string;expired:boolean}={key:'',scope:'',expired:false}
export function bindWorkspace(key:string,scope='') {
  if (owner.key!==key||owner.scope!==scope||owner.expired) owner={key,scope,expired:false}
}
export function invalidateWorkspace() {
  owner={key:'',scope:'',expired:true}
}

function staleResponse(){
  return Response.json({message:'工作区已切换，请核对当前身份。'},{status:409})
}

// Do not patch global fetch or send the workspace label to an external host.
// The session bootstrap intentionally reads the current cookie without a label.
export async function workspaceFetch(path:string,init:RequestInit={}):Promise<Response>{
  if(!path.startsWith('/v1/'))throw Error('工作区请求只能访问本机服务。')
  if(path==='/v1/session')return fetch(path,init)
  const active=owner
  if(active.expired)return staleResponse()
  if(active.scope){
    const headers=new Headers(init.headers)
    headers.set('x-workspace-scope',active.scope)
    init={...init,headers,redirect:'error'}
  }
  const response=await fetch(path,init)
  if(active!==owner){
    void response.body?.cancel().catch(()=>{})
    return staleResponse()
  }
  if(active.scope&&(response.headers.get('x-nexus-session-stale')==='1'||response.status===401)){
    invalidateWorkspace()
    window.dispatchEvent(new Event('nexus-session-stale'))
  }
  return response
}
// A public workspace label rotates with the identity, including re-pairing.
// Never use the actor name or a browser-wide boolean as an image grant.
export function desktopImageKey(){
  return !owner.expired&&owner.scope.startsWith('local.')?'nexus:desktop:images:'+owner.scope:undefined
}
export function workspaceOwner():object {
  return owner
}
export function pendingDraft<T>() {
  type Delivery=Readonly<{created:number;value:T}>
  const store=new WeakMap<object,Delivery>()
  function peek(){
    const stored=store.get(owner)
    if(!stored||owner.expired)return
    const elapsed=Date.now()-stored.created
    if(elapsed>=0&&elapsed<=30_000)return stored
  }
  return {
    offer(value:T){if(!owner.expired)store.set(owner,{created:Date.now(),value})},
    peek,
    consume(delivery:Delivery){
      if(store.get(owner)===delivery)store.delete(owner)
    },
    take() {
      const delivery=peek()
      store.delete(owner)
      return delivery?.value
    },
    clear(){store.delete(owner)}
  }
}

// A single editor per surface. Never store permission grants, target services,
// web addresses, file handles, credentials or operations in these scratchpads.
// Old values become unreachable when the authenticated workspace changes.
export function editorMemory<T>(){
  const store=new WeakMap<object,{when:number;content:T}>()
  return {
    read(context:object){
      const entry=store.get(context)
      if(!entry||context!==owner||owner.expired)return
      const elapsed=Date.now()-entry.when
      if(elapsed>=0&&elapsed<15*60_000)return entry.content
      store.delete(context)
    },
    save(context:object,content:T|undefined){
      if(context!==owner||owner.expired)return
      if(content===undefined)store.delete(context)
      else store.set(context,{content,when:Date.now()})
    }
  }
}
