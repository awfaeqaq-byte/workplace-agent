// File selection must not submit any content or replace a concurrently edited draft.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
await withTestWorkbench(async({p,root,btn,api})=>{
  await p.goto(root+'/#/live')
  const goal=p.locator('#lv-goal')
  const notes=p.locator('#lv-notes')
  const input=p.locator('.live-upload input[type=file]')
  const posts=[]
  p.on('request',r=>{if(r.method()==='POST')posts.push(new URL(r.url()).pathname)})
  const file=(name,text)=>({name,mimeType:'text/csv',buffer:Buffer.from(text)})
  const title='核算今天的产值'
  const first='产线,数量\n东,20'
  const next='产线,数量\n西,12'
  await goal.fill(title)
  await notes.fill(first)
  const replacement=p.getByRole('dialog',{name:'替换本次资料？'})
  await input.setInputFiles(file('新.csv',next))
  await p.waitForFunction(()=>document.querySelector('#lv-notes').value.includes('西')||document.querySelector('dialog[open]'))
  assert.equal(await notes.inputValue(),first,'keep original before approval')
  await replacement.waitFor()
  await p.keyboard.press('Escape')
  assert.equal(await notes.inputValue(),first)
  await input.setInputFiles(file('新.csv',next))
  await replacement.getByRole('button',{name:'确认替换'}).click()
  assert.equal(await notes.inputValue(),next)
  assert.equal(await goal.inputValue(),title)
  await input.setInputFiles(file('空.csv','\uFEFF \n  '))
  await p.getByText(/没有可用文字/).waitFor()
  assert.equal(await notes.inputValue(),next)
  await input.setInputFiles(file('大.csv','a'.repeat(30001)))
  await p.getByText(/超过 30,000 字/).waitFor()
  await input.setInputFiles(file('不支持.xls','1,2,3'))
  await p.getByText(/另存为.*CSV/).waitFor()
  assert.equal(await notes.inputValue(),next)
  await p.evaluate(()=>{
    const read=File.prototype.arrayBuffer
    File.prototype.arrayBuffer=async function(){
      if(this.name==='延迟.csv')await new Promise(resolve=>{window.resumeLocalRead=resolve})
      return read.call(this)
    }
  })
  await input.setInputFiles(file('延迟.csv',first))
  await p.waitForFunction(()=>!!window.resumeLocalRead)
  assert.ok(await btn('开始调查').isDisabled())
  await notes.fill('请保留新输入')
  await p.evaluate(()=>window.resumeLocalRead())
  await p.getByText(/重新选择文件/).waitFor()
  assert.equal(await notes.inputValue(),'请保留新输入')
  assert.equal(await replacement.count(),0)
  await notes.fill('')
  await input.setInputFiles(file('本次.csv','\uFEFF'+next.replace('\n','\r\n')))
  await p.waitForFunction(()=>document.querySelector('#lv-notes').value.includes('西'))
  assert.equal(await notes.inputValue(),next)
  assert.equal((await api('live')).jobs.length,0)
  assert.deepEqual(posts,[])
  console.log('PASS 本次导入不提前提交，不覆盖编辑中的资料，替换需确认，编码和尺寸核对通过。')
})
