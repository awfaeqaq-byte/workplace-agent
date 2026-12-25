// Independent, loopback-only reference endpoint. Never forwards any data.
import {createServer} from 'node:http'
import {createHash,randomBytes} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {once} from 'node:events'
export async function openTicketService({secret,port=0}){
  if(!secret||secret.length<16)throw Error('请先设置 NEXUS_BRIDGE_TOKEN。')
  const actions=new Map(),calls=[]
  const tickets=new Map(),customers=new Map()
  const state={mode:'normal'}
  const server=createServer(async(req,res)=>{
    const send=(status,body={})=>{
      res.writeHead(status,{'content-type':'application/json'})
      res.end(JSON.stringify(body))
    }
    if(req.headers.authorization!=='Bearer '+secret)return send(401)
    const path=req.url
    calls.push({method:req.method,path})
    if(req.method==='GET'&&path.startsWith('/actions/')){
      const hit=actions.get(path.slice('/actions/'.length))
      return hit?send(200,state.mode==='wrong'?{...hit.receipt,target:'WRONG'}:hit.receipt):send(404)
    }
    if(req.method!=='POST')return send(405)
    if(state.mode==='redirect'){res.writeHead(307,{location:'/forbidden'});res.end();return}
    let raw=''
    for await(const chunk of req){
      raw+=chunk.toString()
      if(raw.length>4096)return send(413)
    }
    let body
    try{body=JSON.parse(raw)}catch{return send(400)}
    const {id,target,kind,message,digest}=body
    const expected=createHash('sha256').update(JSON.stringify({kind,target,message})).digest('hex')
    if(!id||id!==req.headers['idempotency-key']||expected!==digest)return send(400)
    const items=kind==='ticket_note'&&path==='/tickets/'+target+'/notes'?tickets:
      kind==='crm_followup'&&path==='/customers/'+target+'/follow-ups'?customers:null
    if(!items)return send(404)
    const previous=actions.get(id)
    if(previous)return previous.receipt.digest===digest?send(200,previous.receipt):send(409)
    const status=state.mode==='reject'?'rejected':state.mode==='pending'?'pending':'confirmed'
    const receipt={id,target,kind,digest,status,receipt:'R-'+randomBytes(6).toString('hex')}
    actions.set(id,{receipt,body})
    if(status==='confirmed')items.set(target,[...items.get(target)??[],{id,message}])
    if(state.mode==='timeout')return
    if(state.mode==='wrong')return send(201,{...receipt,target:'WRONG'})
    send(201,receipt)
  })
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  return {base,state,calls,tickets,customers,actions,close:async()=>{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
  }}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const fixture=await openTicketService({secret:process.env.NEXUS_BRIDGE_TOKEN,port:Number(process.env.NEXUS_BRIDGE_PORT||4549)})
  console.log('本机测试工单与客户跟进服务已启动',fixture.base)
}
