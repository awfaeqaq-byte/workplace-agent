import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import type {Pool} from 'pg'

const at="clock_timestamp()+interval '750 milliseconds'"
const deadlines={
  device:`UPDATE team_devices SET expires_at=${at} WHERE id=$1 RETURNING expires_at AS until`,
  job:`UPDATE live_jobs SET ready_at=${at} WHERE id=$1 RETURNING ready_at AS until`,
  ticket:`UPDATE live_handoffs SET expires=${at} WHERE id=$1 RETURNING expires AS until`,
  preview:`UPDATE live_handoffs SET updated=${at}-interval '10 minutes' WHERE id=$1
    RETURNING updated+interval '10 minutes' AS until`
}
const locks={
  file:'SELECT pg_backend_pid() AS pid FROM work_files WHERE name=$1 FOR UPDATE',
  event:'SELECT pg_backend_pid() AS pid FROM bridge_events WHERE job=$1 FOR UPDATE',
  job:'SELECT pg_backend_pid() AS pid FROM live_jobs WHERE id=$1 FOR UPDATE',
  ticket:'SELECT pg_backend_pid() AS pid FROM live_handoffs WHERE id=$1 FOR UPDATE'
}

// Hold an unchanged tuple and prove another transaction reached the row lock
// before expiry. The caller can place the lock before a request or on delivery.
export async function crossDeadline<T>(pool:Pool,deadline:[keyof typeof deadlines,string],
  lock:[keyof typeof locks,string],run:(acquire:()=>Promise<void>)=>Promise<T>){
  const c=await pool.connect()
  const acquired=Promise.withResolvers<{pid:number;until:Date}>()
  const result=run(async()=>{
    const {rows:[{until}]}=await c.query<{until:Date}>(deadlines[deadline[0]],[deadline[1]])
    await c.query('BEGIN')
    const {rows:[{pid}]}=await c.query(locks[lock[0]],[lock[1]])
    acquired.resolve({pid,until})
  })
  try{
    const {pid,until}=await Promise.race([acquired.promise,result.then(()=>assert.fail('未到达预定的锁等待点'))])
    for(;;){
      const {rows:[row]}=await pool.query(`SELECT clock_timestamp()<$1::timestamptz AS current,
        EXISTS(SELECT 1 FROM pg_stat_activity WHERE $2=ANY(pg_blocking_pids(pid))) AS blocked`,[until,pid])
      assert.ok(row.current,'请求应当在有效期内到达行锁')
      if(row.blocked)break
      await wait(5)
    }
    await c.query('SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp()))+0.02)',[until])
  }finally{
    await c.query('ROLLBACK')
    c.release()
    await result
  }
  return result
}
