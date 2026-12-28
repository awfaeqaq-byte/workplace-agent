import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {join,relative,isAbsolute} from 'node:path'
import {tmpdir} from 'node:os'

// Run only with this suite's disposable profiles. Retain a real, retired PID
// record and put an unrelated listener on the old port before reopening.
// Let PostgreSQL validate its own file. Never overwrite a live record.
export async function restartWithBusyPort(profile,previous,stop,open){
  const path=relative(tmpdir(),profile)
  assert.ok(!isAbsolute(path)&&/^(?:nx-(?:ownership|db-recovery)-[\w-]+|nexus-endurance-[\w-]+[/\\]db)$/.test(path))
  assert.ok(Number.isInteger(previous)&&previous>=1024&&previous<=65535)
  const pid=join(profile,'pgdata','postmaster.pid')
  const stale=await readFile(pid)
  await stop()
  let arrivals=0
  const other=createServer(socket=>{arrivals++;socket.destroy()})
  await new Promise((ok,fail)=>other.once('error',fail).listen(previous,'127.0.0.1',ok))
  try{
    await writeFile(pid,stale,{flag:'wx',mode:0o600}).catch(async error=>{
      if(error.code!=='EEXIST')throw error
      assert.deepEqual(await readFile(pid),stale)
    })
    const active=await open()
    assert.ok(Number.isInteger(active)&&active!==previous,'database must use a different port')
    assert.equal(arrivals,0,'unrelated listener received a connection')
    assert.ok(other.listening)
  }finally{
    await new Promise(ok=>other.close(ok))
  }
}
