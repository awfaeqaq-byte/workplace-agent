/**
 * Run with "node --test test/agent-http.mjs" against an already running local
 * Nexus. One new cookie, two independent window IDs, exactly one workspace
 * start. No model request, external navigation, control of other sessions, or
 * service restart. Switching identity performs normal workspace teardown.
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'

const port=Number(process.env.NEXUS_AUDIT_PORT||4321)
assert.ok(Number.isSafeInteger(port)&&port>=1024&&port<=65535)
const agent='workspace/'
const stamp=s=>({id:s.id,epoch:s.epoch})
const code=s=>Buffer.from(s).toString('base64')
const elapsed=t=>Math.round(performance.now()-t)+' ms'

test('WSL 工作区 · 独立会话、抢回、文件、终端和切换身份清理',{timeout:140_000},async t=>{
  let cookie='',rev=0,owned='',attempted=false,retired=false
  const a=randomUUID(),b=randomUUID()
  const name='验收-'+randomUUID().slice(0,8)+'.csv'
  const csv='item,count\nAlpha,3\n乙仓,5\n'
  const section=async(title,fn)=>{
    const started=performance.now()
    const note=await fn()
    t.diagnostic('✓ '+title+' · '+elapsed(started)+(note?' · '+note:''))
  }

  // No ambient cookie jar, HTTP proxies, redirects, cookie logging or disk I/O.
  function call(path,body,client=a,revision=rev){
    const data=body===undefined?null:Buffer.from(JSON.stringify(body))
    const headers={
      ...(cookie?{cookie}:{}),...(revision?{'x-session-revision':String(revision)}:{}),
      ...(client?{'x-workspace-client':client}:{}),
      ...(data?{'content-type':'application/json','content-length':String(data.length)}:{})
    }
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,agent:false,path:'/v1/'+path,
        method:data?'POST':'GET',headers,signal:AbortSignal.timeout(20_000)},res=>{
        const parts=[]
        res.on('error',reject)
        res.on('data',part=>parts.push(part))
        res.on('end',()=>{
          const raw=Buffer.concat(parts)
          let value
          if(/^application\/json/i.test(res.headers['content-type']||'')){
            try{value=JSON.parse(raw.toString())}catch{return reject(Error('本机返回了无效的 JSON'))}
          }
          resolve({status:res.statusCode,value,raw,headers:res.headers})
        })
      })
      req.once('error',reject)
      req.end(data??undefined)
    })
  }
  async function check(path,body,status=200,client=a,revision=rev){
    const r=await call(path,body,client,revision)
    assert.equal(r.status,status,path+' 返回 '+r.status+' '+(r.value?.message||''))
    if(status===404)assert.deepEqual(r.value,{})
    return r
  }
  const api=async(path,body,status,client,revision)=>(await check(agent+path,body,status,client,revision)).value
  const state=(client=a)=>api('state',undefined,200,client)
  const op=(s,action,client=a,status=200)=>api('control',{...stamp(s),op:action},status,client)
  const cmd=(s,command,client=a,status=200)=>api('command',{...stamp(s),command},status,client)
  const input=(s,value,client=a,status=200)=>api('input',{...stamp(s),input:value},status,client)
  const upload=(s,name,base64,client=a,status=200)=>api('upload',{...stamp(s),name,base64},status,client)
  const file=()=>agent+'file?'+new URLSearchParams({id:owned,name})
  const frame=async(client=a)=>{
    const r=await check(agent+'frame?id='+owned,undefined,200,client)
    assert.match(r.headers['content-type'],/^image\/jpeg/)
    assert.match(r.headers['cache-control'],/no-store/)
    assert.equal(r.headers['cross-origin-resource-policy'],'same-origin')
    assert.ok(r.raw.length>512&&r.raw.length<=8*1024*1024)
    assert.deepEqual([...r.raw.subarray(0,3)],[255,216,255])
    assert.deepEqual([...r.raw.subarray(-2)],[255,217])
    return r.raw
  }
  async function switchTo(actor){
    const before=rev
    const response=await check('demo/actor',{actor})
    assert.equal(response.value.actor,actor)
    rev=response.value.rev
    assert.equal(rev,before+1)
  }
  async function checkGone(client){
    await api('state',undefined,404,client)
    await check(file(),undefined,404,client)
    await check(agent+'frame?id='+owned,undefined,404,client)
  }
  const health=(await check('health')).value
  assert.deepEqual([health.application,health.database,health.mode],['nexus-workbench','PostgreSQL','local-demo'])
  const session=await check('session')
  assert.equal(session.value.actor,'director')
  const fresh=session.headers['set-cookie']?.find(s=>/^nexus_demo_[a-z0-9]+=[0-9a-f]{64};/i.test(s))
  assert.ok(fresh,'只允许运行在新分配的演示会话中')
  cookie=fresh.split(';')[0]
  rev=session.value.rev
  await api('state',undefined,404)
  let ready,first,second
  try{
    await section('仅创建一台隔离电脑，等待本机起始页',async()=>{
      attempted=true
      const initial=await api('start',{})
      owned=initial.id
      assert.ok(owned)
      const start=performance.now()
      ready=initial
      while(ready.state==='starting'){
        assert.ok(performance.now()-start<65_000,'工作区初始化超时')
        await sleep(220)
        ready=await state()
        assert.equal(ready.id,owned)
      }
      assert.equal(ready.state,'idle',ready.status)
      assert.equal(ready.owner,'agent')
      assert.equal(ready.running,false)
      assert.match(ready.isolation,/Linux/)
      assert.equal(ready.url,'https://start.nexus.test/')
      assert.deepEqual([ready.width,ready.height],[1120,720])
      assert.deepEqual(ready.files,[])
      assert.equal(ready.terminal,'')
      return ready.title+' · '+ready.isolation
    })

    await section('双窗口并发画面与无控制权拒绝',async()=>{
      const frames=await Promise.all([frame(),frame(b),frame(),frame(b)])
      await cmd(ready,'pwd',a,409)
      await upload(ready,name,code(csv),b,409)
      await api('state',undefined,409,b,rev+10)
      await api('state',undefined,400,null)
      assert.equal((await state(b)).id,owned)
      return '4 张有效 JPEG，首帧 '+frames[0].length+' B'
    })

    await section('窗口 A 接管，真实浏览器键盘输入，未提交',async()=>{
      first=await op(ready,'take')
      assert.deepEqual([first.mine,first.owner,first.state,first.epoch],[true,'human','paused',ready.epoch+1])
      assert.equal((await state(b)).mine,false)
      await op(ready,'take',b,409)
      await input(first,{type:'key',key:'Tab'})
      const before=await frame()
      await input(first,{type:'text',text:'LOCAL AUDIT · 仅本机录入'})
      await sleep(160)
      const after=await frame()
      assert.equal(before.equals(after),false,'键入后可见画面未发生变化')
      await input(first,{type:'key',key:'Control+a'})
      await input(first,{type:'key',key:'Backspace'})
      assert.equal((await state()).url,ready.url)
    })

    await section('上传与下载字节一致，重名、超限与非文本被拒绝',async()=>{
      const uploaded=await upload(first,name,code(csv))
      assert.deepEqual(uploaded.files,[{name,size:Buffer.byteLength(csv)}])
      const response=await check(file(),undefined,200,b)
      assert.deepEqual(response.raw,Buffer.from(csv))
      assert.ok(response.headers['content-disposition'].includes(encodeURIComponent(name)))
      assert.match(response.headers['cache-control'],/no-store/)
      await upload(first,name,code('same name'),a,422)
      await upload(first,'sample.bin',code('file'),a,422)
      await upload(first,'oversize.txt',Buffer.alloc(400*1024+1,65).toString('base64'),a,422)
      await upload(first,'reject.txt',code('密码：测试占位'),a,422)
      assert.deepEqual((await state()).files,uploaded.files)
      return Buffer.byteLength(csv)+' B'
    })

    await section('终端实算、中文文件、只读管道与命令边界',async()=>{
      assert.match((await cmd(first,'pwd')).terminal,/\/work\s*$/)
      assert.match((await cmd(first,'calc (17+3)*2')).terminal,/\n40\s*$/)
      assert.match((await cmd(first,'cat '+name+' | wc -l')).terminal,/\n\s*3\s*$/)
      assert.match((await cmd(first,'cat '+name+' | grep 乙仓')).terminal,/\n乙仓,5\s*$/)
      await cmd(first,'help',a,422)
      assert.deepEqual((await check(file())).raw,Buffer.from(csv))
      return '/work · 40 · 3 行 · 乙仓,5'
    })

    await section('窗口 B 抢回后，旧代次和当前代次的非持有人都被拒绝',async()=>{
      await op(first,'release',b,409)
      second=await op(first,'take',b)
      assert.deepEqual([second.mine,second.epoch],[true,first.epoch+1])
      assert.equal((await state(a)).mine,false)
      await cmd(first,'pwd',a,409)
      await cmd(second,'pwd',a,409)
      await input(second,{type:'text',text:'旧窗口'},a,409)
      await upload(second,'stale.txt',code('old'),a,409)
      await op(second,'release',a,409)
      await op(first,'close',a,409)
      assert.match((await cmd(second,'cat '+name,b)).terminal,/\n乙仓,5\s*$/)
      await frame(b)
    })

    await section('A 再次接管，停止换代，交还后文件保留',async()=>{
      const third=await op(second,'take',a)
      assert.equal(third.epoch,second.epoch+1)
      await op(second,'release',b,409)
      const stopped=await op(third,'stop')
      assert.equal(stopped.epoch,third.epoch+1)
      assert.equal(stopped.running,false)
      await cmd(third,'pwd',a,409)
      const released=await op(stopped,'release')
      assert.deepEqual([released.state,released.owner,released.mine],['idle','agent',false])
      await cmd(released,'pwd',a,409)
      assert.deepEqual((await check(file())).raw,Buffer.from(csv))
      return 'epoch '+ready.epoch+' → '+released.epoch
    })

    await section('换身份触发销毁，旧修订被拒绝，切回演示员仍无原文件、画面和控制权',async()=>{
      const active=await op(await state(),'take',b)
      const old=rev
      await switchTo('lin')
      await api('state',undefined,409,b,old)
      await checkGone(b)
      await op(active,'release',b,404)
      await switchTo('director')
      await checkGone(a)
      await cmd(active,'pwd',b,404)
      retired=true
      return 'director → lin → director'
    })
  }finally{
    // No more start calls. On failure close only the workspace of this
    // invocation's unique cookie, using its current id and control generation.
    if(attempted&&!retired){
      const latest=(await check('session')).value
      rev=latest.rev
      const r=await call(agent+'state')
      if(r.status===200){
        assert.ok(r.value?.id&&(!owned||r.value.id===owned),'遇到其他工作区，拒绝清理')
        const closed=await op(r.value,'close')
        assert.equal(closed.state,'closed')
        await api('state',undefined,404)
        t.diagnostic('已关闭本次测试创建的隔离工作区')
      }else assert.equal(r.status,404)
    }
  }
})
