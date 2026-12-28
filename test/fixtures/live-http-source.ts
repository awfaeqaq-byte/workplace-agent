import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {fetchOnce} from '../../server/agent/network.ts'
import type {Network} from '../../server/live/sources.ts'

// Keep the public URL checks, real HTTP stream, decompression and cancellation.
// Only this injected transport sees the loopback socket. No system DNS lookup.
export const sourceRoot='https://line.acme.org'
export type Reply={body:string|Buffer;mime?:string;status?:number;location?:string;encoding?:string;stall?:boolean}
export async function openSource(){
  const replies=new Map<string,Reply>()
  const hits:string[]=[],closed:string[]=[]
  const server=createServer((req,res)=>{
    const path=req.url!
    hits.push(path)
    const reply=replies.get(path)??{body:'',status:404}
    res.writeHead(reply.status??200,{'content-type':reply.mime??'text/csv',
      ...(reply.location?{location:reply.location}:{}),...(reply.encoding?{'content-encoding':reply.encoding}:{})})
    if(reply.stall){
      res.once('close',()=>closed.push(path))
      res.write(reply.body)
    }else res.end(reply.body)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  const network:Network={
    resolve:async host=>{
      assert.equal(host,new URL(sourceRoot).hostname)
      return '93.184.216.34'
    },
    read:async(url,_ip,method,accept,signal,consume)=>{
      assert.equal(url.origin,sourceRoot)
      const local=new URL('http://127.0.0.1:'+address.port)
      local.pathname=url.pathname
      local.search=url.search
      return fetchOnce(local,'127.0.0.1',method,accept,signal,consume)
    }
  }
  return {network,replies,hits,closed,close:async()=>{
    server.closeAllConnections()
    await new Promise<void>((ok,fail)=>server.close(e=>e?fail(e):ok()))
  }}
}
