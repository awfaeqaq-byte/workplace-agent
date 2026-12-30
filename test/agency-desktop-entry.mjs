import {openChatMenu} from './chat-menu.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {withTestWorkbench} from './meeting-server.mjs'

// Real local session, duties, desktop and browser. The CLI and website are
// fixtures. The paired model is real configuration, but we intercept any enrollment.
if(process.platform==='darwin')await withTestWorkbench(async({p,pairHome,btn,root,api,settled,testDataDir})=>{
  const title='核对设备验收凭据'
  const notes='测试记录 E-405，尚待核实签收。'
  const {createdId}=await api('live',{op:'create',key:randomUUID(),
    input:{goal:title,notes,query:'',urls:[],everyMinutes:1440}})
  await settled(job=>job.id===createdId&&job.runs.length>0)
  const desktop=root+'/v1/chat/desktop',agency=root+'/v1/agency'
  const calls=[],unexpected=[],lookups=[]
  await p.route(agency,async route=>{
    if(route.request().method()!=='GET'){
      unexpected.push('未经确认的委托操作')
      return route.abort()
    }
    return route.continue()
  })
  p.on('request',req=>{
    if(req.url()===agency+'/sources')lookups.push(req)
    if(req.url()===root+'/v1/chat/send')unexpected.push('普通问答')
    if(req.url()!==desktop)return
    const body=req.postDataJSON()
    if(!['state','tasks','task','frame'].includes(body.op))calls.push(body)
  })
  await pairHome()
  await p.getByText('联网就绪',{exact:true}).waitFor()
  assert.match((await api('agency')).model?.title??'',/Codex/)
  const editor=p.getByLabel('给管家发消息',{exact:true})
  const choose=btn('用已有职责办理')
  const dialog=p.getByRole('dialog',{name:'用哪项职责的资料？'})
  const option=dialog.getByRole('button',{name:title,exact:true})
  const responseFor=op=>p.waitForResponse(r=>r.url()===desktop&&r.request().postDataJSON().op===op)
  async function send(goal,action,expected){
    assert.equal(await p.locator('.nx-desktop-choice').count(),0)
    assert.equal(await editor.inputValue(),goal)
    const [selection,result]=await Promise.all([responseFor('choose'),responseFor('agent'),editor.press('Enter')])
    const first=await selection.json(),output=await result.json()
    assert.equal(first.choice.action,action)
    assert.equal(output.task.state,'done')
    assert.match(output.reply,expected)
    await p.getByRole('region',{name:'当前对话记录'}).getByRole('article').last()
      .getByRole('status').filter({hasText:expected}).waitFor()
    return selection.request().postDataJSON()
  }
  async function review(goal){
    const count=calls.length,reads=lookups.length
    await openChatMenu(p)
    await choose.click()
    await option.waitFor()
    assert.equal(await dialog.locator('.ag-quote').innerText(),goal)
    assert.ok(!(await dialog.innerText()).includes(notes))
    assert.equal(lookups.length,reads+1)
    assert.equal(lookups.at(-1).method(),'GET')
    assert.equal(lookups.at(-1).postData(),null)
    assert.equal(calls.length,count,'查看可用职责时不能自动发送输入框的文字或操作云电脑')
  }

  await editor.fill('打开bilibili看看')
  const initial=await send('打开bilibili看看','open',/哔哩哔哩首页/)
  const frame=await p.waitForRequest(r=>r.url()===desktop&&r.postDataJSON().op==='frame'&&!!r.postDataJSON().view)
  assert.equal(lookups.length,0,'浏览网页不需要查询企业职责')
  await editor.fill('都有啥')
  assert.equal(await p.locator('.nx-desktop-choice').count(),0)
  await review('都有啥')
  await dialog.getByRole('button',{name:'关闭',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
  const next=await send('都有啥','read',/沙漠露营.*冰川上的滑雪课/)
  assert.equal(next.thread,initial.thread)
  assert.equal(next.view,frame.postDataJSON().view,'取消委托后应继续观察原页面')
  assert.equal(lookups.length,1)

  const duty='请核对这批设备是否已有签收凭据'
  await editor.fill(duty)
  assert.equal(await p.locator('.nx-desktop-choice').count(),0)
  assert.equal(await btn('启用看图').count(),0)
  await review(duty)
  await option.click()
  await p.waitForURL(root+'/#/live?job='+createdId)
  const panel=p.getByRole('region',{name:'交给个人助理'})
  const goal=panel.getByRole('textbox',{name:'助理委托目标'})
  await goal.waitFor()
  assert.equal(await goal.inputValue(),duty,'不带入浏览记录、回执和其他消息')
  const confirm=panel.getByRole('button',{name:'确认委托'})
  const consent=panel.getByRole('checkbox',{name:/我有权使用/})
  assert.equal(await consent.isChecked(),false,'云电脑的看图授权不能用于企业资料')
  assert.equal(await confirm.isDisabled(),true)
  await consent.check()
  assert.equal(await confirm.isEnabled(),true)
  await goal.fill(duty+'和日期')
  assert.equal(await consent.isChecked(),false)
  assert.equal(await confirm.isDisabled(),true)
  assert.deepEqual((await api('agency')).tasks,[])
  assert.deepEqual(calls.map(r=>r.op),['choose','agent','choose','agent'])
  assert.deepEqual(unexpected,[])
  const events=await readFile(join(testDataDir,'desktop-choice-events'),'utf8')
  assert.deepEqual(events.trim().split('\n'),['model open','home','model finish','model read','model finish'])
  console.log('通过 · 取消委托后可在同一画面追问，选择职责只带入当前草稿，授权独立且变更后失效')
},{codex:true,desktopFixture:'choice'})
