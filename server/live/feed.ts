import {createHash} from 'node:crypto'
import {constants,type BigIntStats} from 'node:fs'
import {mkdir,open,lstat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import type {LiveJob} from '../../shared/live.ts'
import {sensitive} from '../chat/content.ts'

const invalid='仅可读取本职责的普通 UTF-8 文件，不能使用链接。'
const changing='文件正在更新，请写完后重试。'
export const feedId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
export function feedStamp(s:BigIntStats){
  const key=createHash('sha256').update([s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join('/')).digest('hex')
  return {key,changed:Number(s.ctimeNs/1_000_000n)}
}

// Native lstat/open can outlive cancellation on an unhealthy filesystem.
// Bound the caller's wait and let the read close its own descriptor on return.
function limited<T>(ms:number,task:(signal:AbortSignal)=>Promise<T>,parent?:AbortSignal){
  const timeout=AbortSignal.timeout(ms)
  const signal=parent?AbortSignal.any([timeout,parent]):timeout
  return new Promise<T>((ok,fail)=>{
    const stop=()=>fail(parent?.aborted?parent.reason:Error('本机文件读取超时，请检查存储状态。'))
    if(signal.aborted)return stop()
    signal.addEventListener('abort',stop,{once:true})
    task(signal).then(ok,fail).finally(()=>signal.removeEventListener('abort',stop))
  })
}

async function verifiedStamp(filename:string,base:string,signal:AbortSignal,create=false){
  for(const path of [base,join(base,'feeds')]){
    signal.throwIfAborted()
    if(create)await mkdir(path,{recursive:true,mode:0o700})
    if(!(await lstat(path)).isDirectory())throw Error(invalid)
  }
  signal.throwIfAborted()
  const info=await lstat(filename,{bigint:true})
  if(!info.isFile()||info.nlink!==1n)throw Error(invalid)
  return feedStamp(info)
}

// A delivery holds a DB row lock. Only recheck metadata here, with a shorter
// budget. Loss of the path, an unsafe replacement or a timeout all fail closed.
export function feedIsCurrent(id:string,version:string,base=resolve('.local')){
  if(!feedId.test(id))return Promise.resolve(false)
  const filename=join(base,'feeds',id+'.csv')
  return limited(200,async signal=>(await verifiedStamp(filename,base,signal)).key===version).catch(()=>false)
}

// Only a service-assigned UUID selects a file. There is no user path, directory
// enumeration, file creation, deletion, or watching outside this private folder.
async function snapshot(id:string,base:string,signal:AbortSignal){
  if(!feedId.test(id))throw Error('职责编号无效。')
  const filename=join(base,'feeds',id+'.csv')
  try{
    const initial=await verifiedStamp(filename,base,signal,true)
    signal.throwIfAborted()
    const file=await open(filename,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0))
    try{
      const before=await file.stat({bigint:true})
      if(!before.isFile()||before.nlink!==1n||feedStamp(before).key!==initial.key)throw Error(changing)
      if(before.size>120_004n)throw Error('数据文件过大，请截取 30,000 字以内的记录。')
      signal.throwIfAborted()
      const bytes=Buffer.alloc(Number(before.size))
      const {bytesRead}=await file.read(bytes,0,bytes.length,0)
      if(bytesRead!==bytes.length)throw Error(changing)
      // A writer might pause between the "9" and "7" of a 97% reading. A
      // recent unterminated line gets a brief stability check. Complete
      // newline-terminated exports need no debounce or writer-side close.
      const age=Math.max(0,Date.now()-initial.changed)
      if(bytes.at(-1)!==10&&age<180)await wait(180-age,undefined,{signal})
      if(feedStamp(await file.stat({bigint:true})).key!==initial.key||
        (await verifiedStamp(filename,base,signal)).key!==initial.key)throw Error(changing)
      let text:string
      try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim()}
      catch{throw Error('文件不是完整的 UTF-8 编码，请写完后重试。')}
      if(!text||text.length>30000||sensitive(text))throw Error('资料为空、超过三万字或含受限信息，未进行计算。')
      return {text,feedVersion:initial.key}
    }finally{await file.close()}
  }catch(e){
    signal.throwIfAborted()
    if((e as NodeJS.ErrnoException).code==='ENOENT')throw Error('等待本机数据。请将 CSV 存入下方专属路径，再点击立即复查。')
    if(e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message))throw e
    throw Error(invalid)
  }
}

export async function readFeed(id:string,base=resolve('.local')){
  return (await limited(4000,signal=>snapshot(id,base,signal))).text
}
export async function localInput(job:Pick<LiveJob,'id'|'feed'|'notes'>,signal:AbortSignal):Promise<{text:string;feedVersion?:string}>{
  if(!job.feed)return {text:job.notes}
  return limited(4000,s=>snapshot(job.id,resolve('.local'),s),signal)
}
