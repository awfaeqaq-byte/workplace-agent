// Read-only shortcuts on assigned work. Run with a fresh profile and no provider.
import assert from 'node:assert/strict'
import {selectSource} from './chat-menu.mjs'
import {withTestWorkbench} from './meeting-server.mjs'
import {productionSample} from '../src/workspace-samples.ts'
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
await withTestWorkbench(async({p,root,api,settled,btn,out})=>{
  const writes=[],reads=[],external=[]
  const query='today/briefing?period='
  await api(query+'week&zone=UTC',undefined,422)
  await api(query+'today&zone=Unknown%2FTZ',undefined,422)
  await api(query+'night&zone=UTC&actor=lin',undefined,422)
  await api(query+'night',undefined,422)
  await p.route('**/*',route=>{
    const r=route.request(),url=new URL(r.url())
    if(url.origin!==root){external.push(url.origin);return route.abort()}
    if(r.method()!=='GET')writes.push([url.pathname,r.postData()])
    if(url.pathname==='/v1/today/briefing')reads.push([url.searchParams.get('period'),url.searchParams.get('zone')])
    return route.continue()
  })
  const goal=p.getByLabel('交代新任务',{exact:true})
  const dialog=p.getByRole('dialog')
  const question=p.getByRole('textbox',{name:'给管家发消息'})
  const night='昨晚你查了什么？'
  const close=async()=>{await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})}
  await p.goto(root+'/#/today')
  await goal.fill(night)
  await p.getByText(/查看昨晚的本岗跟进记录/).waitFor()
  assert.deepEqual(reads,[])
  await btn('下一步').click()
  await dialog.getByText(/目前没有跟进中的调查/).waitFor()
  assert.deepEqual(reads,[['night','Asia/Shanghai']])
  assert.match(await dialog.innerText(),/昨晚 20:00/)
  await close()
  const input={query:'',urls:[],everyMinutes:1440,...productionSample}
  const id=(await api('live',{op:'create',key:crypto.randomUUID(),input})).createdId
  await settled(j=>j.id===id)
  assert.deepEqual(writes,[])
  const engineReady=p.waitForResponse(root+'/v1/chat/start')
  await p.goto(root+'/#/assistant')
  await engineReady
  // The chat surface probes its engine on mount before any question.
  // Account for the empty bootstrap explicitly. No text accompanies it.
  assert.deepEqual(writes,[['/v1/chat/start','{}']])
  writes.length=0
  await question.waitFor()
  await btn('快捷操作').click()
  await btn('查看昨晚简报').click()
  assert.equal(await question.inputValue(),night)
  await p.getByText('查看昨晚简报 · 本岗记录').waitFor()
  assert.equal(reads.length,1)
  assert.equal(await btn('查看简报').isEnabled(),true)
  await question.press('Enter')
  await dialog.getByRole('heading',{name:input.goal}).waitFor()
  assert.equal(reads.length,2)
  await dialog.getByRole('button',{name:'今天',exact:true}).click()
  await dialog.locator('.bf-subject summary').waitFor()
  assert.match(await dialog.locator('.bf-lead').innerText(),/保留 1 轮/)
  assert.deepEqual(reads.at(-1),['today','Asia/Shanghai'])
  await dialog.getByRole('button',{name:'昨天',exact:true}).click()
  await dialog.getByRole('heading',{name:input.goal}).waitFor()
  assert.equal(await dialog.locator('.bf-subject summary').count(),0)
  assert.deepEqual(reads.at(-1),['yesterday','Asia/Shanghai'])
  await dialog.getByRole('button',{name:'24 小时',exact:true}).click()
  await dialog.locator('.bf-subject summary').waitFor()
  assert.deepEqual(reads.at(-1),[null,null])
  for(const width of [1360,768,390,320]){
    await p.setViewportSize({width,height:width<700?770:900})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    assert.ok(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
    if([1360,390].includes(width))await p.screenshot({path:out+'/briefing-entry-'+width+'.png'})
  }
  await close()
  assert.equal(await question.inputValue(),'')
  await question.fill('昨晚你查了什么股票？')
  assert.equal(await btn('查看简报').count(),0)
  await question.fill(night)
  await selectSource(p,'general')
  assert.equal(await btn('查看简报').count(),0)
  assert.equal(await question.inputValue(),night)
  assert.deepEqual(writes,[])
  assert.deepEqual(external,[])
  assert.equal((await api('live')).jobs.length,1)
  assert.equal((await api('studio')).runs.length,0)
  console.log('PASS · 本岗昨晚简报、空工作区、快捷提问、时段切换、窄屏与资料限制，无写入、无外联')
})
