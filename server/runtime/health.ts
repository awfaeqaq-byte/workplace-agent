import type {Scheduler,SchedulerCheck,RuntimeReport} from '../../shared/runtime-health.ts'

// Deadlines measure completed polling cycles, not the age of a business task.
// There is no database read when someone opens the panel, no periodic probing
// of third-party services and no per-user health state.
const limits:Record<Scheduler,number>={
  live:15_000,handoff:45_000,files:30_000,studio:15_000,
  watches:45_000,companion:45_000,notices:45_000,events:45_000,bridge:45_000
}
type Sample={sequence:number;at:number;ok?:boolean;unavailable?:boolean}
export class RuntimeHealth{
  private samples=new Map<Scheduler,Sample>()
  private now:()=>number
  constructor(now=()=>performance.now()){
    this.now=now
    const at=now()
    for(const id of Object.keys(limits) as Scheduler[])if(id!=='bridge')this.samples.set(id,{sequence:0,at})
  }
  // The connector is optional. An explicitly broken configuration must
  // stay visible even though there is no loop that could emit a heartbeat.
  bridge(configured:boolean){
    this.samples.set('bridge',{sequence:0,at:this.now(),unavailable:!configured})
  }
  begin(id:Scheduler){
    const sample=this.samples.get(id)
    if(!sample)throw Error('后台检查尚未注册。')
    const seq=++sample.sequence
    return (ok:boolean)=>{
      if(sample.sequence!==seq)return
      sample.ok=ok
      sample.at=this.now()
    }
  }
  record(id:Scheduler,ok:boolean){this.begin(id)(ok)}
  snapshot():RuntimeReport{
    const now=this.now()
    const checks=Array.from(this.samples,([id,{at,ok,unavailable}]):SchedulerCheck=>({
      id,state:unavailable?'unavailable':now-at>=limits[id]?'delayed':ok===undefined?'starting':ok?'ok':'retrying'
    }))
    const state=checks.some(c=>c.state==='retrying'||c.state==='delayed'||c.state==='unavailable')?'degraded':
      checks.every(c=>c.state==='ok')?'ready':'starting'
    return {state,checks}
  }
}

// A batch can record each completed unit and still mark the cycle as failed
// if a later unit fails. Starting an attempt does not count as progress.
export async function observe<T>(health:RuntimeHealth|undefined,id:Scheduler,run:(progress:()=>void)=>Promise<T>):Promise<T>{
  const finish=health?.begin(id)
  try{
    const result=await run(()=>finish?.(true))
    finish?.(true)
    return result
  }catch(error){
    finish?.(false)
    throw error
  }
}
