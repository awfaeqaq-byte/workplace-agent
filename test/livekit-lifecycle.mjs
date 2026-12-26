// If the workbench is killed without running Fastify's shutdown hooks, the
// loopback SFU must still exit. Only signal a process created by this test.
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {createSocket} from 'node:dgram'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {setTimeout as wait} from 'node:timers/promises'
import Fastify from 'fastify'
import {registerLiveKit} from '../server/meetings/livekit.ts'

async function fixture(){
  const app=Fastify(),id=randomUUID(),lease=randomUUID()
  const expires=new Date(Date.now()+(process.argv[2]==='expiry'?1500:120000)).toISOString()
  registerLiveKit(app,async()=>({id,state:'listening',expires}))
  const payload={op:'join',id,lease,consent:true,role:'agent',name:'工程管家'}
  const start=()=>app.inject({method:'POST',url:'/v1/local/meetings/livekit',headers:{host:'127.0.0.1:4223'},payload})
  const response=await start()
  assert.equal(response.statusCode,200,'请确认已安装 LiveKit 且本机端口可用。')
  const submit=data=>app.inject({method:'POST',url:'/v1/local/meetings/livekit',headers:{host:'127.0.0.1:4223'},payload:data})
  // An issued agent ticket, without a connected WebRTC peer, must never
  // unlock opt-in or allow a waiting client to keep an empty room alive.
  assert.deepEqual((await submit({op:'status',id})).json(),{state:'starting'})
  assert.equal((await submit({op:'heartbeat',id,lease})).statusCode,409)
  assert.equal((await submit({...payload,role:'speaker',name:'小周',lease:randomUUID(),generation:response.json().generation})).statusCode,409)
  assert.equal((await start()).statusCode,409)
  process.once('disconnect',()=>void app.close())
  process.send('ready')
}
async function available(){
  const http=createServer(),udp=createSocket('udp4')
  try{
    await new Promise((ok,no)=>http.once('error',no).listen(17880,'127.0.0.1',ok))
    await new Promise(ok=>http.close(ok))
    await new Promise((ok,no)=>udp.once('error',no).bind(17881,'127.0.0.1',ok))
    await new Promise(ok=>udp.close(ok))
    return true
  }catch(error){if(error.code!=='EADDRINUSE')throw error;return false}
}
async function check(mode){
  assert.equal(await available(),true,'端口正在使用，跳过隔离测试。')
  const child=fork(import.meta.filename,[mode],{stdio:['ignore','inherit','inherit','ipc']})
  const finished=once(child,'exit')
  try{
    const started=once(child,'message',{signal:AbortSignal.timeout(11000)})
    assert.equal((await Promise.race([started,finished]))[0],'ready')
    assert.equal(await available(),false)
    if(mode==='kill')child.kill('SIGKILL')
    if(mode==='close')child.disconnect()
    for(let i=0;i<100&&!await available();i++)await wait(50)
    assert.equal(await available(),true,'信令或音频端口仍被占用')
    console.log('✓ '+mode+' 后可重新绑定本机信令和音频端口')
  }finally{
    if(child.connected)child.disconnect()
    const deadline=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')},3000)
    await finished
    clearTimeout(deadline)
  }
}

if(process.send&&['kill','close','expiry'].includes(process.argv[2]))await fixture()
else for(const mode of ['close','expiry','kill'])await check(mode)
