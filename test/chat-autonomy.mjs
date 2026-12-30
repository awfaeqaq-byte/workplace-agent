// Disposable, paired personal profile. No real model, site or user workspace.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({pairHome,p,root,btn,testDataDir,api})=>{
  const journal=join(testDataDir,'planning.log')
  await writeFile(journal,'')
  await writeFile(join(testDataDir,'fixture.cjs'),'#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs')
if(process.argv[2]==='login')process.exit(0)
const input=fs.readFileSync(0,'utf8')
const schema=JSON.parse(input.split('\n').find(line=>line.startsWith('{'))||'{}')
const route=!!schema.properties?.desk
const select=!!schema.properties?.action&&!route
const remembered=input.includes('我负责的是 Runtime')
if(/核对报价|登录网页|上传报价/.test(input))process.exit(1)
fs.appendFileSync(__dirname+'/planning.log',(route?'route':select?'tools':'chat')+':'+remembered+'\n')
const text=route?'{"desk":"general","action":"answer"}':select?'{"action":"none","target":""}':remembered?'你的职责是 Runtime。':'已收到。'
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
console.log(JSON.stringify({type:'turn.completed'}))
`)
  await pairHome()
  const input=p.getByLabel('给管家发消息',{exact:true})
  const send=async(text,path)=>{
    await input.fill(text)
    const [r]=await Promise.all([p.waitForResponse(res=>res.url()===root+'/v1/chat/'+path),input.press('Enter')])
    if(r.status()!==200)assert.fail(await r.text())
    await input.waitFor()
  }
  await send('明天上午九点提醒我核对报价','remind')
  const receipt=p.getByRole('link',{name:'查看、改期或取消提醒'})
  await receipt.waitFor()
  await send('明天上午九点提醒我核对报价','remind')
  await p.getByText(/没有重复创建/).waitFor()
  assert.equal((await api('companion')).items.filter(item=>item.remindAt).length,1)
  assert.equal(await readFile(journal,'utf8'),'')
  await receipt.last().click()
  const [cancel]=await Promise.all([p.waitForResponse(res=>res.url()===root+'/v1/companion'&&res.request().method()==='POST'),btn('取消提醒').click()])
  assert.equal(cancel.status(),200)
  assert.equal((await api('companion')).items.filter(item=>item.remindAt).length,0)
  const toggle=p.getByRole('checkbox',{name:'允许 Codex 引用记忆'})
  if(!await toggle.isVisible())await p.goto(root+'/#/companion')
  const [grant]=await Promise.all([p.waitForResponse(res=>res.url()===root+'/v1/companion'&&res.request().method()==='POST'),toggle.click()])
  assert.equal(grant.status(),200)
  await p.goto(root+'/#/home')
  for(const body of ['明天9:00提醒我登录网页','明天上午九点提醒我上传报价']){
    await input.fill(body)
    await p.getByText(/发送后直接在本机安排提醒/).waitFor()
    await send(body,'remind')
  }
  assert.equal((await api('companion')).items.filter(item=>item.remindAt&&item.localOnly).length,2)
  assert.equal(await readFile(journal,'utf8'),'')
  await send('我负责的是 Runtime','send')
  await p.getByText('你的职责是 Runtime。',{exact:true}).waitFor()
  await p.reload()
  await send('我负责什么','send')
  await p.getByText('你的职责是 Runtime。',{exact:true}).nth(1).waitFor()
  const events=(await readFile(journal,'utf8')).trim().split('\n')
  assert.deepEqual(events.slice(-3),['tools:true','route:true','chat:true'])
  console.log('通过 · 对话安排提醒、重发去重、改期入口取消、自动记忆、授权后的工具与资料规划')
},{codex:true})
