import type {Scheduler} from '../../shared/runtime-health.ts'
import {observe,type RuntimeHealth} from './health.ts'

type Queue=Exclude<Scheduler,'events'|'notices'>
type Options={
  id:Queue
  interval:number
  scan:(signal:AbortSignal,progress:()=>void)=>Promise<unknown>
  warn:()=>void
  health?:RuntimeHealth
}

// Only retry the short scan that looks for work. Individual jobs keep their
// own leases and side-effect policies. They are never replayed by this timer.
export function startPolling({id,interval,scan,warn,health}:Options){
  const stop=new AbortController()
  const {signal}=stop
  let timer:NodeJS.Timeout|undefined
  let running:Promise<void>|undefined
  let pending=false,failures=0

  function arm(ms:number){
    timer=setTimeout(()=>{timer=undefined;start()},ms).unref()
  }

  function start(){
    if(signal.aborted||running)return
    pending=false
    const started=performance.now()
    // Publish the handle before calling scan, including synchronous errors
    // or a wake-up triggered inside the first scan.
    const flight=Promise.withResolvers<void>()
    running=flight.promise
    async function run(){
      try{
        await observe(health,id,progress=>scan(signal,progress))
        failures=0
      }catch{
        if(++failures===1)warn()
      }finally{
        running=undefined
        if(!signal.aborted){
          if(failures){
            // Bound outage traffic and keep the next check inside the
            // scheduler's health deadline. A new request cannot bypass this.
            const cap=Math.max(8000,interval*2)
            const delay=Math.min(cap,interval*2**Math.min(failures-1,6))
            arm(Math.ceil(delay*(0.9+Math.random()*0.1)))
          }else{
            const elapsed=performance.now()-started
            arm(pending?0:Math.max(25,Math.ceil(interval-elapsed)))
          }
        }
        flight.resolve()
      }
    }
    void run()
  }

  function kick(){
    if(signal.aborted)return
    if(running){pending=true;return}
    if(failures)return
    clearTimeout(timer)
    start()
  }

  async function close(){
    stop.abort()
    clearTimeout(timer)
    await running
  }
  start()
  return {kick,close}
}
