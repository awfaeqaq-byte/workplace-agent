// Optional real, interactive P0 acceptance. No mocks. Fresh browser / tenant.
// The model stays local. Network is used for an ordinary public example page.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
const port=Number(process.env.NEXUS_PORT||4321)
assert(Number.isInteger(port)&&port>1023&&port<65536)
const site='http://127.0.0.1:'+port
const manualTarget=process.argv.includes('--reach-target')
const health=await (await fetch(site+'/v1/health',{redirect:'error'})).json()
assert.equal(health.application,'nexus-workbench')
const browser=await chromium.launch({channel:'chrome',headless:true})
const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:920}})
const errors=[]
const btn=name=>p.getByRole('button',{name,exact:true})
const chat=async()=>(await p.request.get(site+'/v1/chat')).json()
const msg=p.getByLabel('给管家发消息')
let headers,frames=0,outlined=0
p.setDefaultTimeout(60_000)
p.on('pageerror',e=>errors.push(e.message))
p.on('request',r=>{
  if(!r.url().endsWith('/workspace/start'))return
  const h=r.headers()
  headers={'x-session-revision':h['x-session-revision'],'x-workspace-client':h['x-workspace-client']}
})
p.on('response',r=>{
  if(!r.url().includes('/workspace/frame?')||!r.ok())return
  frames++
  if(r.headers()['x-nexus-target'])outlined++
})
const state=async()=>{
  const resp=await p.request.get(site+'/v1/workspace/state',{headers})
  assert.ok(resp.ok(),'工作区状态 '+resp.status())
  return resp.json()
}
const send=async text=>{
  if(text)await msg.fill(text)
  await btn('发送消息').click()
  await btn('停止生成').waitFor()
}
const finish=async count=>{
  await btn('发送消息').waitFor({timeout:160_000})
  const {turns}=await chat()
  assert.equal(turns.length,count,'未保存预期轮数，检查页面提示')
  const t=turns.at(-1)
  assert.equal(t.model,'Qwen3-4B-Q4_K_M')
  assert.equal(t.workspace,(await state()).id)
  assert.doesNotMatch(t.output,/未执行|操作未成功|没有可核对|未完成|没有可安全执行/)
  console.log('Qwen',t.steps.map(x=>x.title).join(' → '),t.output.slice(0,185))
  return t
}
const waitFrame=()=>p.waitForFunction(()=>document.querySelector('.ws-screen canvas')&&!document.querySelector('.ws-glass'))
try{
  await p.goto(site+'/#/assistant?computer=1')
  await msg.waitFor()
  assert.equal((await chat()).turns.length,0)
  await btn('接管').waitFor()
  await waitFrame()
  const first=await state()
  assert.equal(first.url,'https://start.nexus.test/')
  assert(frames>0)
  await p.locator('.nx-engine.ready,.nx-engine.generating').waitFor({timeout:425000})
  await p.getByRole('button',{name:/打开网页并保存/}).click()
  assert.match(await msg.inputValue(),/example\.txt/)
  assert.equal((await chat()).turns.length,0)
  await send()
  await btn('停止').waitFor()
  const at=Date.now()
  await btn('接管').click()
  await btn('交还管家').waitFor()
  const manual=await state()
  console.log('Takeover ms',Date.now()-at)
  assert(manual.running&&manual.mine&&manual.epoch>first.epoch)
  await btn('终端').click()
  const cmd=p.getByLabel('输入终端命令')
  await cmd.fill('echo 测试接管')
  await cmd.press('Enter')
  await p.waitForFunction(()=>document.querySelector('[aria-label="终端输出"]')?.textContent.includes('\n测试接管'))
  await btn('文件').click()
  await p.locator('.ws input[type=file]').setInputFiles({name:'说明.txt',mimeType:'text/plain',buffer:Buffer.from('测试文件\n第二行\n')})
  await p.getByText('说明.txt',{exact:true}).waitFor()
  const idle=await state()
  await delay(950)
  const paused=await state()
  assert.deepEqual(paused.steps,idle.steps)
  assert(paused.running&&paused.mine)
  assert.equal(paused.files.length,1)
  await btn('浏览器').click()
  if(manualTarget){
    await p.locator('.ws-screen.interactive').waitFor()
    await p.getByLabel('网页地址').fill('https://example.com/')
    await btn('打开网址').click()
    await p.locator('canvas[aria-label*="Example Domain"]').waitFor()
    await waitFrame()
  }
  await btn('交还管家').click()
  await btn('接管').waitFor()
  const response=await finish(1)
  const done=await state()
  assert(done.files.some(x=>x.name==='example.txt'&&x.size>35))
  assert(response.refs.some(r=>r.quote.includes('https://example.com/')))
  assert(response.steps.some(s=>s.title==='文件已核对'))
  if(manualTarget){
    const resumed=response.steps.slice(response.steps.findIndex(s=>s.title==='已交还管家')+1)
    assert(resumed.some(s=>s.title==='已重新读取你打开的网页'))
    assert(!resumed.some(s=>s.title.startsWith('打开网页')))
  }
  assert.equal(done.url,'https://example.com/')
  const stale=await p.request.post(site+'/v1/workspace/input',{headers,data:{id:manual.id,epoch:manual.epoch,input:{type:'key',key:'Tab'}}})
  assert.equal(stale.status(),409)
  await btn('文件').click()
  const [download]=await Promise.all([p.waitForEvent('download'),btn('下载 example.txt').click()])
  const doc=await readFile(await download.path(),'utf8')
  assert.match(doc,/Example Domain/i)
  assert.match(doc,/documentation|文档/)
  assert.equal(Buffer.byteLength(doc),done.files.find(f=>f.name==='example.txt').size)
  console.log('PASS  pause, private upload, resume, stale input refused, browser and exported file',Buffer.byteLength(doc),'bytes')
  await btn('终端').click()
  await send('在终端执行 pwd，再运行 calc 125*8')
  const answer=await finish(2)
  assert.match(answer.output,/1000|1,000/)
  assert.match((await state()).terminal,/\$ pwd\n\/work[\s\S]*\$ calc 125\*8\n1000/)
  await btn('浏览器').click()
  await btn('接管').click()
  await p.locator('.ws-screen.interactive').waitFor()
  const addr=p.getByLabel('网页地址')
  await addr.fill(first.url)
  await btn('打开网址').click()
  await p.locator('canvas[aria-label*="起始页"]').waitFor()
  await waitFrame()
  await btn('交还管家').click()
  await btn('接管').waitFor()
  await send('点击起始页的 Python 文档链接，告诉我新页面的标题')
  const click=await finish(3)
  assert(click.steps.some(s=>s.title.includes('点击控件')&&s.title.includes('Python')))
  assert.match((await state()).url,/^https:\/\/docs\.python\.org\//)
  const previous=(await state()).url
  await send('在当前网页输入框输入 Nexus，不要按回车')
  const filled=await finish(4)
  assert(filled.steps.some(s=>s.title.startsWith('输入文字')))
  assert(!filled.steps.some(s=>s.title.startsWith('按键')||s.title.startsWith('公开搜索')))
  assert.equal((await state()).url,previous)
  assert(outlined>0,'Expected a visible target on at least one pre-action frame')
  await send('把当前网页的可见文字整理成五段中文，保存为 stop-test.txt')
  await btn('停止').click()
  await btn('发送消息').waitFor()
  await p.waitForFunction(()=>document.body.innerText.includes('已停止'))
  await delay(500)
  assert.equal((await state()).running,false)
  assert.equal((await chat()).turns.length,4)
  assert.equal((await state()).files.some(f=>f.name==='stop-test.txt'),false)
  assert(frames>=3)
  await btn('销毁工作区').click()
  await btn('确认销毁').click()
  await p.getByText('工作区已销毁',{exact:true}).waitFor()
  await btn('启动工作区').click()
  await btn('接管').waitFor()
  const fresh=await state()
  assert.notEqual(fresh.id,first.id)
  assert.deepEqual(fresh.files,[])
  assert.equal(fresh.terminal,'')
  assert.deepEqual(errors,[])
  console.log('PASS  model commands, manual navigation, autonomous click, fill without submit, stop and new environment, frames',frames,'with cue',outlined)
}catch(e){
  console.log((await p.locator('body').innerText().catch(()=>'')).slice(-1150))
  throw e
}finally{
  if(headers)try{
    const s=await state()
    await p.request.post(site+'/v1/workspace/control',{headers,data:{id:s.id,epoch:s.epoch,op:'close'}})
  }catch{}
  await browser.close()
}
