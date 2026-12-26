// The private IPC channel closes even on a hard kill of the Nexus process.
// This child owns exactly one SFU. It never looks up or kills a foreign PID.
import {spawn} from 'node:child_process'
import {isAbsolute} from 'node:path'

if(!process.send||!process.connected)process.exit(1)

let server
function stop(){
  if(server?.pid&&server.exitCode===null&&server.signalCode===null)server.kill('SIGKILL')
  if(process.connected)process.disconnect()
}
process.once('disconnect',stop)
process.once('error',stop)
process.once('exit',stop)
for(const signal of ['SIGHUP','SIGINT','SIGTERM'])process.once(signal,stop)
process.once('message',message=>{
  if(!process.connected||typeof message?.executable!=='string'||!isAbsolute(message.executable)||typeof message.config!=='string'){
    stop()
    return
  }
  server=spawn(message.executable,[],{stdio:['ignore','pipe','pipe'],windowsHide:true,
    env:{LIVEKIT_CONFIG:message.config,...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{})}})
  server.once('error',stop)
  server.once('close',stop)
  // No forwarding server logs, names, participant IDs or API credentials.
  let ready=false,tail=''
  const observe=chunk=>{
    if(ready||!process.connected)return
    tail+=chunk.toString('utf8')
    if(tail.includes('starting LiveKit server')){
      ready=true
      tail=''
      process.send('ready',error=>{if(error)stop()})
    }else tail=tail.slice(-32)
  }
  server.stdout.on('data',observe)
  server.stderr.on('data',observe)
})
