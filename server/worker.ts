import pg from 'pg'
import {setTimeout as delay} from 'node:timers/promises'
import {connection} from './postgres.ts'
import {workOnce} from './runner.ts'

const pool=new pg.Pool({...await connection(),application_name:'Nexus Worker',max:3})
pool.on('error',()=>console.warn('Worker 数据库连接中断'))
let active=true,failures=0
let progress=0
function report(value:'ready'|{pulse:number;health:string;progress:number}){
  if(process.connected)process.send?.(value,err=>{if(err)active=false})
}
process.on('message',message=>{
  if(message==='stop'){active=false;return}
  if(!active||!message||typeof message!=='object'||!('pulse' in message)||typeof message.pulse!=='number')return
  report({pulse:message.pulse,progress,health:failures>=3?'degraded':'ready'})
})
for(const event of ['disconnect','SIGINT','SIGTERM'] as const)process.on(event,()=>{active=false})
try{
  await pool.query('SELECT 1')
  report('ready')
  while(active){
    try{
      const worked=await workOnce(pool,'Worker '+(process.env.NEXUS_WORKER_ID||process.pid))
      failures=0
      progress++
      if(!worked)await delay(280)
    }catch{
      progress++
      if(++failures===1)console.error('后台执行暂时不可用，稍后重试。')
      if(active)await delay(1400)
    }
  }
}finally{
  await pool.end()
  if(process.connected)process.disconnect()
}
