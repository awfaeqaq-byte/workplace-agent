import pg from 'pg'
import { setTimeout as delay } from 'node:timers/promises'
import { connection } from './postgres.ts'
import { workOnce } from './runner.ts'

const pool=new pg.Pool({...await connection(),application_name:'Nexus Worker',max:3})
pool.on('error',e=>console.warn('Worker 数据库连接中断',e.message))
let active=true
process.on('message',message=>{ if(message==='stop') active=false })
process.on('disconnect',()=>{active=false})
process.on('SIGINT',()=>{active=false})
process.on('SIGTERM',()=>{active=false})
await pool.query('SELECT 1')
process.send?.('ready')
while(active){
  try{
    if(!await workOnce(pool,'Worker '+(process.env.NEXUS_WORKER_ID||process.pid))) await delay(280)
  }catch(e){
    console.error('后台执行异常',(e as Error).message)
    await delay(1400)
  }
}
await pool.end()
if(process.connected) process.disconnect()
