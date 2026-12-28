// Imported only by test/service-workers.mjs and only in its private process
// tree. Stall a real worker after it has already completed a database poll.
import {existsSync,unlinkSync,appendFileSync} from 'node:fs'
import {join} from 'node:path'

const id=process.env.NEXUS_WORKER_ID
const target=process.env.NEXUS_DATA_DIR
if(id==='A'&&target&&process.env.NEXUS_TEST_STALL===target){
  const stall=join(target,'stall.next')
  appendFileSync(join(target,'started.log'),'A\n')
  const poll=setInterval(()=>{
    if(!existsSync(stall))return
    unlinkSync(stall)
    clearInterval(poll)
    // Bound this even if supervision is broken or the test is interrupted.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,28_000)
  },40).unref()
}
