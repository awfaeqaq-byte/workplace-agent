// Real local worker and disposable database. No model, integrations or internet.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({root,p,api,btn,settled})=>{
  const writes=[]
  p.on('request',request=>{
    if(request.method()==='POST'&&request.url()===root+'/v1/live')writes.push(request.postDataJSON())
  })
  const notes='日期,良品率\n2026-12-12,99%\n2026-12-13,91%'
  const goal='良品率低于95%请提醒我'
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill(goal)
  await p.locator('#lv-notes').fill(notes)
  await p.locator('#lv-minutes').fill('180')
  await btn('先试查一次').click()
  const follow=btn('每 3 小时跟进')
  await follow.waitFor()
  assert.equal(writes.length,0)
  for(const width of [320,1200]){
    await p.setViewportSize({width,height:840})
    assert.ok(await p.locator('.it-foot').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await follow.click()
  const first=await settled(j=>j.goal===goal)
  assert.deepEqual(writes.map(w=>w.op),['create'])
  assert.equal(first.notes,notes)
  assert.equal(first.everyMinutes,180)
  assert.equal(first.query,'')
  assert.deepEqual(first.urls,[])
  assert.ok(!first.research&&!first.feed&&!first.workFile)
  await btn('批准并复算').click()
  await btn('导出工具').waitFor()
  const approved=await settled(j=>j.id===first.id&&j.runs[0].reused)
  assert.deepEqual(writes.map(w=>w.op),['create','approve'])
  assert.equal(approved.approved,first.runs[0].tool.version)

  const create=async goal=>{
    await api('live',{op:'create',input:{goal,notes,urls:[],query:'',everyMinutes:60}})
    return settled(j=>j.goal===goal)
  }
  const other=await create('核对最近两批良品率')
  const paused=await create('暂停中的工序')
  await api('live',{op:'pause',id:paused.id,rev:paused.rev})
  await p.reload()
  await btn('复查 2 项本地资料').click()
  await p.getByText('已安排 2 项本地资料复查。',{exact:true}).waitFor()
  assert.deepEqual(writes.slice(2).map(w=>[w.op,w.id]),[['run',other.id],['run',first.id]])
  await settled(j=>j.id===other.id&&j.runs.length===2)
  await settled(j=>j.id===first.id&&j.runs.length===3)
  assert.equal((await api('live')).jobs.find(j=>j.id===paused.id).runs.length,1)

  // A synthetic mixed-source card must not join the local batch or inherit
  // one-click tool reuse. The database contains no network-enabled task.
  await p.route(root+'/v1/live',async route=>{
    const response=await route.fetch()
    const json=await response.json()
    Object.assign(json.jobs.find(j=>j.id===paused.id),{status:'active',query:'公开检索示意'})
    await route.fulfill({response,json})
  },{times:1})
  await p.reload()
  await btn('复查 2 项本地资料').waitFor()
  await p.locator('#lv-selected').selectOption(paused.id)
  await btn('批准并复算').click()
  await btn('确认批准').waitFor()
  await btn('取消').click()
  assert.equal(writes.length,4)

  // A concurrent change to the first queued item must stop the batch. No
  // auto-replay with a freshly fetched revision, including an unfinished tail.
  await p.reload()
  await btn('复查 2 项本地资料').waitFor()
  await p.route(root+'/v1/live',async route=>{
    if(route.request().method()==='POST'){
      const {id,rev}=route.request().postDataJSON()
      await api('live',{op:'pause',id,rev})
    }
    await route.continue()
  })
  await btn('复查 2 项本地资料').click()
  await p.getByText(/任务状态已更新/).waitFor()
  assert.deepEqual(writes.slice(4).map(w=>[w.op,w.id]),[['run',other.id]])
  assert.equal((await api('live')).jobs.find(j=>j.id===first.id).runs.length,3)
  console.log('PASS 本地试查一键跟进、工具单次批准、批量复查、暂停隔离和版本冲突停发。')
})
