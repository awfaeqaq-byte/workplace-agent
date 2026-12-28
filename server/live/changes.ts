import type {RuntimeHealth} from '../runtime/health.ts'
import {startPolling} from '../runtime/polling.ts'
import {mkdir,lstat} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {feedId,feedStamp} from './feed.ts'

// Some writers keep their file open indefinitely. Directory events on macOS
// may not fire on every flush. Sample metadata only for opted-in UUIDs and
// allow busy sources to make progress even if they never go quiet.
type Stamp={key:string;changed:number}
type Sources=()=>Promise<(string|{id:string;seen:string|null})[]>
export function feedSampler(ids:Sources,wake:(id:string,since?:number)=>Promise<void>,base=resolve('.local')){
  const folder=join(base,'feeds')
  const previous=new Map<string,string>()
  async function sample([id,seen]:[string,string|null]){
    if(!feedId.test(id))return
    let stamp:Stamp
    try{
      const s=await lstat(join(folder,id+'.csv'),{bigint:true})
      stamp=feedStamp(s)
    }catch(e){
      if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e
      stamp={key:'missing',changed:0}
    }
    const last=previous.get(id)
    if(last===stamp.key)return
    if(stamp.key!==seen&&(last||seen||stamp.changed))await wake(id,last||seen?undefined:stamp.changed)
    previous.set(id,stamp.key)
  }
  return async()=>{
    const active=new Map<string,string|null>((await ids()).map(source=>typeof source==='string'?[source,null]:[source.id,source.seen]))
    for(const id of previous.keys())if(!active.has(id))previous.delete(id)
    if(!active.size)return
    await mkdir(base,{recursive:true,mode:0o700})
    if(!(await lstat(base)).isDirectory())throw Error('无效的本机数据目录。')
    await mkdir(folder,{recursive:true,mode:0o700})
    if(!(await lstat(folder)).isDirectory())throw Error('无效的文件来源目录。')
    const names=Array.from(active)
    let failed=false
    for(let i=0;i<names.length;i+=12){
      const results=await Promise.allSettled(names.slice(i,i+12).map(sample))
      if(results.some(r=>r.status==='rejected'))failed=true
    }
    if(failed)throw Error('文件状态检查失败。')
  }
}
// These two sources have different failure modes. A failure must not starve
// the other source, or let another poll overlap its still-running work.
export async function sampleFileSources(os:()=>Promise<void>,work?:()=>Promise<void>){
  const outcomes=await Promise.allSettled([os,work].map(run=>Promise.resolve().then(()=>run?.())))
  if(outcomes.some(item=>item.status==='rejected'))throw Error('文件状态检查失败。')
}
export function watchFeedChanges(ids:Sources,wake:(id:string,since?:number)=>Promise<void>,work?:()=>Promise<void>,health?:RuntimeHealth){
  const sample=feedSampler(ids,wake)
  const poll=startPolling({id:'files',interval:2500,health,scan:()=>sampleFileSources(sample,work),
    warn:()=>console.warn('[live] 文件状态检查暂不可用，仍按常规周期复查。')})
  return poll.close
}
