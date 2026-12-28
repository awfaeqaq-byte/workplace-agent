// Real composer and cloud desktop in a disposable profile. The only image
// the fixture CLI should ever see is a masked crop from our synthetic page.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {withTestWorkbench} from './meeting-server.mjs'

if(process.platform==='darwin')await withTestWorkbench(async({root,p,pairHome,btn,testDataDir})=>{
  const endpoint=root+'/v1/chat/desktop'
  const editor=p.getByLabel('给管家发消息',{exact:true})
  const preview=p.locator('.nx-desktop-choice')
  const desktop=p.getByRole('region',{name:'云电脑',exact:true})
  const history=p.getByRole('region',{name:'当前对话记录',exact:true})
  const status=history.getByRole('article').last().getByRole('status')
  const source=p.getByLabel('选择资料来源')
  const open='打开 https://course.example.org/'
  const operations=[],unexpected=[]
  await p.route(/\/v1\/(agent|workspace)\//,route=>{
    unexpected.push(new URL(route.request().url()).pathname)
    return route.abort()
  })
  await p.route(endpoint,route=>{
    const {op}=route.request().postDataJSON()
    if(['state','frame','task','tasks'].includes(op))return route.continue()
    operations.push(op)
    if(['choose','agent','plan'].includes(op))return route.continue()
    // No command may run, even if a faulty build skips the approval UI.
    unexpected.push(op)
    return route.abort()
  })
  await p.route(root+'/v1/chat/send',route=>{
    const body=route.request().postDataJSON()
    operations.push('chat')
    if(body.source==='general'&&body.text===open&&!body.autoBrowser&&!body.computer)return route.continue()
    unexpected.push('chat')
    return route.abort()
  })
  await pairHome()

  async function prepare(goal,allowImage=false){
    await editor.fill(goal)
    await preview.waitFor()
    assert.equal(await btn('启用看图').getAttribute('aria-pressed'),'false','新一轮不能沿用上一轮授权')
    if(allowImage){
      await btn('启用看图').click()
      assert.equal(await btn('仅文字').getAttribute('aria-pressed'),'true')
    }
  }
  const responseFor=op=>p.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op===op)
  async function choose(goal,image=false){
    await prepare(goal,image)
    const [response]=await Promise.all([responseFor('choose'),editor.press('Enter')])
    const sent=response.request().postDataJSON()
    assert.equal(sent.goal,goal)
    assert.equal(sent.image,image||undefined)
    const data=await response.json()
    assert.equal(response.status(),200,JSON.stringify(data))
    return data.choice
  }
  async function browse(goal,action,expected,previous){
    const execution=responseFor('agent')
    execution.catch(()=>{})
    const choice=await choose(goal,action==='screenshot')
    assert.equal(choice.action,action)
    if(previous)assert.equal(choice.view,previous)
    const response=await execution
    const data=await response.json()
    assert.equal(response.status(),200,JSON.stringify(data))
    assert.equal(data.task.state,'done',JSON.stringify(data.task))
    assert.match(data.reply,expected)
    assert.doesNotMatch(JSON.stringify(data),/INPUT_ONLY|frame\.jpg|data:image|\/variant\//)
    await status.filter({hasText:expected}).waitFor()
    const frame=await p.waitForRequest(r=>{
      if(r.url()!==endpoint)return false
      const {op,view}=r.postDataJSON()
      return op==='frame'&&!!view&&view!==previous
    })
    return frame.postDataJSON().view
  }

  // Identical labels, opposite colours on the second visit. A model that
  // picks the same DOM position twice cannot get both seven-lesson results.
  let view
  for(let round=0;round<2;round++){
    view=await browse(open,'open',/课程目录/,view)
    view=await browse('点开蓝色那门课程','screenshot',/七节课/,view)
  }
  assert.deepEqual(operations,Array(4).fill(['choose','agent']).flat())
  // No navigation here: the subsequent draft must reset because a turn
  // ended, even if the same document and view are still displayed.
  const ask=await choose('我想看另一个，你知道指哪个吗',true)
  assert.deepEqual(ask,{op:'ask',reply:'请告诉我另一门课程的名称。'})
  await status.filter({hasText:ask.reply}).waitFor()
  assert.equal(operations.length,9,'追问不应提交执行请求')

  const reading=responseFor('agent')
  const analysis=await choose('核对一下当前网页的数据\n只读当前页')
  assert.equal(analysis.action,'read')
  assert.equal((await reading).status(),200)
  await status.filter({hasText:'页面记录七节课'}).waitFor()
  // The same URL used above must go straight to chat after an explicit
  // opt-out, even if the user first toggled vision on for the draft.
  await prepare(open,true)
  await btn('仅对话').click()
  await preview.waitFor({state:'hidden'})
  assert.equal(await source.inputValue(),'general')
  await editor.press('Enter')
  await history.getByText('本轮仅作文字回答。',{exact:true}).waitFor()
  assert.deepEqual(operations.slice(8),['choose','choose','agent','chat'])
  await source.selectOption('auto')

  const files=await choose('请展示工作成果所在的文件夹')
  assert.deepEqual(files,{op:'files'})
  await desktop.getByRole('button',{name:'导入',exact:true}).waitFor()
  const plan=await choose('准备一条统计工作目录文件数量的命令')
  assert.deepEqual(plan,{op:'plan'})
  await desktop.getByText('统计工作目录中的文件数量。',{exact:true}).waitFor()
  assert.equal(await desktop.getByLabel('云电脑命令').inputValue(),'find . -type f | wc -l')
  await desktop.getByRole('button',{name:'确认并运行'}).waitFor()
  assert.deepEqual(operations.slice(8),['choose','choose','agent','chat','choose','choose','plan'])
  assert.deepEqual(unexpected,[])
  assert.deepEqual(await choose('每天跟进课程报价'),{op:'watch'})
  await p.getByRole('article',{name:'持续跟进',exact:true}).waitFor()
  assert.equal(operations.at(-1),'choose')
  const events=await readFile(join(testDataDir,'desktop-options-events'),'utf8')
  assert.deepEqual(events.trim().split('\n'),[
    'open','finish','screenshot','blue right','click','finish',
    'open','finish','screenshot','blue left','click','finish',
    'ask','read','finish','chat','files','terminal','plan','watch'
  ])
  console.log('通过 · 单轮看图选择同名链接、授权重置、仅对话、模型追问、打开文件和待确认的命令')
},{codex:true,desktopFixture:'options'})
