// One guard per local command. Its private IPC channel has exactly one owner.
// Never look up a stored PID after restart or signal a different command.
import {spawn,type ChildProcess} from 'node:child_process'
import {isAbsolute} from 'node:path'
import {sandboxLaunch} from './runner.ts'

if(process.platform!=='darwin'||!process.send||!process.connected)process.exit(1)

let child:ChildProcess|undefined,killed=false
function sweep(){
  if(!child?.pid)return
  try{process.kill(-child.pid,'SIGKILL');killed=true}
  catch(error){
    // A second pass can find only zombies or an already empty group.
    const code=(error as NodeJS.ErrnoException).code
    if(code!=='ESRCH'&&!(killed&&code==='EPERM'))process.exitCode=1
  }
}
function stop(){
  sweep()
  if(process.connected)process.disconnect()
}
process.once('disconnect',sweep)
process.once('exit',sweep)
process.once('error',stop)
for(const signal of ['SIGHUP','SIGINT','SIGTERM'])process.once(signal,stop)

process.once('message',message=>{
  if(!process.connected)return
  if(message==='stop'){stop();return}
  if(!message||typeof message!=='object'||!('cwd' in message)||typeof message.cwd!=='string'||!isAbsolute(message.cwd)||
    !('inputs' in message)||message.inputs!==null&&!Array.isArray(message.inputs)||
    !('command' in message)||typeof message.command!=='string'){
    process.exitCode=1
    stop()
    return
  }
  const {cwd,command}=message
  const {sandbox,args,env}=sandboxLaunch(cwd,command,message.inputs??undefined)
  // Pass both output pipes directly to the service. Never pipe child output
  // through the trusted status channel or hand the sandbox its IPC descriptor.
  child=spawn(sandbox,args,{cwd,env,detached:true,stdio:['ignore','inherit','inherit']})
  process.once('message',sweep)
  child.once('error',()=>{process.exitCode=1;stop()})
  // A concurrent fork can miss the first stop signal. A successful shell can
  // also leave children behind, including children that closed both pipes.
  child.once('exit',sweep)
  child.once('close',code=>{
    child=undefined
    if(process.connected)process.send?.({code},()=>{if(process.connected)process.disconnect()})
  })
})
process.send('ready',error=>{if(error)stop()})
