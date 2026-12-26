import {mkdir,lstat} from 'node:fs/promises'
import {resolve,join} from 'node:path'

// Some writers keep their file open indefinitely. Directory events on macOS
// may not fire on every flush. Sample metadata only for opted-in UUIDs and
// allow busy sources to make progress even if they never go quiet.
type Stamp={key:string;changed:number}
export function feedSampler(ids:()=>Promise<string[]>,wake:(id:string,since?:number)=>Promise<void>,base=resolve('.local')){
  const folder=join(base,'feeds')
  const previous=new Map<string,string>()
  async function sample(id:string){
    if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))return
    let stamp:Stamp
    try{
      const s=await lstat(join(folder,id+'.csv'),{bigint:true})
      stamp={key:[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/'),changed:Number(s.ctimeNs/1000000n)}
    }catch(e){
      if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e
      stamp={key:'missing',changed:0}
    }
    const last=previous.get(id)
    if(last===stamp.key)return
    if(last||stamp.changed)await wake(id,last?undefined:stamp.changed)
    previous.set(id,stamp.key)
  }
  return async()=>{
    const active=new Set(await ids())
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
export function watchFeedChanges(ids:()=>Promise<string[]>,wake:(id:string,since?:number)=>Promise<void>,work?:()=>Promise<void>){
  const sample=feedSampler(ids,wake)
  let ongoing:Promise<void>|undefined,warning=false
  function poll(){
    if(ongoing)return
    ongoing=sampleFileSources(sample,work).then(()=>{warning=false}).catch(()=>{
      if(!warning)console.warn('[live] 文件状态检查暂不可用，仍按常规周期复查。')
      warning=true
    }).finally(()=>{ongoing=undefined})
  }
  const timer=setInterval(poll,2500)
  timer.unref()
  poll()
  return async()=>{
    clearInterval(timer)
    await ongoing
  }
}
