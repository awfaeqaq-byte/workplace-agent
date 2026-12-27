import {resolve} from 'node:path'
import {once} from 'node:events'
import {openHub} from './hub.ts'

async function run(){
  const [action,name,...extra]=process.argv.slice(2)
  if(extra.length||!(action==='serve'&&name===undefined||(action==='invite'||action==='revoke')&&name))
    throw Error('用法　node server/peers/hub-cli.ts serve | invite NAME | revoke NAME')
  const dir=resolve(process.env.NEXUS_HUB_DIR||'.local/peer-hub')
  const port=process.env.NEXUS_HUB_PORT??'4588'
  if(action==='serve'&&(!/^\d{4,5}$/.test(port)||Number(port)<1024||Number(port)>65535))
    throw Error('请指定 1024 至 65535 之间的中继端口。')

  const hub=openHub(dir)
  try{
    if(action==='invite')console.log(hub.invite(name))
    else if(action==='revoke'){hub.revoke(name);console.log('已撤销该成员，并清除相关工单。')}
    else{
      hub.server.listen(Number(port),'127.0.0.1')
      await once(hub.server,'listening')
      console.log('Nexus 小组中继已就绪　http://127.0.0.1:'+port+'　请通过 HTTPS 反向代理接入。')
      await new Promise<void>(done=>{
        process.once('SIGINT',done)
        process.once('SIGTERM',done)
      })
    }
  }finally{await hub.close()}
}

process.umask(0o077)
run().catch((e:unknown)=>{
  console.error(e instanceof Error?e.message:'中继无法启动。')
  process.exitCode=1
})
