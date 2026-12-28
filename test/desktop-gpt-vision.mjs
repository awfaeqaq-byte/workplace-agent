import assert from 'node:assert/strict'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {withTestWorkbench} from './meeting-server.mjs'

// Legacy service: image consent belongs to an explicit browse request.
// Real paired chat, two isolated Chrome instances, a synthetic website and a
// fake CLI which must decode each JPEG to choose between same-name links.
if(process.platform==='darwin')await withTestWorkbench(async({p,pairHome,root,ctx,session})=>{
  await pairHome()
  const endpoint=root+'/v1/chat/desktop'
  const headers={origin:root,'sec-fetch-site':'same-origin','x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session)}
  const post=data=>ctx.request.post(endpoint,{headers,data})
  const editor=p.getByLabel('给管家发消息',{exact:true})
  const intent=p.locator('.nx-editor .hm-intent')
  const prepare=async(text,preview)=>{
    await editor.fill(text)
    await intent.filter({hasText:preview}).waitFor()
  }
  const send=async op=>{
    const [r]=await Promise.all([p.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op===op),editor.press('Enter')])
    const payload=r.request().postDataJSON()
    const data=await r.json()
    assert.equal(r.status(),200,JSON.stringify(data))
    assert.doesNotMatch(JSON.stringify([data,payload]),/INPUT_ONLY|frame\.jpg|data:image|\/variant\//)
    return {payload,data}
  }
  const open=async()=>{
    await prepare('在云电脑里打开 https://course.example.org/','course.example.org')
    await send('open')
    await p.waitForRequest(r=>r.url()===endpoint&&r.postDataJSON().op==='frame'&&r.postDataJSON().view)
  }
  await open()
  await prepare('在当前网页浏览一条课程详情','网页局部截图')
  await p.getByRole('button',{name:'仅文字',exact:true}).click()
  await intent.filter({hasText:'仅向 Codex'}).waitFor()
  const text=await send('browse')
  assert.equal(text.payload.image,undefined)
  assert.match(text.data.reply,/请提供具体的课程名称/)
  for(let i=0;i<2;i++){
    if(i)await open()
    await prepare('按画面告诉我哪个链接是蓝色的？','仅查看当前页')
    const answer=await send('browse')
    assert.equal(answer.data.task.state,'done',JSON.stringify(answer.data))
    assert.match(answer.data.reply,i?/左侧是蓝色/:/右侧是蓝色/)
    await prepare('按画面打开蓝色课程链接','网页局部截图')
    const {payload,data}=await send('browse')
    assert.equal(payload.image,true)
    assert.equal(payload.view,answer.payload.view)
    assert.equal(data.task.state,'done',JSON.stringify(data))
    assert.match(data.reply,/七节课/)
    const duplicate=await post(payload)
    assert.equal(duplicate.status(),200)
    assert.equal((await duplicate.json()).replayed,true)
    assert.equal((await post({...payload,image:undefined})).status(),409)
    for(const image of [false,'frame.jpg',{path:'desktop.jpg'}]){
      assert.equal((await post({...payload,image})).status(),400)
    }
  }
  console.log('通过 · 仅文字不传图，两次翻转同名链接的背景色，CLI 读取真实像素并核对新页面')
},{codex:true,desktopFixture:true,legacyDesktop:true})
