// Test-only process. Do not attach to an existing workbench or default data.
import {access,mkdir,mkdtempDisposable} from 'node:fs/promises'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'

export async function withTestWorkbench(check){
  const out='.local/research-check'
  await mkdir(out,{recursive:true})
  const build=process.env.NEXUS_UI_DIR ?? 'dist'
  await access(build+'/index.html')
  // Dispose only the fresh cluster owned by this run, after the server exits.
  // Screenshots and the acceptance report live outside this directory.
  await using temporary=await mkdtempDisposable('.local/research-db-')
  const dir=temporary.path
  const reserve=createServer()
  reserve.listen(0,'127.0.0.1')
  await once(reserve,'listening')
  const port=reserve.address().port
  await new Promise(resolve=>reserve.close(resolve))
  assert.notEqual(port,4321)
  const root='http://127.0.0.1:'+port
  const service=spawn(process.execPath,['server/main.ts'],{stdio:['ignore','inherit','inherit'],env:{
    ...process.env,NEXUS_PORT:String(port),NEXUS_UI_DIR:build,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_DATA_DIR:dir,NEXUS_LIVE_MODEL:'0'
  }})
  const closed=once(service,'exit')
  let browser
  try{
    for(let i=0;i<160;i++){
      if(service.exitCode!==null)throw Error('Test service exited.')
      if(await access(dir+'/service.json').then(()=>true,()=>false))break
      await wait(250)
    }
    browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
    const ctx=await browser.newContext({locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width:1350,height:1000},permissions:[],serviceWorkers:'block'})
    const p=await ctx.newPage(),errors=[]
    p.setDefaultTimeout(12000)
    p.on('pageerror',e=>errors.push(e.message))
    await ctx.route('**/*',route=>{
      if(new URL(route.request().url()).origin===root)return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    const session=await (await ctx.request.get(root+'/v1/session')).json()
    const api=async(path,data,status=200,client=ctx,rev=session.rev)=>{
      const res=await client.request.fetch(root+'/v1/'+path,{method:data?'POST':'GET',headers:{'x-session-revision':String(rev)},data,maxRedirects:0})
      if(res.status()!==status)throw Error(path+' expected '+status+', got '+res.status()+' '+(await res.text()).slice(0,100))
      return res.json()
    }
    const settled=async predicate=>{
      for(let i=0;i<140;i++){
        const jobs=(await api('live')).jobs
        if(jobs.some(j=>j.status==='failed'))throw Error('Live job read failed')
        const found=jobs.find(j=>j.status==='active'&&predicate(j))
        if(found)return found
        await wait(150)
      }
      throw Error('Live job not ready')
    }
    const btn=name=>p.getByRole('button',{name,exact:true})
    const clip=async(name,node)=>{
      await node.evaluate(el=>el.scrollIntoView({block:'center'}))
      await node.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
      assert.ok(await node.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
    }
    await check({root,out,browser,ctx,p,api,btn,settled,clip,session})
    assert.deepEqual(errors,[])
  }finally{
    await browser?.close()
    if(service.exitCode===null)service.kill('SIGTERM')
    await closed
  }
}
