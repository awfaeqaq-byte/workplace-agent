// Isolated application and PostgreSQL. The peer conversation uses only
// synthetic read responses. No ticket or message is sent to a real group.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,root,api,pairHome,out,btn,settled})=>{
  const panel=p.getByRole('dialog',{name:'任务进度',exact:true})
  const chat=p.getByLabel('给管家发消息',{exact:true})
  const ask=async text=>{
    await chat.fill(text)
    await chat.press('Enter')
    await panel.waitFor()
  }
  const close=async()=>{
    await p.keyboard.press('Escape')
    await panel.waitFor({state:'hidden'})
  }
  const reads=[],writes=[]
  p.on('request',r=>{
    const path=new URL(r.url()).pathname
    if(['/v1/chat/peers/tasks','/v1/companion/recall'].includes(path))reads.push(path)
    if(r.method()==='POST'&&['/v1/chat/peers','/v1/chat/send','/v1/companion','/v1/live','/v1/live/handoffs'].includes(path))writes.push(path)
  })
  await pairHome()
  const text='我喜欢回答先给结论'
  const other='我要复核供应商交期'
  let v=await api('companion')
  for(const s of [text,other]){
    v=await api('companion',{op:'add',text:s,rev:v.rev})
    v=await api('companion',{op:'save',text:s,id:v.addedId,rev:v.rev,expiresAt:new Date(Date.now()+86400000).toISOString()})
  }
  v=await api('companion',{op:'add',text:'我想了解机械臂报价',rev:v.rev})
  await ask('我还有什么没做完？')
  await panel.getByText('当前任务列表暂无未办结记录').waitFor()
  assert.deepEqual(reads,[])
  await close()
  await ask('你还记得我什么？')
  await panel.getByText(/记忆引用已关闭/).waitFor()
  assert.ok(!(await panel.innerText()).includes(text))
  await close()
  v=await api('companion',{op:'configure',rev:v.rev,settings:{...v.settings,recall:true}})
  await ask('我的长期记忆')
  await panel.getByText(text,{exact:true}).waitFor()
  await panel.getByText(other,{exact:true}).waitFor()
  assert.doesNotMatch(await panel.innerText(),/我想了解机械臂报价/)
  assert.equal(reads.includes('/v1/chat/peers/tasks'),false)
  const saved=v.items.find(i=>i.text===other)
  const authorization=await api('companion',{op:'draft',id:saved.id,rev:v.rev})
  const {key}=await api('companion/draft',{...authorization.draft,goal:other})
  const reviewAt=new Date(Date.now()+3600000).toISOString()
  const {createdId}=await api('live',{op:'create',key,input:{goal:other,urls:[],query:'',notes:'交期确认记录仅供本岗位使用',everyMinutes:60,reviewAt}})
  const job=await settled(j=>j.id===createdId)
  await btn('刷新任务进度').click()
  const tracking=panel.getByRole('button',{name:/我要复核供应商交期/})
  await tracking.waitFor()
  assert.doesNotMatch(await panel.innerText(),/仅供本岗位使用/)
  await p.screenshot({path:out+'/continuity.png',animations:'disabled'})
  for(const width of [390,320]){
    await p.setViewportSize({width,height:740})
    assert.deepEqual(await panel.locator('.rt-tasks,.rt-nav,.rt-link').evaluateAll(nodes=>
      nodes.filter(n=>n.scrollWidth>n.clientWidth+2).map(n=>n.className)),[])
  }
  await p.setViewportSize({width:1350,height:900})
  await tracking.click()
  await btn('暂停跟进').waitFor()
  assert.equal(p.url(),root+'/#/home')
  await btn('关闭此操作').click()
  // Only direct fixture setup issues this local ticket, inside a throwaway tenant.
  const handoffs='live/handoffs'
  const question='请核对交付时限和验收条款，是否需要补充协议？'
  const {preview}=await api(handoffs,{op:'preview',job:createdId,revision:job.rev,recipient:'legal',hours:1,question,excerpt:''})
  const {tickets}=await api(handoffs,{op:'send',id:preview.id,rev:preview.rev,confirmed:true})
  const links=(await api('runtime/tasks')).items
  assert.ok(links.some(t=>t.href==='#/handoff?ticket='+tickets[0].id))
  await ask('我还有什么没做完？')
  const local=panel.getByText('发出的岗位核查',{exact:true})
  await local.waitFor()
  assert.doesNotMatch(await panel.innerText(),/验收条款|仅供本岗位使用/)
  await local.click()
  await p.locator('.ho-item[aria-current=true]').getByText(question,{exact:true}).waitFor()
  assert.equal(p.url(),root+'/#/home')
  await btn('关闭此操作').click()
  await ask('你记住了哪些？')
  await tracking.waitFor()
  v=await api('companion')
  v=await api('companion',{op:'configure',rev:v.rev,settings:{...v.settings,recall:false}})
  await btn('刷新任务进度').click()
  await panel.getByText(/记忆引用已关闭/).waitFor()
  assert.ok(!(await panel.innerText()).includes(other))
  await close()

  const ticket=randomUUID(),now=Date.now()
  const peer=root+'/v1/chat/peers',tasks=peer+'/tasks'
  const item={id:'peer:'+ticket,source:'peer',state:'review',title:'发出的小组委托',detail:'已收到答复，等待核对',
    href:'#/handoff?peers=1&ticket='+ticket,updatedAt:now,expiresAt:now+300000}
  const message={id:ticket,from:'runtime',to:'ops',question:'已授权的测试问题',answer:'模拟回执内容',created:now,expires:item.expiresAt,status:'answered'}
  const state={enabled:true,origin:'本地模拟',name:'runtime',peers:['ops'],tickets:[{...message,id:randomUUID(),question:'另一项委托',created:now+1},message]}
  await p.route(peer,r=>r.fulfill({json:state}))
  await p.route(tasks,r=>r.fulfill({json:{items:[item]}}))
  await ask('谁回复了我？')
  const row=panel.getByText(item.title,{exact:true})
  await row.waitFor()
  assert.doesNotMatch(await panel.innerText(),/模拟回执内容|已授权的测试问题/)
  await p.screenshot({path:out+'/continuity-cooperation.png',animations:'disabled'})
  await row.click()
  await panel.waitFor({state:'hidden'})
  const selected=p.locator('.peer-mail article[aria-current=true]')
  await selected.waitFor()
  assert.match(await selected.innerText(),/已授权的测试问题/)
  assert.equal(p.url(),root+'/#/home')
  await btn('关闭此操作').click()
  await p.unroute(tasks)
  await p.route(tasks,r=>r.fulfill({json:{items:[],offline:true}}))
  await ask('我的协作')
  await panel.getByText(/小组中继暂时离线/).waitFor()
  assert.equal(await row.count(),0)
  await close()
  assert.deepEqual(writes,[])
  console.log('PASS 对话查未办结事项、记忆关联调查及撤回、窄屏、岗位和小组委托回跳、离线保护、查看时零写入与零模型请求')
},{codex:true})
