import type {ChildProcess} from 'node:child_process'

// These processes run the sales queue. Live investigations, studio and
// integrations have independent schedulers in the API process.
type Slot='A'|'B'
type Child={
  process:ChildProcess;ready:boolean;started:boolean;stopping:boolean
  lastTick:number;misses:number;sequence:number;ack:number;stable:number;progress?:number;unchanged:number
  exited:Promise<void>
}
const interval=2000
const stablePulses=15

export function superviseWorkers(spawn:(slot:Slot)=>ChildProcess,now=()=>performance.now()){
  const active=new Map<Slot,Child>()
  const pending=new Map<Slot,NodeJS.Timeout>()
  const failures=new Map<Slot,number>()
  let timer:NodeJS.Timeout|undefined
  let closing=false

  function schedule(slot:Slot){
    if(closing||pending.has(slot))return
    const n=failures.get(slot)??0
    failures.set(slot,Math.min(n+1,5))
    const delay=Math.min(30000,1200*2**n)
    pending.set(slot,setTimeout(()=>{pending.delete(slot);start(slot)},delay))
  }
  function stop(slot:Slot,state:Child){
    if(state.stopping||active.get(slot)!==state)return
    state.stopping=true
    state.ready=false
    const child=state.process
    // Stop taking new leases first. Only signal the original subprocess,
    // never a bare PID, and never launch its successor before exit.
    if(child.connected)child.send('stop',()=>{})
    const signal=(sig:NodeJS.Signals)=>{
      if(active.get(slot)===state&&child.exitCode===null&&child.signalCode===null)child.kill(sig)
    }
    const gentle=setTimeout(()=>signal('SIGTERM'),2000)
    const force=setTimeout(()=>signal('SIGKILL'),4000)
    void state.exited.then(()=>{clearTimeout(gentle);clearTimeout(force)})
  }
  function start(slot:Slot){
    if(closing||active.has(slot)||pending.has(slot))return
    let child:ChildProcess
    try{child=spawn(slot)}catch{schedule(slot);return}
    const {promise:exited,resolve}=Promise.withResolvers<void>()
    const state:Child={process:child,exited,ready:false,started:false,stopping:false,
      lastTick:now(),misses:0,sequence:0,ack:0,stable:0,unchanged:0}
    active.set(slot,state)
    const current=()=>active.get(slot)===state
    const done=()=>{
      if(!current())return
      active.delete(slot)
      resolve()
      schedule(slot)
    }
    child.once('exit',done)
    child.once('close',done)
    child.on('error',()=>{
      if(!child.pid)done()
      else stop(slot,state)
    })
    child.once('disconnect',()=>stop(slot,state))
    child.on('message',msg=>{
      if(!current()||state.stopping)return
      if(msg==='ready'&&!state.started){
        state.started=true
        state.ready=true
        state.misses=0
        return
      }
      if(!msg||typeof msg!=='object'||!('pulse' in msg)||msg.pulse!==state.sequence||
        state.ack===state.sequence||!('health' in msg)||!('progress' in msg)||typeof msg.progress!=='number')return
      state.ack=state.sequence
      state.misses=0
      // Count actual replies, not elapsed wall time. A completed cycle
      // (including an explicit DB error) proves the queue loop progressed.
      state.unchanged=state.progress===msg.progress?state.unchanged+1:0
      state.progress=msg.progress
      if(state.unchanged>=60){stop(slot,state);return}
      state.ready=state.started&&state.unchanged<30&&msg.health==='ready'
      state.stable=state.ready?state.stable+1:0
      if(state.stable>=stablePulses)failures.delete(slot)
    })
  }
  function check(){
    const at=now()
    for(const [slot,state] of active){
      if(state.stopping)continue
      const elapsed=at-state.lastTick
      state.lastTick=at
      // After sleep or a stalled parent, wait for a fresh response. Do not
      // convert one unobserved interval into multiple missed probes.
      if(elapsed>=0&&elapsed<=interval*1.5&&state.ack!==state.sequence)state.misses++
      if((!state.started&&state.sequence>=10)||state.misses>=3&&state.started||!state.process.connected){stop(slot,state);continue}
      state.process.send({pulse:++state.sequence},err=>{if(err)stop(slot,state)})
    }
  }
  return {
    start(){
      if(timer||closing)return
      start('A');start('B')
      timer=setInterval(check,interval).unref()
    },
    count:()=>Array.from(active.values()).filter(s=>s.ready).length,
    async close(){
      closing=true
      clearInterval(timer)
      for(const t of pending.values())clearTimeout(t)
      pending.clear()
      const drained=[]
      for(const [slot,state] of active){stop(slot,state);drained.push(state.exited)}
      await Promise.all(drained)
    }
  }
}
