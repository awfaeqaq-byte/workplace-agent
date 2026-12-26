// Only a temporary local database and synthetic captions. Inspect and delete
// Chrome's downloaded bytes without passing them to an OS calendar.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {withTestWorkbench} from './meeting-server.mjs'
import {dayAt} from '../shared/meeting-room.ts'
import {localMinutes,minutesMarkdown,reminderRoles} from '../shared/meeting-minutes.ts'
import {meetingDraft} from '../shared/meeting-desk.ts'

for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
const uuid=()=>crypto.randomUUID()
const sample=[
  '林岚：我明天下午三点前核对库存。',
  '周怡：我明天下午四点前核对采购合同。',
  '何正：我明天下午五点前提交验收报告。',
  '王安：我明天下午一点前确认物料。',
  '陈玲：我明天上午九点前提交测试结果。',
  '鲁云：我明天上午十点前核对发票。'
].join('\n')
const title='测试样本内部交付会'
const local=ms=>new Date(ms+8*3600000).toISOString().slice(0,16)
const utc=at=>at.replace(/[-:]/g,'').replace(/\.000Z$/,'Z')
const due=Math.ceil((Date.now()+32*3600000)/60000)*60000
await withTestWorkbench(async({p,api,root,btn,clip,settled})=>{
  const {room}=await api('meetings',{op:'invite',grant:{consent:true,minutes:true,auto:false}})
  const {room:captured}=await api('meetings',{op:'caption',id:room.id,rev:room.rev,eventId:uuid(),text:sample})
  const day=dayAt(room.started)
  const content=minutesMarkdown({...localMinutes(sample,day),title},sample,day)
  await api('meetings',{op:'end',id:room.id,rev:captured.rev,deliveryId:uuid()})
  const id=uuid()
  const save={op:'save',confirmed:true,id,day,title,content,sourceId:room.id}
  assert.equal((await api('meetings/archive',save)).linked,true)
  const path='meetings/archive/'+id+'/progress'
  const rows=async()=>(await api(path)).rows
  const items=(await rows()).map(row=>row.item)
  assert.equal(items.length,6)
  async function register(index,role='mine',when=due,stale=false){
    const owner=role==='mine'?'我本人':items[index].owner
    const draft=meetingDraft({...items[index],id:uuid(),owner,due:when?local(when):''},room.id,day)
    const notes=draft.notes+'\n'+reminderRoles[role]+(stale?'\n第 8 行　林岚　新更正未核实。':'')
    const confirmed=await api('meetings/followup',{goal:draft.goal,notes,confirmed:true})
    const input={goal:draft.goal,notes:confirmed.notes,urls:[],query:'',everyMinutes:1440,
      ...when?{reviewAt:new Date(when).toISOString()}:{}}
    const {createdId}=await api('live',{op:'create',key:uuid(),input})
    return settled(job=>job.id===createdId)
  }
  const first=await register(0)
  await register(1,'other')
  await register(2,'mine',0)
  const second=await register(3)
  const revoke=await register(4)
  await register(5,'mine',due,true)
  const initial=await rows()
  assert.deepEqual(initial.map(row=>!!row.prior?.calendarRev),[true,false,false,true,true,false])
  assert.equal(initial[5].revised,true)
  assert.equal(initial[0].prior.calendarRev,first.rev)
  for(const {prior} of initial){
    for(const key of ['notes','meetingProof','goal','rev'])assert.ok(!(key in prior))
  }
  const downloads=[],posts=[],reads=[]
  p.on('download',download=>downloads.push(download))
  p.on('request',request=>{
    if(request.method()!=='GET')posts.push(request.url())
    if(request.url().endsWith(path))reads.push(request.url())
  })
  const open=async()=>{
    await btn('已存纪要').click()
    await p.locator('.mm-saved').first().click()
    await btn('会后跟进').click()
    await p.locator('.ma-duty').nth(5).waitFor()
  }
  const panel=p.getByRole('group',{name:'日历快照'})
  const start=index=>p.locator('.ma-duty').nth(index).getByRole('button',{name:'存到日历'})
  const preview=async index=>{
    const count=reads.length
    await start(index).click()
    await panel.waitFor()
    assert.equal(reads.length,count+1)
    assert.match(await panel.innerText(),/Asia\/Shanghai · UTC\+08:00/)
    assert.match(await panel.innerText(),/自行导入/)
    assert.doesNotMatch(await panel.innerText(),/林岚|库存|公司|交付/)
  }
  const read=async at=>{
    const count=reads.length
    const pending=p.waitForEvent('download')
    await btn('下载 .ics').click()
    const file=await pending
    try{
      assert.equal(reads.length,count+1)
      assert.equal(file.suggestedFilename(),'个人事项核查.ics')
      const text=await readFile(await file.path(),'utf8')
      const fields=text.trimEnd().split('\r\n')
      assert.deepEqual(fields.map(s=>s.split(':')[0]),['BEGIN','VERSION','PRODID','BEGIN','UID','DTSTAMP','DTSTART',
        'SUMMARY','CLASS','TRANSP','END','END'])
      assert.equal(fields[6],'DTSTART:'+utc(at))
      assert.equal(fields[7],'SUMMARY:个人事项核查')
      assert.doesNotMatch(text,/林岚|库存|报告|合同|交付|http:|https:|ATTENDEE|ORGANIZER|VALARM|METHOD|URL:|DESCRIPTION|LOCATION|RRULE/)
      for(const value of [room.id,id,first.id,second.id,first.goal,first.notes])assert.ok(!text.includes(value))
      await panel.getByText(/已请求下载/).waitFor()
      await btn('收起').click()
      return fields[4]
    }finally{await file.delete()}
  }
  const stale=async expected=>{
    await btn('下载 .ics').click()
    await p.getByText(/提醒已更新或失效/).waitFor()
    await panel.waitFor({state:'hidden'})
    assert.equal(downloads.length,expected)
  }
  const cmd=(job,op,more={})=>api('live',{op,id:job.id,rev:job.rev,...more})
  const current=async job=>(await api('live')).jobs.find(j=>j.id===job.id)
  const change=(job,action,more)=>cmd(job,'case',{key:job.book.cases[0].key,action,...more})
  // Hold the fresh progress request after clicking, so the user can still
  // cancel, close the modal or change roles while the response is in flight.
  const pendingDownload=async()=>{
    const gate=Promise.withResolvers()
    const capturedRequest=Promise.withResolvers()
    const forwarded=Promise.withResolvers()
    await p.route('**/v1/'+path,async route=>{
      capturedRequest.resolve()
      await gate.promise
      try{await route.continue()}finally{forwarded.resolve()}
    },{times:1})
    await btn('下载 .ics').click()
    await capturedRequest.promise
    return async()=>{gate.resolve();await forwarded.promise}
  }
  await p.goto(root+'/#/meeting-desk')
  await open()
  assert.equal(await btn('存到日历').count(),3)
  await start(0).focus()
  await p.keyboard.press('Enter')
  await panel.waitFor()
  assert.ok(await panel.evaluate(el=>el===document.activeElement))
  await p.keyboard.press('Escape')
  await panel.waitFor({state:'hidden'})
  assert.ok(await start(0).evaluate(el=>el===document.activeElement))
  assert.equal(downloads.length,0)
  await preview(0)
  await clip('calendar-private',panel)
  const uid=await read(first.reviewAt)
  await p.setViewportSize({width:335,height:748})
  await preview(0)
  await clip('calendar-private-narrow',panel)
  assert.ok(await p.locator('.ma-duties').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.equal(await read(first.reviewAt),uid)
  await preview(3)
  assert.notEqual(await read(second.reviewAt),uid)
  assert.equal(downloads.length,3)
  assert.deepEqual(posts,[])
  console.log('✓ 逐次复核、键盘取消、桌面及窄屏、单条私密快照、同时点独立身份。未发出写请求')
  await preview(0)
  const release=await pendingDownload()
  await btn('取消').click()
  await release()
  await panel.waitFor({state:'hidden'})
  await preview(0)
  await p.route('**/v1/'+path,route=>route.abort('failed'),{times:1})
  await btn('下载 .ics').click()
  await p.getByText(/暂时无法核对进度，未下载/).waitFor()
  assert.equal(downloads.length,3)
  assert.equal(await btn('存到日历').count(),0)
  await btn('核对进度').click()
  await start(0).waitFor()
  console.log('✓ 下载复核中取消和本机断线均不生成文件，恢复后可重新核对')
  await preview(0)
  await cmd(first,'run')
  const rechecked=await settled(job=>job.id===first.id&&job.rev>first.rev)
  await stale(3)
  await preview(0)
  const followAt=new Date(due+3600000).toISOString()
  await change(rechecked,'reschedule',{followAt})
  await stale(3)
  await preview(0)
  assert.notEqual(await read(followAt),uid)
  await preview(0)
  await cmd(await current(first),'pause')
  await stale(4)
  assert.equal(await start(0).count(),0)
  await preview(3)
  await change(second,'close',{receipt:'合成样本物料已核实'})
  await stale(4)
  assert.equal(await start(3).count(),0)
  await preview(4)
  await cmd(revoke,'revoke')
  await stale(4)
  assert.equal(await btn('存到日历').count(),0)
  console.log('✓ 原职责复查版本变化、改期、暂停、已办和撤销阻止旧预览下载')
  await cmd(await current(first),'resume')
  await settled(job=>job.id===first.id)
  await btn('核对进度').click()
  await preview(0)
  await api('meetings/archive',{op:'remove',confirmed:true,id})
  await btn('下载 .ics').click()
  await p.getByText(/已从其他窗口删除/).waitFor()
  assert.equal(downloads.length,4)
  await btn('关闭').click()
  assert.equal((await api('meetings/archive',save)).linked,true)
  await open()
  await preview(0)
  const releaseAfterSwitch=await pendingDownload()
  const switched=await api('demo/actor',{actor:'buyer'})
  await releaseAfterSwitch()
  await panel.waitFor({state:'hidden'})
  assert.equal(downloads.length,4)
  await api(path,undefined,404,undefined,switched.rev)
  assert.deepEqual(posts,[])
  console.log('✓ 删除纪要及切岗立即停止下载，其他工作区无法访问原提醒')
})
