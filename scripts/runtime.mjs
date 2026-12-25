// Plain ECMAScript for machines whose system node is older than the demo's.
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
const root=dirname(dirname(fileURLToPath(import.meta.url)))
export const ready=version=>{
  const [major,minor]=version.split('.').map(Number)
  return major>24 || major===24&&minor>=2
}
export function relaunch(entry,args){
  const exe=process.platform==='win32'?'node.exe':'node'
  const paths=[join(root,'.runtime',exe),join(homedir(),'.cache','codex-runtimes',
    'codex-primary-runtime','dependencies','node','bin',exe)]
  for(const path of paths){
    if(!existsSync(path))continue
    const v=spawnSync(path,['-p','process.versions.node'],{encoding:'utf8',windowsHide:true})
    if(v.status!==0||!ready(v.stdout.trim()))continue
    const run=spawnSync(path,[entry,...args],{stdio:'inherit',windowsHide:true})
    if(run.error)throw run.error
    process.exitCode=run.status??1
    return
  }
  throw Error('需要 Node.js 24.2 或更高版本。请使用完整演示包，或将 Node 24 加入 PATH。')
}
