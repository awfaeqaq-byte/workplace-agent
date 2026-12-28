import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import type {ChildProcess} from 'node:child_process'
import {superviseWorkers} from '../server/runtime/workers.ts'

function fixture(t:TestContext){
  t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:0})
  class Worker extends EventEmitter{
    pid=1
    connected=true
    signalCode=null
    exitCode=null
    lost=false
    stalled=false
    progress=1
    failed=false
    operations:string[]=[]
    send(input:{pulse:number}|'stop',callback:(error?:Error)=>void){
      if(input==='stop'){this.operations.push('stop');return}
      if(!this.connected){callback(Error('closed'));return}
      if(this.lost)return
      if(!this.stalled)this.progress++
      this.emit('message',{...input,progress:this.progress,health:this.failed?'degraded':'ready'})
    }
    kill(name:string){
      this.operations.push(name)
      if(name==='SIGKILL')this.exit()
    }
    exit(){this.connected=false;this.emit('exit');this.emit('close')}
  }
  const history={A:[] as Worker[],B:[] as Worker[]}
  let offset=0
  const pool=superviseWorkers(id=>{
    const worker=new Worker()
    history[id].push(worker)
    return worker as unknown as ChildProcess
  },()=>Date.now()+offset)
  const tick=(ms:number)=>t.mock.timers.tick(ms)
  const sweep=(n=1)=>{for(let i=0;i<n;i++)tick(2000)}
  pool.start();pool.start()
  const a=history.A[0],b=history.B[0]
  a.emit('message','ready');b.emit('message','ready')
  assert.equal(pool.count(),2)
  return {a,b,history,pool,tick,sweep,sleep:()=>{offset+=3600000}}
}

test('短暂丢失和父进程休眠保留健康进程，连续无响应先停领，再有界回收，旧代不能恢复',async t=>{
  const {a,b,pool,history,tick,sweep,sleep}=fixture(t)
  a.lost=true
  sweep(3)
  assert.equal(pool.count(),2)
  sleep()
  a.lost=false
  sweep()
  assert.equal(pool.count(),2)
  a.lost=true
  sweep(4)
  assert.equal(pool.count(),1)
  assert.deepEqual(a.operations,['stop'])
  a.emit('message','ready')
  assert.equal(pool.count(),1)
  sweep(2)
  assert.deepEqual(a.operations,['stop','SIGTERM','SIGKILL'])
  assert.equal(history.A.length,1)
  tick(1200)
  assert.equal(history.A.length,2)
  a.emit('message','ready')
  a.emit('error',Error('late'))
  assert.equal(pool.count(),1)
  history.A[1].emit('message','ready')
  assert.equal(pool.count(),2)
  const closing=pool.close()
  b.exit();history.A[1].exit()
  await closing
  tick(60000)
  assert.equal(history.A.length,2)
  assert.deepEqual(b.operations,['stop'])
})

test('队列次次失败报告降级，能恢复就不换进程；只有 IPC 响应却无进展时应重新接管',async t=>{
  const {a,b,pool,sweep}=fixture(t)
  a.failed=true
  sweep()
  assert.equal(pool.count(),1)
  a.failed=false
  sweep()
  assert.equal(pool.count(),2)
  a.stalled=true
  sweep(25)
  assert.equal(pool.count(),2)
  sweep(36)
  assert.equal(pool.count(),1)
  assert.equal(a.operations[0],'stop')
  const closing=pool.close()
  a.exit();b.exit()
  await closing
})

test('启动失败退避，关闭中不能再次拉起子进程',async t=>{
  const {a,b,pool,history,tick}=fixture(t)
  a.exit()
  tick(1199)
  assert.equal(history.A.length,1)
  tick(1)
  assert.equal(history.A.length,2)
  history.A[1].emit('error',Error('startup'))
  history.A[1].exit()
  tick(2399)
  assert.equal(history.A.length,2)
  const closing=pool.close()
  b.exit()
  await closing
  tick(60000)
  assert.equal(history.A.length,2)
  assert.equal(pool.count(),0)
})
