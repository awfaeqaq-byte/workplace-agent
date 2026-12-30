import {execFile,fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {lstat,opendir,realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname,isAbsolute,join,resolve} from 'node:path'
import {StringDecoder} from 'node:string_decoder'
import {promisify} from 'node:util'
import {listDesktopFiles} from './files.ts'
import {calculationInput} from './query.ts'

type Result={code:number|null,reason:'exited'|'stopped'|'timeout'|'output_limit'}
const limit=64*1024
const sandbox='/usr/bin/sandbox-exec'
const python='/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework'

// Only the Apple dynamic loader's bootstrap rules are imported. No network,
// Mach services, other users' files or signals to other processes are granted.
// Block new process groups/sessions, including the posix_spawn flags that
// would let a child outlive a kill of the command's process group.
const profile=(access:string)=>String.raw`(version 1)
(deny default)
(import "/System/Library/Sandbox/Profiles/dyld-support.sb")
(allow process-fork)
(allow signal (target self))
(deny syscall-unix (syscall-number SYS_setsid) (syscall-number SYS_setpgid)
                   (syscall-number SYS_posix_spawn))
(allow process-exec file-read* file-map-executable
  (subpath "/bin") (subpath "/usr/bin") (literal (param "NODE")) (subpath "${python}"))
(allow file-read* file-map-executable
  (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share")
  (regex #"^/(opt/homebrew|usr/local)/Cellar/[^/]+/[^/]+/lib/[^/]+\.dylib$"))
(allow file-read-metadata (literal (param "PARENT"))
  (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt")
  (subpath "/usr/local/Cellar") (subpath "/usr/local/opt"))
(allow file-read* (literal "/private/var/select/sh") (literal "/etc") (literal "/var")
  (literal "/private/etc/localtime") (subpath "/private/var/db/timezone")
  (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/zero"))
(allow file-read* file-write-data (literal "/dev/null"))
; Node's os module calls uname at import time.
(allow sysctl-read (sysctl-name-prefix "hw.")
  (sysctl-name "kern.ostype" "kern.osrelease" "kern.osversion" "kern.version" "kern.hostname"))
; Node walks parent directories. Hide outer manifests without reading them.
(deny file-read* file-test-existence (with errno ENOENT)
  (require-all (regex #"/package\.json$") (require-not (subpath (param "DIR")))))
${access}
(deny file-link file-write-owner file-write-flags)
(deny file-write-unlink file-write-mode (literal (param "DIR")))
(deny file-write-create (vnode-type SYMLINK) (vnode-type FIFO))`

// Apple's python3 shim calls posix_spawn. Use the interpreter directly.
// The preflight must also fail if this ever runs without a sandbox.
const setup=`if ( : < /private/etc/hosts ) 2>/dev/null; then exit 126; fi
unset NODE_V8_COVERAGE
umask 077
ulimit -c 0 && ulimit -f 65536 || exit 126
python3(){ ${python}/Versions/Current/Resources/Python.app/Contents/MacOS/Python "$@"; }
`

export function sandboxLaunch(directory:string,command:string,inputs?:string[]){
  const env={
    PATH:dirname(process.execPath)+':/bin:/usr/bin',HOME:directory,TMPDIR:directory,LANG:'en_US.UTF-8',
    PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1',OPENSSL_CONF:'/dev/null',
    NODE_OPTIONS:'--preserve-symlinks --preserve-symlinks-main',
  }
  // An empty input list still means read-only. Never interpolate names
  // into Seatbelt syntax. Only trusted parameter indices enter the profile.
  const access=inputs===undefined?'(allow file-read* file-write* (subpath (param "DIR")))':
    '(allow file-read* (literal (param "DIR")))\n'+
      inputs.map((_,i)=>'(allow file-read* (literal (param "INPUT'+i+'")))').join('\n')
  const args=['-D','DIR='+directory,'-D','PARENT='+dirname(directory),'-D','NODE='+process.execPath,
    ...(inputs??[]).flatMap((path,i)=>['-D','INPUT'+i+'='+path]),'-p',profile(access),'/bin/sh','-c',setup+command]
  return {sandbox,env,args}
}

export async function runnerAvailable():Promise<boolean>{
  if(process.platform!=='darwin')return false
  const {env,args}=sandboxLaunch('/private/tmp/.nexus-'+randomUUID(),'printf ready')
  try{
    const {stdout}=await promisify(execFile)(sandbox,args,{cwd:'/',env,timeout:3000,killSignal:'SIGKILL'})
    return stdout==='ready'
  }catch{return false}
}

// The service owns the parent and serializes imports and runs. Reject any
// pre-existing hard links: an inner path could refer to an outside inode.
async function workspace(directory:string,signal:AbortSignal){
  const path=resolve(directory)
  if(!isAbsolute(directory)||!(await lstat(path)).isDirectory())throw Error('专属目录无效。')
  const root=await realpath(path)
  if([homedir(),process.cwd()].some(p=>p===root||p.startsWith(root+'/'))||root==='/')
    throw Error('请使用独立的专属目录。')
  const device=(await lstat(root)).dev
  const folders=[root]
  let remaining=5000
  for(const folder of folders){
    for await(const item of await opendir(folder)){
      if(signal.aborted)return root
      if(--remaining<0)throw Error('专属目录条目过多，请先整理文件。')
      const name=join(folder,item.name),info=await lstat(name)
      if(info.dev!==device||info.isFile()&&info.nlink!==1)throw Error('专属目录不能包含挂载点或硬链接。')
      if(info.isDirectory())folders.push(name)
    }
  }
  return root
}

export async function runLocalCommand(directory:string,command:string,signal:AbortSignal,
  onOutput:(text:string)=>void,timeoutMs=120000,readOnly=false):Promise<Result>{
  if(process.platform!=='darwin')throw Error('本机系统沙箱不可用。')
  if(!command.trim()||command.length>12000||command.includes('\0'))throw Error('命令无效。')
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw Error('命令超时时限无效。')
  if(signal.aborted)return {code:null,reason:'stopped'}
  const cwd=await workspace(directory,signal)
  if(signal.aborted)return {code:null,reason:'stopped'}
  const inputs=readOnly?(await listDesktopFiles(cwd)).filter(file=>calculationInput(file.path)).map(file=>join(cwd,file.path)):undefined
  if(signal.aborted)return {code:null,reason:'stopped'}
  return new Promise<Result>((resolve,reject)=>{
    // A private IPC channel also closes if the service is killed without
    // running its shutdown hooks. Keep the guard separate from the service
    // process group so it survives a signal to the whole service.
    const child=fork(new URL('./runner-guard.ts',import.meta.url),[],{
      cwd:'/',detached:true,execArgv:[],env:{},stdio:['ignore','pipe','pipe','ipc']
    })
    let reason:Result['reason']='exited',failure:Error|undefined
    let remaining=limit,display=limit,exit:number|null|undefined
    function stop(cause:Result['reason']){
      if(reason!=='exited')return
      reason=cause
      // Keep normal cancellation on the channel until the guard exits.
      // If it closed first, the close event below still settles this run.
      if(child.connected)child.send('stop',()=>{})
    }
    const cancel=()=>stop('stopped')
    signal.addEventListener('abort',cancel,{once:true})
    const timer=setTimeout(()=>stop('timeout'),timeoutMs)
    function emit(text:string){
      if(!text||reason!=='exited')return
      // Malformed input can expand into several bytes per replacement character.
      const bytes=Buffer.byteLength(text)
      if(bytes>display)text=new StringDecoder().write(Buffer.from(text).subarray(0,display))
      display-=bytes
      try{if(text)onOutput(text)}
      catch{failure=Error('无法传递命令输出。');stop('stopped')}
      if(display<0)stop('output_limit')
    }
    for(const stream of [child.stdout!,child.stderr!]){
      const decoder=new StringDecoder()
      stream.on('data',(chunk:Buffer)=>{
        if(reason!=='exited')return
        emit(decoder.write(chunk.subarray(0,remaining)))
        remaining-=chunk.length
        if(remaining<0)stop('output_limit')
      })
      stream.once('end',()=>emit(decoder.end()))
      stream.once('error',error=>{failure=error;stop('stopped')})
    }
    child.on('error',error=>{failure=error;stop('stopped')})
    child.once('message',ready=>{
      if(ready!=='ready'||reason!=='exited'||!child.connected)return
      child.once('message',result=>{
        if(result&&typeof result==='object'&&'code' in result&&(typeof result.code==='number'||result.code===null))
          exit=result.code
      })
      child.send({cwd,command,inputs:inputs??null})
    })
    child.once('close',code=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',cancel)
      if(failure)reject(failure)
      else if(code!==0||reason==='exited'&&exit===undefined)reject(Error('无法核对命令退出状态。'))
      else resolve({code:reason==='exited'?exit??null:null,reason})
    })
  })
}
