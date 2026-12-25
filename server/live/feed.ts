import {constants} from 'node:fs'
import {mkdir,open,lstat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {sensitive} from '../chat/content.ts'

// Only a service-assigned UUID selects a file. There is no user path, directory
// enumeration, file creation, deletion, or watching outside this private folder.
export async function readFeed(id:string,base=resolve('.local')){
  if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))throw Error('职责编号无效。')
  const dir=join(base,'feeds')
  const filename=join(dir,id+'.csv')
  const invalid='仅可读取本职责的普通 UTF-8 文件，不能使用链接。'
  try{
    await mkdir(base,{recursive:true,mode:0o700})
    if(!(await lstat(base)).isDirectory())throw Error(invalid)
    await mkdir(dir,{recursive:true,mode:0o700})
    if(!(await lstat(dir)).isDirectory())throw Error(invalid)
    const initial=await lstat(filename)
    if(!initial.isFile()||initial.nlink!==1)throw Error(invalid)
    const file=await open(filename,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0))
    try{
      const before=await file.stat()
      if(!before.isFile()||before.nlink!==1||initial.ino!==before.ino||initial.dev!==before.dev)throw Error(invalid)
      if(before.size>120_004)throw Error('数据文件过大，请截取 30,000 字以内的记录。')
      const bytes=Buffer.alloc(before.size)
      const {bytesRead}=await file.read(bytes,0,bytes.length,0)
      const after=await file.stat()
      if(before.mtimeMs!==after.mtimeMs||before.size!==after.size||bytesRead!==after.size)
        throw Error('文件正在更新，请写完后重试。')
      const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim()
      if(!text||text.length>30000||sensitive(text))throw Error('资料为空、超过三万字或含受限信息，未进行计算。')
      return text
    }finally{await file.close()}
  }catch(e){
    if((e as NodeJS.ErrnoException).code==='ENOENT')throw Error('等待本机数据。请将 CSV 存入下方专属路径，再点击立即复查。')
    if(e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message))throw e
    throw Error(invalid)
  }
}
