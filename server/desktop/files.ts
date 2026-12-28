import {constants,type BigIntStats} from 'node:fs'
import {lstat,open,opendir,unlink} from 'node:fs/promises'
import {isAbsolute,join,parse,resolve} from 'node:path'

const maxBytes=8*1024*1024,maxFiles=200,maxEntries=2000,maxDepth=16
const tooBig='单个文件不能超过 8 MiB。'
const unavailable='只能读取专属目录里的普通文件，不能读取链接。'
const temporary=/^(tmp|temp)$/i
const device=/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i

function validName(name:string){
  return !!name&&name===name.trim()&&!name.startsWith('.')&&!name.endsWith('.')&&
    !/[<>:"/\\|?*\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(name)&&!device.test(name)&&Buffer.byteLength(name)<=255
}

// The service supplies the root under a trusted parent and serializes file
// operations with command execution. Treat everything inside as untrusted.
async function workspace(directory:string){
  const root=resolve(directory)
  if(isAbsolute(directory)&&root!==parse(root).root){
    const info=await inspect(root)
    if(info?.isDirectory())return {root,dev:info.dev}
  }
  throw Error('专属目录不可用或已被替换为链接。')
}

function inspect(path:string){
  return lstat(path,{bigint:true}).catch(()=>undefined)
}

function regular(info:BigIntStats|undefined,dev:bigint):info is BigIntStats{
  return !!info&&info.dev===dev&&info.isFile()&&info.nlink===1n
}

export async function listDesktopFiles(directory:string):Promise<{path:string,size:number}[]>{
  const {root,dev}=await workspace(directory)
  const files:{path:string,size:number}[]=[]
  const pending=[{folder:root,prefix:'',depth:1}]
  let scanned=0
  // Breadth first, with separate limits on results and work even for trees
  // containing only hidden files or empty directories.
  for(const {folder,prefix,depth} of pending){
    try{
      for await(const entry of await opendir(folder)){
        if(++scanned>maxEntries)break
        if(!validName(entry.name)||(!entry.isFile()&&!entry.isDirectory()))continue
        const full=join(folder,entry.name),path=prefix+entry.name
        const info=await inspect(full)
        if(!info||info.dev!==dev)continue
        if(info.isDirectory()&&depth<maxDepth&&!temporary.test(entry.name)){
          pending.push({folder:full,prefix:path+'/',depth:depth+1})
        }else if(regular(info,dev)){
          files.push({path,size:Number(info.size)})
          if(files.length===maxFiles)break
        }
      }
    }catch{
      if(folder===root)throw Error('无法列出专属目录中的文件。')
      // A task can leave inaccessible subdirectories. Keep the other results.
    }
    if(scanned>=maxEntries||files.length===maxFiles)break
  }
  return files.sort((a,b)=>a.path.localeCompare(b.path,'zh-CN'))
}

export async function readDesktopFile(directory:string,path:string):Promise<Buffer>{
  const parts=typeof path==='string'&&path.length<=4096?path.split('/'):[]
  if(!parts.length||parts.length>maxDepth||!parts.every(validName)||parts.slice(0,-1).some(name=>temporary.test(name)))
    throw Error('文件路径无效，请使用专属目录里的相对路径。')
  const {root,dev}=await workspace(directory)
  const name=parts.pop()!
  let folder=root
  for(const part of parts){
    folder=join(folder,part)
    const parent=await inspect(folder)
    if(!parent?.isDirectory()||parent.dev!==dev)throw Error(unavailable)
  }
  const full=join(folder,name),initial=await inspect(full)
  if(!regular(initial,dev))throw Error(unavailable)
  if(initial.size>maxBytes)throw Error(tooBig)
  try{
    const flags=constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0)
    await using file=await open(full,flags)
    const before=await file.stat({bigint:true})
    if(!regular(before,dev)||before.ino!==initial.ino||before.ctimeNs!==initial.ctimeNs||before.size!==initial.size)
      throw Error()
    const bytes=Buffer.alloc(Number(before.size))
    let offset=0
    while(offset<bytes.length){
      const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,offset)
      if(!bytesRead)throw Error()
      offset+=bytesRead
    }
    const after=await file.stat({bigint:true})
    if(!regular(after,dev)||before.ctimeNs!==after.ctimeNs||before.size!==after.size)throw Error()
    return bytes
  }catch{throw Error('文件不可读或已发生变化，请刷新后重试。')}
}

export async function writeDesktopFile(directory:string,path:string,bytes:Buffer,signal?:AbortSignal):Promise<void>{
  if(typeof path!=='string'||!validName(path))throw Error('请使用单个有效文件名导入。')
  if(!Buffer.isBuffer(bytes))throw Error('文件内容无效。')
  if(bytes.length>maxBytes)throw Error(tooBig)
  const {root}=await workspace(directory)
  const full=join(root,path)
  let created=false
  try{
    signal?.throwIfAborted()
    await using file=await open(full,'wx',0o600)
    created=true
    // Opening a file can outlast the owning desktop. Only remove a file
    // created by this request, never a pre-existing file with the same name.
    signal?.throwIfAborted()
    await file.writeFile(bytes,{signal})
  }catch(error){
    if(created)await unlink(full).catch(()=>{})
    if((error as NodeJS.ErrnoException).code==='EEXIST')throw Error('同名文件已存在，请换个文件名。')
    throw Error('文件导入失败，请检查目录权限和可用空间。')
  }
}
