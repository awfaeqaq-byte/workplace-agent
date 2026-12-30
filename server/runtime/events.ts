import {setTimeout as wait} from 'node:timers/promises'
import type {Pool,PoolClient,Notification} from 'pg'
import type {Context} from '../store.ts'
import {canRun} from '../kernel/catalog.ts'
import type {RuntimeHealth} from './health.ts'

const demoScopes=new Set(['sales','memory','meeting','oa','pricing','supply','policy','bid','discovery','market'])
export function streamEvent(s:Context,tenant:string,scope:string,desktop=false){
  if(s.tenant!==tenant)return
  if(scope==='identity'||s.device&&scope==='identity-'+s.rev)return 'identity'
  if(scope==='runtime-'+s.actor&&canRun(s.actor))return 'runtime'
  if(scope==='notices-'+s.actor&&canRun(s.actor))return 'notices'
  if(desktop&&!s.device&&(s.actor==='director'||s.actor==='lin')&&scope==='turn-desktop-'+s.actor+'-'+s.rev)return 'desktop'
  if(scope==='conversation-'+s.actor)return 'refresh'
  if(!s.device&&demoScopes.has(scope)&&(s.actor==='lin'||s.actor==='director'))return 'refresh'
}

function parse(message:Notification){
  if(message.channel!=='nexus_changes'||!message.payload)return
  try{
    const row=JSON.parse(message.payload)
    if(typeof row?.tenant==='string'&&typeof row.scope==='string')return {tenant:row.tenant,scope:row.scope}
  }catch{/* Ignore a malformed wake-up. Business state is read from the database. */}
}

// Keep exactly one owner of the checked-out connection. pg can emit both
// error and end for one disconnect. Neither handler releases a newer client.
export async function listenForChanges(pool:Pool,health:RuntimeHealth,
  announce:(tenant:string,scope:string)=>void,resync:()=>void,retryMs=1500,pingMs=15_000){
  const stop=new AbortController()
  const first=Promise.withResolvers<void>()
  async function loop(){
    let backoff=retryMs,gap=false
    while(!stop.signal.aborted){
      let client:PoolClient|undefined
      const disconnected=new AbortController()
      const signal=AbortSignal.any([stop.signal,disconnected.signal])
      const lost=()=>{
        if(signal.aborted)return
        health.record('events',false)
        disconnected.abort()
      }
      const receive=(message:Notification)=>{
        if(signal.aborted)return
        const event=parse(message)
        if(event)announce(event.tenant,event.scope)
      }
      try{
        const connection=client=await pool.connect()
        if(signal.aborted)break
        connection.on('error',lost)
        connection.on('end',lost)
        const check=async(sql:string)=>{
          // An idle wait may have resolved just before shutdown. An abort
          // listener added after that point would never cancel this query.
          if(signal.aborted)return
          // A silent connection may never emit an error. Destroy it on timeout.
          const timer=setTimeout(lost,8_000).unref()
          const abort=Promise.withResolvers<void>()
          const cancel=()=>abort.resolve()
          signal.addEventListener('abort',cancel,{once:true})
          try{await Promise.race([connection.query(sql),abort.promise])}
          finally{clearTimeout(timer);signal.removeEventListener('abort',cancel)}
        }
        await check('LISTEN nexus_changes')
        if(!signal.aborted){
          // A NOTIFY can share a read with the LISTEN reply. Retire all
          // pre-gap sessions first. Reconnecting clients read current state.
          if(gap)resync()
          connection.on('notification',receive)
          health.record('events',true)
          first.resolve()
        }
        while(!signal.aborted){
          await wait(pingMs,undefined,{signal,ref:false})
          await check('SELECT 1')
          if(!signal.aborted){
            // A flapping subscription would otherwise force every browser
            // to reconnect at the shortest interval after each handshake.
            backoff=retryMs
            health.record('events',true)
          }
        }
      }catch{lost()}
      finally{
        first.resolve()
        client?.off('notification',receive)
        client?.release(true)
      }
      if(stop.signal.aborted)break
      gap=true
      await wait(backoff,undefined,{signal:stop.signal,ref:false}).catch(()=>{})
      backoff=Math.min(backoff*2,30_000)
    }
  }
  const done=loop()
  await first.promise
  return async()=>{stop.abort();await done}
}
