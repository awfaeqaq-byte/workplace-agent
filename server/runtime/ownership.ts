import {open,lstat} from 'node:fs/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

export const occupied='当前工作区已由另一个 Nexus 实例使用'

// Keep startup, database ownership and cleanup in one cross-process critical
// section. No schema or application data. An OS-managed lock survives a PG
// disconnect and is released by the OS even on SIGKILL. Never delete its inode.
export async function claimDirectory(dir:string){
  const path=join(dir,'runtime.lock')
  try{
    const file=await open(path,'wx',0o600)
    await file.close()
  }catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
  const info=await lstat(path)
  if(!info.isFile()||info.nlink!==1||info.size!==0||
    (process.platform!=='win32'&&(info.uid!==process.getuid?.()||info.mode&0o077)))
    throw Error('工作区运行锁文件不安全或已损坏。')
  const lock=new DatabaseSync(path)
  try{
    lock.exec('BEGIN IMMEDIATE')
    return ()=>lock.close()
  }catch(error){
    lock.close()
    if((error as {errcode?:number}).errcode===5)throw Error(occupied)
    throw error
  }
}
