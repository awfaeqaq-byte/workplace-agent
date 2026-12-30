import {withTestWorkbench} from './meeting-server.mjs'
import {join} from 'node:path'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'

// Real scoped pairing, chat, memory settings and server. The only model in
// this isolated workbench is a CLI fixture. Only record the processing phase.
await withTestWorkbench(async({pairHome,p,root,btn,testDataDir})=>{
  const bin=join(testDataDir,'fixture.cjs')
  await writeFile(bin,'#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs')
if(process.argv[2]==='login')process.exit(0)
if(process.argv[2]!=='exec'||!process.argv.includes('read-only'))process.exit(1)
const input=fs.readFileSync(0,'utf8')
const schema=JSON.parse(input.split('\n').find(line=>line.startsWith('{'))||'{}')
const route=!!schema.properties?.desk
const select=!!schema.properties?.action&&!route
const saved=input.includes('我叫星舟')
if((route||select)&&saved)process.exit(1)
const text=route?'{"desk":"general","action":"answer"}':select?'{"action":"none","target":""}':saved?'你叫星舟。':'我还不知道你的名字。'
fs.appendFileSync(__dirname+'/events',(route?'route':select?'tools':saved?'authorized':'empty')+'\n')
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
console.log(JSON.stringify({type:'turn.completed'}))
`)
  await pairHome()
  const go=async id=>p.goto(root+'/#/'+id)
  const checkbox=p.getByRole('checkbox',{name:'允许 Codex 引用记忆'})
  const change=async el=>{
    const [r]=await Promise.all([p.waitForResponse(res=>res.url()===root+'/v1/companion'&&res.request().method()==='POST'),el.click()])
    assert.equal(r.status(),200)
  }
  const message=async (expected,expired=false)=>{
    await go('home')
    const input=p.getByLabel('给管家发消息',{exact:true})
    if(expired)await p.getByText(/旧对话已隐藏/).waitFor()
    await p.getByText('联网就绪',{exact:true}).waitFor()
    await input.fill('我是谁')
    assert.equal(await p.locator('.nx-desktop-choice').count(),0)
    await input.press('Enter')
    await p.getByRole('region',{name:'当前对话记录'}).getByText(expected,{exact:true}).last().waitFor()
  }
  await go('companion')
  assert.equal(await checkbox.isChecked(),false)
  await p.getByLabel('补充本人需求').fill('我叫星舟')
  await change(btn('添加线索'))
  await change(btn('记住 30 天'))
  await message('我还不知道你的名字。')
  await go('companion')
  await change(checkbox)
  await message('你叫星舟。')
  await go('companion')
  await change(checkbox)
  await message('我还不知道你的名字。',true)
  const events=(await readFile(join(testDataDir,'events'),'utf8')).trim().split('\n')
  assert.deepEqual(events,['tools','route','empty','tools','route','authorized','route','empty'])
  console.log('通过 · 只在开启联网引用后的普通回答中提供称呼，撤销后不再提供')
},{codex:true})
