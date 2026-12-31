// Isolated browser and database. Live duties use real receipts. The external
// tool response is a read-only fixture, so no business system is contacted.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {identify,meetingDraft} from '../shared/meeting-desk.ts'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,root,api,btn,settled,session})=>{
  const day=new Date().toISOString().slice(0,10)
  const [task]=identify('林岚：我明天下午三点前核对合同。',day)
  const draft=meetingDraft({...task,id:randomUUID()},randomUUID(),day)
  const {notes}=await api('meetings/followup',{confirmed:true,goal:draft.goal,notes:draft.notes})
  await api('live',{op:'create',key:randomUUID(),input:{goal:draft.goal,notes,query:'',urls:[],everyMinutes:60}})
  const job=await settled(row=>row.goal===draft.goal)
  const panel=p.getByRole('dialog',{name:'任务进度',exact:true})
  const meeting=panel.locator('.rt-link').filter({hasText:'会议跟进'})
  const work=p.getByRole('region',{name:'持续跟进',exact:true})
  const writes=[]
  p.on('request',r=>{
    if(r.method()==='POST'&&['/v1/live','/v1/studio','/v1/chat/send'].includes(new URL(r.url()).pathname))writes.push(r.url())
  })
  await p.goto(root+'/#/home')
  await btn('任务进度').click()
  await meeting.click()
  await work.getByText('待核对凭证',{exact:true}).waitFor()
  const evidence=work.getByRole('link',{name:'去原职责登记凭证'})
  assert.equal(await evidence.getAttribute('href'),'#/live?job='+job.id)
  await evidence.click()
  await btn('记录完成结果').waitFor()
  assert.equal(p.url(),root+'/#/live?job='+job.id)
  await p.goto(root+'/#/home')

  const {jobs}=await api('live',{op:'case',id:job.id,rev:job.rev,key:job.book.cases[0].key,action:'close',receipt:'验收编号 NX-418 已确认签收'})
  const closed=jobs.find(j=>j.id===job.id)
  assert.equal(closed.status,'paused')
  await btn('任务进度').click()
  await meeting.click()
  await work.getByText('已登记办结凭证',{exact:true}).waitFor()
  assert.equal(await work.getByRole('button').count(),0)
  assert.doesNotMatch(await work.innerText(),/已暂停|待核对凭证|NX-418/)
  await btn('关闭此操作').click()

  // A second authorized tab withdrew the job after the first tab listed it.
  await btn('任务进度').click()
  await meeting.waitFor()
  // Withdraw in the gap between using the row and reading the original.
  // An earlier withdrawal would now remove the row before the click.
  await p.route(root+'/v1/live',async route=>{
    assert.equal(route.request().method(),'GET')
    await api('live',{op:'revoke',id:job.id,rev:closed.rev})
    await route.continue()
  },{times:1})
  await meeting.click()
  await work.getByText(/已撤回/).waitFor()
  assert.doesNotMatch(await work.innerText(),/林岚|合同|验收|NX-418/)
  assert.equal(await work.locator('a,button,details').count(),0)
  await btn('关闭此操作').click()

  const id=randomUUID(),updated=new Date().toISOString()
  const item={id:'run:'+id,source:'studio',title:'调用已连接工具',state:'review',updatedAt:Date.now(),href:'#/studio?run='+id}
  await p.route(root+'/v1/runtime/tasks',r=>r.fulfill({json:{items:[item]}}))
  const run={id,status:'unknown',goal:'查验记录',mode:'mcp',source:'测试',model:'rules',trace:[],rev:1,started:updated,updated}
  await p.route(root+'/v1/studio?*',r=>r.fulfill({json:{actor:session.actor,runs:[run],files:[],watches:[],skills:[],jobs:[],models:[],servers:[]}}))
  await btn('任务进度').click()
  await panel.getByText(item.title).click()
  const link=p.getByRole('link',{name:'去执行中心登记回执'})
  await link.waitFor()
  assert.equal(await link.getAttribute('href'),item.href)
  assert.equal(p.url(),root+'/#/home')
  await btn('关闭此操作').click()
  Object.assign(run,{status:'approval',approval:{target:'测试服务',tool:'提交',args:'私密参数',expires:new Date(Date.now()-10000).toISOString()}})
  await btn('任务进度').click()
  await panel.getByText(item.title).click()
  const output=p.getByRole('region',{name:'对话内执行',exact:true})
  await output.getByText(/确认已过期/).waitFor()
  assert.doesNotMatch(await output.innerText(),/私密参数|确认并调用一次|放弃调用/)
  assert.equal(await output.getByRole('button').count(),0)
  assert.deepEqual(writes,[])
  console.log('PASS 会议回跳核对凭证、已办结保护、已撤回隐藏、未知回执定位、审批过期，无隐式操作')
})
