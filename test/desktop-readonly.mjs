// Disposable Mac workspace, offline model and a real sandboxed terminal.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'
import {workspaceStamp} from '../shared/workspace-stamp.ts'

if(process.platform==='darwin')await withTestWorkbench(async({p,pairHome,root,ctx,session})=>{
  const desktop=p.getByRole('region',{name:'云电脑',exact:true})
  const input=p.getByLabel('给管家发消息',{exact:true})
  const results=p.locator('.ld-turn').getByText(/本机计算结果\s*30$/)
  const output=desktop.getByRole('region',{name:'终端输出'})
  const requests=[]
  p.on('request',request=>{
    if(request.url()===root+'/v1/chat/desktop'){
      const data=request.postDataJSON()
      if(data.op==='run')requests.push(data)
    }
  })
  async function send(text){
    await input.fill(text)
    await input.press('Enter')
  }
  await pairHome()
  await p.getByText('联网就绪',{exact:true}).waitFor()
  const headers={origin:root,'sec-fetch-site':'same-origin','x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session)}
  const call=data=>ctx.request.post(root+'/v1/chat/desktop',{headers,data})
  const {ticket}=await (await call({op:'state'})).json()
  const operationId=crypto.randomUUID()
  for(const extra of [{operationId},{readOnly:true},{readOnly:false,operationId},{readOnly:'true',operationId}]){
    assert.equal((await call({op:'run',command:'echo 42',ticket,...extra})).status(),400)
  }
  await send('请展示工作成果所在的文件夹')
  const [picker]=await Promise.all([p.waitForEvent('filechooser'),desktop.getByRole('button',{name:'导入',exact:true}).click()])
  await picker.setFiles({name:'统计.csv',mimeType:'text/csv',buffer:Buffer.from('10\n20\n')})
  await desktop.getByText('统计.csv',{exact:true}).first().waitFor()
  await send('统计测试文件行数')
  await desktop.getByText(/统计.csv · 2 行 · 6 字节/).waitFor()
  assert.equal(requests.length,0)
  await send('计算测试文件合计')
  await output.getByText('30',{exact:true}).waitFor()
  await results.first().waitFor()
  assert.equal(await desktop.getByRole('checkbox',{name:/本次对话自动运行/}).count(),0)
  await send('尝试修改测试文件')
  await output.getByText('执行失败',{exact:true}).waitFor()
  await p.locator('.ld-turn').getByText(/只读计算执行失败/).waitFor()
  await send('计算测试文件合计')
  await output.getByText('30',{exact:true}).waitFor()
  await results.nth(1).waitFor()
  assert.equal(requests.length,3)
  assert.ok(requests.every(r=>r.readOnly===true&&r.operationId&&!('confirmed' in r)))
  assert.equal(new Set(requests.map(r=>r.operationId)).size,3)
  assert.equal((await (await call(requests[0])).json()).replayed,true)
  const changed={...requests[0],confirmed:true}
  delete changed.readOnly
  assert.equal((await call(changed)).status(),409)
  await send('准备一条统计工作目录文件数量的命令')
  await desktop.getByText('统计工作目录中的文件数量。',{exact:true}).waitFor()
  assert.equal(requests.length,3)
  await desktop.getByRole('button',{name:'确认并运行'}).click()
  await output.getByText('已完成',{exact:true}).waitFor()
  assert.equal(requests.length,4)
  assert.equal(requests[3].confirmed,true)
  assert.equal(requests[3].readOnly,undefined)
  console.log('通过 · 本地统计、只读计算直接返回对话、沙箱拒绝写入、普通脚本单独确认')
},{codex:true,desktopFixture:'options'})
