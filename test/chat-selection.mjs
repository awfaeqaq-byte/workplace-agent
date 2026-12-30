// Isolated workbench and CLI fixture. No external model, account, or pages.
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {withTestWorkbench} from './meeting-server.mjs'

for(const legacyDesktop of process.platform==='darwin'?[false,true]:[true])await withTestWorkbench(async({pairHome,p,root,btn,testDataDir})=>{
  await writeFile(join(testDataDir,'fixture.cjs'),'#!'+process.execPath+'\n'+String.raw`
if(process.argv[2]==='login')process.exit(0)
const input=require('node:fs').readFileSync(0,'utf8')
const schema=JSON.parse(input.split('\n').find(line=>line.startsWith('{'))||'{}')
const plan=schema.properties?.desk,select=schema.properties?.action&&!plan
const revise=input.includes('再短一点')
const secret=input.includes('手改保密尾注')
if(secret&&(plan||select||!revise))process.exit(2)
const text=plan?JSON.stringify({desk:'general',action:revise?'revise':'answer'}):
  select?JSON.stringify({action:input.includes('跟踪生产线报价')?'watch':'none',target:''}):
  secret?'改稿保留了尾注。':input.includes('二加二')?'四。':'初稿待修订。'
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
console.log(JSON.stringify({type:'turn.completed'}))
`)
  const input=p.getByLabel('给管家发消息',{exact:true})
  const choices=[]
  await p.route(root+'/v1/chat/desktop',async route=>{
    const body=route.request().postDataJSON()
    if(body.op==='choose'){
      choices.push(body)
      if(body.goal.includes('二加二')||body.goal.includes('跟踪生产线报价'))
        await p.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,value:true}))
    }
    await route.continue()
  })
  const send=async(text,output)=>{
    await input.fill(text)
    const [response]=await Promise.all([p.waitForResponse(r=>r.url()===root+'/v1/chat/send'),input.press('Enter')])
    assert.equal(response.status(),200)
    await p.getByText(output,{exact:true}).waitFor()
    await btn('停止生成').waitFor({state:'hidden'})
    return response.request().postDataJSON()
  }
  await pairHome()
  await p.getByText('联网就绪',{exact:true}).waitFor()
  await send('帮我起草一份通知','初稿待修订。')
  await btn('编辑').click()
  await p.getByLabel('编辑文稿').fill('手改保密尾注')
  await btn('完成编辑').click()
  const plain=await send('二加二是多少？','四。')
  assert.equal(plain.edited,undefined)
  assert.equal(!!plain.autoBrowser,legacyDesktop)
  if(!legacyDesktop){
    assert.equal(await p.evaluate(()=>document.hidden),true)
    await p.evaluate(()=>delete document.hidden)
    await input.fill('跟踪生产线报价')
    await input.press('Enter')
    await p.getByLabel('跟进目标').waitFor()
    assert.equal(await p.getByLabel('跟进目标').inputValue(),'跟踪生产线报价')
    assert.equal(await p.evaluate(()=>document.hidden),true)
    await p.evaluate(()=>delete document.hidden)
  }
  const revision=await send('再短一点，保留尾注','改稿保留了尾注。')
  assert.equal(revision.edited.content,'手改保密尾注')
  assert.equal(revision.autoBrowser,undefined)
  assert.doesNotMatch(JSON.stringify(choices),/手改保密尾注/)
  assert.deepEqual(choices.map(c=>c.goal),legacyDesktop?[]:['帮我起草一份通知','二加二是多少？','跟踪生产线报价','再短一点，保留尾注'])
  console.log(legacyDesktop?'通过 · 浏览器回退不受旧文稿影响':'通过 · 后台问答与跟进不中断，手动编辑仅供改稿')
},{codex:true,legacyDesktop})
