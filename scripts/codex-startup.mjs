import {createHash} from 'node:crypto'
import {lstat,open,readdir,readFile,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

export function edition(preview,requested){
  if(!preview)return {port:4322,ui:'.local/codex-dist',profile:'.local/codex-profile'}
  if(requested!==undefined&&!/^\d{4,5}$/.test(requested))throw Error('请检查预览端口。')
  const port=Number(requested??4332)
  if(port<1024||port>65535||port===4321||port===4322)throw Error('预览端口无效或与现有工作区重叠。')
  const base='.local/codex-preview-'+port
  return {port,ui:base+'-dist',profile:base+'-profile'}
}

// Hash app source only. Runtime state, node_modules, .env, profiles, service
// records and the contents of any linked directories are deliberately absent.
export async function codeRevision(root){
  const paths=['index.html','package.json','package-lock.json','vite.config.ts','docs/examples/equipment-inspection.csv']
  async function collect(folder){
    for(const f of await readdir(join(root,folder),{withFileTypes:true})){
      if(f.name.startsWith('.')||f.name==='node_modules'||f.isSymbolicLink())continue
      const relative=folder+'/'+f.name
      if(f.isDirectory()){
        if(folder!=='scripts')await collect(relative)
      }else if(f.isFile()&&(folder==='scripts'?/^(?:codex-|service-).+\.mjs$/.test(f.name):
        /\.(?:[mc]?[jt]sx?|css|html|json|svg|webmanifest|woff2?|png|jpe?g|webp)$/i.test(f.name)))paths.push(relative)
    }
  }
  for(const folder of ['server','shared','src','public','scripts'])await collect(folder)
  const hash=createHash('sha256')
  for(const rel of paths.sort()){
    const body=await readFile(join(root,rel))
    hash.update(JSON.stringify([rel,body.length])).update(body)
  }
  return hash.digest('hex')
}

// Only the build and boot are exclusive. Once the service is healthy, a
// second launcher can safely request its own short-lived browser pairing.
export async function withLaunchLock(profile,action){
  const lock=join(profile,'codex-launch.lock')
  const until=Date.now()+75_000
  while(Date.now()<until){
    const fd=await open(lock,'wx',0o600).catch(e=>{if(e.code!=='EEXIST')throw e})
    if(fd){
      try{
        await fd.writeFile(String(process.pid))
        return await action()
      }finally{
        await fd.close()
        if(await readFile(lock,'utf8').catch(()=>'')===String(process.pid))await unlink(lock).catch(()=>{})
      }
    }
    const info=await lstat(lock).catch(()=>undefined)
    if(info&&(!info.isFile()||info.size>24))throw Error('启动记录异常，请检查所选工作区。')
    if(info){
      const owner=await readFile(lock,'utf8').catch(()=>'')
      let stale=!owner&&Date.now()-info.mtimeMs>10_000
      if(/^\d{1,9}$/.test(owner)&&Number(owner)>0){
        try{process.kill(Number(owner),0)}catch(e){stale=e.code==='ESRCH'}
      }
      if(stale){
        const latest=await lstat(lock).catch(()=>undefined)
        if(latest?.ino===info.ino&&latest.mtimeMs===info.mtimeMs&&latest.size===info.size)
          await unlink(lock).catch(()=>{})
      }
    }
    await wait(175)
  }
  throw Error('另一个窗口正在准备工作区，请查看原启动窗口。')
}
