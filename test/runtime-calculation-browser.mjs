// Exercise one live calculation through chat, including file replacement while
// a worker cannot take its lease, a lost acknowledgement and a second window.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {withTestWorkbench} from './meeting-server.mjs'
import {workspaceStamp} from '../shared/workspace-stamp.ts'

async function until(check){
  const deadline=performance.now()+16000
  while(performance.now()<deadline){
    const result=await check()
    if(result)return result
    await wait(120)
  }
  assert.fail('等待本机复算超时')
}

await withTestWorkbench(async({p,root,api,btn,ctx,session,pairHome,testDataDir,clip})=>{
  assert.ok(testDataDir.startsWith(resolve('.local/research-db-')))
  process.env.NEXUS_DATA_DIR=testDataDir
  const {localRoot,connection}=await import('../server/postgres.ts')
  assert.equal(localRoot,testDataDir)
  const db=new pg.Client({...await connection(),application_name:'isolated calculation browser test'})
  const name='本周设备报价.csv'
  const edit=async(cost,version)=>{
    const text='设备,报价(元)\n机械臂甲,'+cost+'\n机械臂乙,85190'
    return (await api('studio/files',version?{op:'edit',name,text,version,confirmed:true}:{op:'new',name,text})).file.version
  }
  let version=await edit(127640)
  const {id}=await api('studio',{op:'create',key:randomUUID(),input:{
    goal:'合计报价(元)',mode:'agent',model:'rules',source:{kind:'file',name,version}}})
  const run=await until(async()=>{
    const r=(await api('studio')).runs.find(row=>row.id===id)
    return r&&!['queued','running'].includes(r.status)&&r
  })
  assert.equal(run.status,'done',run.issue)
  await api('studio',{op:'save',id,rev:run.rev,title:'设备采购报价合计',description:'不应在主对话下载的说明'})
  const skill=(await api('studio')).skills[0]
  const {id:watch}=await api('studio/watch',{op:'track',key:randomUUID(),skill:skill.id,skillRev:skill.rev,
    name,version,interval:1440,confirmed:true})
  const path='/v1/studio/watch?id='+watch
  const headers={'x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session)}
  const detail=async()=>{
    const res=await ctx.request.get(root+path,{headers})
    assert.equal(res.status(),200)
    assert.match(res.headers()['cache-control'],/no-store/)
    const row=await res.json()
    assert.equal(row.id,watch)
    assert.doesNotMatch(JSON.stringify(row),/不应在主对话|机械臂甲|机械臂乙|digest|version|identity|request/)
    return row
  }
  await until(async()=>(await detail()).checked===1)
  for(const bad of [{'x-session-revision':String(session.rev)}, {...headers,'x-session-revision':'0'},
    {...headers,'x-workspace-scope':'mismatch'}])
    assert.equal((await ctx.request.get(root+path,{headers:bad})).status(),409)
  const reads=[],writes=[]
  p.on('request',request=>{
    const url=new URL(request.url())
    if(url.origin!==root||!url.pathname.startsWith('/v1/'))return
    if(request.method()==='GET')reads.push(url.pathname+url.search)
    else if(url.pathname==='/v1/studio/watch')writes.push(request.postDataJSON().op)
    else if(url.pathname==='/v1/studio'||url.pathname==='/v1/chat/send')writes.push(url.pathname)
  })
  await pairHome()
  const input=p.getByLabel('给管家发消息',{exact:true})
  const draft='核对后再向采购负责人汇报'
  await input.fill(draft)
  await btn('任务进度').click()
  const list=p.getByRole('dialog',{name:'任务进度',exact:true})
  await list.locator('.rt-link').filter({hasText:'自动复算'}).click()
  const card=p.getByRole('region',{name:'复算详情',exact:true})
  await card.getByText('212830',{exact:true}).waitFor({timeout:3500})
  assert.equal(p.url(),root+'/#/home')
  assert.ok(reads.includes(path))
  assert.deepEqual(writes,[])
  await db.connect()
  try{
    await db.query('BEGIN')
    await db.query('SELECT id FROM studio_watches WHERE id=$1 FOR UPDATE',[watch])
    version=await edit(72640,version)
    assert.equal((await detail()).output,undefined)
    await card.getByText(/底稿已更新/).waitFor({timeout:3000})
    assert.doesNotMatch(await card.innerText(),/212830/)
    assert.equal(await card.getByRole('button',{name:'已查看'}).count(),0)
  }finally{
    await db.query('ROLLBACK')
    await db.end()
  }
  await card.getByText('157830',{exact:true}).waitFor({timeout:9500})
  await p.setViewportSize({width:360,height:800})
  await clip('runtime-inchat-calculation',card)
  assert.equal((await detail()).unread,true)
  const action=root+'/v1/studio/watch'
  await p.route(action,async route=>{
    const result=await route.fetch({maxRetries:0})
    assert.equal(result.status(),200)
    await route.abort('failed')
  },{times:1})
  await card.getByRole('button',{name:'已查看'}).click()
  await card.getByRole('button',{name:'已查看'}).waitFor({state:'detached'})
  await card.getByText('157830',{exact:true}).waitFor()
  assert.equal((await detail()).unread,false)
  assert.deepEqual(writes,['readWatch'])
  await card.getByRole('button',{name:'停止复算'}).click()
  const confirm=p.getByRole('dialog',{name:'停止这项持续复算？'})
  await confirm.waitFor()
  version=await edit(81930,version)
  await confirm.waitFor({state:'hidden',timeout:4500})
  await card.getByText('167120',{exact:true}).waitFor({timeout:9500})
  assert.equal((await detail()).status,'waiting')
  await btn('关闭此操作').click()
  assert.equal(await input.inputValue(),draft)
  await btn('管家提醒').click()
  await p.locator('.nt-center a[href="#/studio?watch='+watch+'"]').click()
  await card.getByText('167120',{exact:true}).waitFor()
  await card.getByRole('button',{name:'停止复算'}).click()
  await confirm.getByRole('button',{name:'确认停止'}).click()
  await card.getByText('已停止',{exact:true}).waitFor()
  const stopped=await detail()
  assert.equal(stopped.status,'stopped')
  assert.equal(stopped.output,undefined)
  assert.doesNotMatch(await card.innerText(),/167120/)
  assert.deepEqual(writes,['readWatch','stopWatch'])
  await api('studio/watch',{op:'forgetWatch',id:watch,rev:stopped.rev})
  await card.getByRole('alert').waitFor({timeout:3500})
  assert.doesNotMatch(await card.innerText(),/设备报价|157830|167120/)
  assert.equal(p.url(),root+'/#/home')
  assert.equal(await input.inputValue(),draft)
  assert.ok(!reads.some(url=>/^\/v1\/studio(?:\?|$)/.test(url)),'只读取所选复算，不能下载整个执行中心')
  console.log('PASS 两次换版、单项读取、只读恢复、过期确认关闭、同号停止、撤回结果与保留聊天草稿')
},{codex:true})
