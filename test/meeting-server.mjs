// Test-only process. Do not attach to an existing workbench or default data.
import {access,mkdir,mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {useLegacyDesktopSession} from './fixtures/legacy-desktop-session.mjs'

export async function withTestWorkbench(check,{codex=false,desktopFixture=false,legacyDesktop=false,studioPeer,ticketPeer}={}){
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
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('NEXUS_')))
  if(ticketPeer){
    assert.match(ticketPeer.base,/^http:\/\/127\.0\.0\.1:\d+$/)
    assert.match(ticketPeer.secret,/^[a-f0-9]{64}$/)
    env.NEXUS_BRIDGE_TOKEN=ticketPeer.secret
    env.NEXUS_BRIDGE_CONFIG=resolve(dir,'test-bridge.json')
    await writeFile(env.NEXUS_BRIDGE_CONFIG,JSON.stringify({base:ticketPeer.base,name:'本机工单服务',
      tokenEnv:'NEXUS_BRIDGE_TOKEN',kinds:['ticket_note'],actors:['director']}),{flag:'wx',mode:0o600})
  }
  if(studioPeer){
    // Allow only the explicitly supplied, ephemeral model peer. Keep real integrations out.
    assert.match(studioPeer.origin,/^http:\/\/127\.0\.0\.1:\d+$/)
    const {models}=studioPeer.services
    assert.deepEqual(models.map(m=>m.endpoint),[studioPeer.origin+'/chat/completions'])
    env.NEXUS_INTEGRATIONS=resolve(dir,'test-integrations.json')
    await writeFile(env.NEXUS_INTEGRATIONS,JSON.stringify({models}),{mode:0o600,flag:'wx'})
  }
  const desktopPages=desktopFixture==='choice'?'./fixtures/desktop-choice-pages.mjs':
    desktopFixture==='options'?'./fixtures/desktop-agent-options.mjs':'./fixtures/desktop-pages.mjs'
  if(codex){
    const stub=resolve(dir,'fixture.cjs')
    const fixture=new URL(desktopPages,import.meta.url)
    await writeFile(stub,desktopFixture?`#!${process.execPath}\nimport(${JSON.stringify(fixture.href)})\n`:`#!${process.execPath}
if(process.argv[2]==='login')process.exit(0)
const prompt=require('node:fs').readFileSync(0,'utf8')
// Two exact first-turn choices for the Home and task-history tests. These
// turns only propose drafts. Reject any unexpected page or image attachment.
if(process.argv.includes('--output-schema')&&process.argv.includes('read-only')&&prompt.includes('你是 Nexus 云电脑管家')){
  const input=JSON.parse(JSON.parse(prompt.split('\\n').at(-1)).at(-1).content)
  const action=input.goal==='帮我盯一下二号线机械臂的运行情况，结合最新报价评估是否值得更换。'?'watch':
    input.goal==='按产线汇总停机分钟，看看哪条产线停机最久。'?'studio':undefined
  if(action){
    if(input.page||input.history||process.argv.includes('--image'))process.exit(4)
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({action,target:''})}}))
    console.log(JSON.stringify({type:'turn.completed'}))
    process.exit(0)
  }
}
if(prompt.includes('给我一句问候，说明你的云电脑能做什么')&&!prompt.includes('JSON Schema')&&
  (!prompt.includes('你有自己的云电脑')||prompt.includes('价格.csv')||prompt.includes('echo started')))process.exit(3)
const desk=prompt.includes('用 Python 计算价格.csv 的合计，生成汇总.txt')&&prompt.includes('单次操作')&&prompt.includes('JSON Schema')
if(!desk&&!prompt.includes('给我一句问候')||!process.argv.includes('read-only'))process.exit(2)
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:desk?JSON.stringify({"action":"run","summary":"计算价格合计，保存到汇总.txt。","value":"python3 - <<'PY'\\nfrom pathlib import Path\\nn=sum(map(int,Path('价格.csv').read_text().splitlines()))\\nwith open('汇总.txt','x') as f: f.write(str(n))\\nprint('合计',n)\\nPY"}):prompt.includes('识别用户最新一句工作的资料来源')?JSON.stringify({desk:'general',action:'answer'}):prompt.includes('JSON Schema')?JSON.stringify({action:'none',target:''}):'祝你今天工作顺利。'}}))
console.log(JSON.stringify({type:'turn.completed'}))
`,{mode:0o700,flag:'wx'})
    Object.assign(env,{NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:stub})
  }
  const preload=desktopFixture?['--import',new URL(desktopPages,import.meta.url).href]:[]
  const service=spawn(process.execPath,[...preload,'server/main.ts'],{stdio:['ignore','inherit','inherit'],env:{
    ...env,NEXUS_PORT:String(port),NEXUS_UI_DIR:build,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_DATA_DIR:dir,NEXUS_LIVE_MODEL:'0'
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
    if(legacyDesktop)await useLegacyDesktopSession(ctx,root)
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
    const pairHome=async()=>{
      assert(codex)
      const {pid,instance}=JSON.parse(await readFile(resolve(dir,'service.json'),'utf8'))
      assert.equal(pid,service.pid)
      const id=randomBytes(24).toString('hex')
      await writeFile(resolve(dir,'.codex-pair-'+instance+'-'+id),'',{mode:0o600,flag:'wx'})
      await p.goto(root+'/codex-pair/'+id+'?to=home')
      await p.waitForURL(root+'/#/home')
    }
    await check({root,out,browser,ctx,p,api,btn,settled,clip,session,pairHome,testDataDir:resolve(dir)})
    assert.deepEqual(errors,[])
  }finally{
    await browser?.close()
    if(service.exitCode===null)service.kill('SIGTERM')
    await closed
  }
}
