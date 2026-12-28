// An isolated protocol peer. No tokens, external HTTP calls or production data.
import {createServer} from 'node:http'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
export async function launchPeer(){
  const calls=[],prompts=[],methods=[]
  let revision=1,mode='normal',listenOnly=false
  const server=createServer(async(req,res)=>{
    const parts=[]
    for await(const part of req)parts.push(part)
    if(req.method!=='POST'){res.writeHead(405).end();return}
    const data=JSON.parse(Buffer.concat(parts).toString())
    const send=(body)=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(body))
    if(req.url==='/chat/completions'){
      prompts.push(data)
      if(mode==='broken')return send({choices:[]})
      if(mode==='length')return send({choices:[{message:{content:'尚未完成的回答'},finish_reason:'length'}]})
      const content=mode==='tool'?'':mode==='review'?'B 仓周五确认 24 套 [D]。另 6 套调拨待采购核实 [D]。':
        mode==='evidence'?'需对照本轮记录核实停机原因 [D]。':JSON.stringify({action:'inspect'})
      return send({choices:[{message:mode==='tool'?{tool_calls:[{}]}:{content},finish_reason:'stop'}]})
    }
    if(req.url!=='/mcp'){res.writeHead(404).end();return}
    const {id,method,params}=data
    methods.push(method)
    const ok=result=>send({jsonrpc:'2.0',id,result})
    if(method==='initialize')return ok({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'local-warehouse',version:'1.0'}})
    if(method==='notifications/initialized'){res.writeHead(202).end();return}
    if(method==='tools/list'){
      const tool={name:'inventory',description:'查库存 v'+revision,inputSchema:{type:'object',properties:{
        sku:{type:'string',minLength:2},warehouse:{type:'string',enum:['A','B']},qty:{type:'integer',minimum:1},
        flags:{type:'array',items:{type:'boolean'}}},required:['sku'],additionalProperties:false}}
      return ok(params?.cursor?{tools:[tool]}:{tools:[{...tool,name:'unlisted'}],nextCursor:'2'})
    }
    if(method==='tools/call'){
      if(listenOnly)throw Error('Unexpected remote action')
      calls.push(params)
      if(mode==='lost'){req.socket.destroy();return}
      if(mode==='slow')await new Promise(resolve=>setTimeout(resolve,500))
      if(mode==='error')return ok({isError:true,content:[{type:'text',text:'无此库存'}]})
      const value={sku:params.arguments.sku,available:37,receipt:'warehouse-'+calls.length}
      return ok({content:[{type:'text',text:'库存查询成功'}],structuredContent:value})
    }
    res.writeHead(405).end()
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const origin='http://127.0.0.1:'+server.address().port
  const dir=await mkdtemp(join(tmpdir(),'nexus-peer-'))
  const path=join(dir,'test-integrations.json')
  const actors=['director','lin','buyer']
  const services={models:[{id:'lab',title:'模型协议测试端',endpoint:origin+'/chat/completions',actors,model:'lab-test'}],
    mcp:[{id:'warehouse',title:'仓库协议测试端',endpoint:origin+'/mcp',actors,tools:['inventory']}]}
  await writeFile(path,JSON.stringify(services),{mode:0o600})
  return {path,calls,methods,prompts,services,origin,setMode(m){mode=m},change(){revision++},block(){listenOnly=true},
    async close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true})}}
}
