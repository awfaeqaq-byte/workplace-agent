// Real composer and cloud desktop in a disposable profile. The only image
// the fixture CLI should ever see is a masked crop from our synthetic page.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {selectSource,currentSource} from './chat-menu.mjs'
import {withTestWorkbench} from './meeting-server.mjs'

if(process.platform==='darwin')await withTestWorkbench(async({root,p,pairHome,btn,testDataDir})=>{
  const endpoint=root+'/v1/chat/desktop'
  const editor=p.getByLabel('给管家发消息',{exact:true})
  const permission=p.getByRole('region',{name:'网页看图授权'})
  const desktop=p.getByRole('region',{name:'云电脑',exact:true})
  const history=p.getByRole('region',{name:'当前对话记录',exact:true})
  const status=history.getByRole('article').last().getByRole('status')
  let granted=false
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
    if(['choose','agent','plan','imageConsent'].includes(op))return route.continue()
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

  await p.getByText('联网就绪',{exact:true}).waitFor()
  const journal=()=>readFile(join(testDataDir,'desktop-options-events'),'utf8')
  const responseFor=op=>p.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op===op)
  async function choose(goal){
    await editor.fill(goal)
    assert.equal(await btn('启用看图').count(),0)
    assert.equal(await permission.count(),0)
    assert.equal(await p.getByLabel('选择资料来源').count(),0)
    const [response]=await Promise.all([responseFor('choose'),editor.press('Enter')])
    const sent=response.request().postDataJSON()
    assert.equal(sent.goal,goal)
    assert.equal(sent.image,granted||undefined)
    assert.equal(sent.promptImage,granted?undefined:true)
    const data=await response.json()
    assert.equal(response.status(),200,JSON.stringify(data))
    return data.choice
  }
  async function browse(goal,action,expected,previous,decision){
    const execution=responseFor('agent')
    execution.catch(()=>{})
    const choice=await choose(goal)
    assert.equal(choice.action,action)
    if(previous)assert.equal(choice.view,previous)
    if(decision){
      await permission.waitFor()
      assert.match(await journal(),/screenshot\n$/,'授权前不得提供截图')
      if(decision==='仅本次允许'){
        await btn('收起云电脑').click()
        await history.getByRole('article').last().getByRole('button',{name:'查看云电脑'}).click()
        await permission.waitFor()
      }
      const [consent]=await Promise.all([responseFor('imageConsent'),btn(decision).click()])
      assert.equal(consent.status(),200)
      assert.equal(consent.request().postDataJSON().allow,decision!=='用文字继续')
      granted=decision==='本次对话允许'||decision==='此工作区允许'
      await permission.waitFor({state:'hidden'})
    }
    const response=await execution
    const data=await response.json()
    assert.equal(response.status(),200,JSON.stringify(data))
    assert.equal(data.task.state,'done',JSON.stringify(data.task))
    assert.match(data.reply,expected)
    assert.doesNotMatch(JSON.stringify(data),/INPUT_ONLY|frame\.jpg|data:image|\/variant\//)
    await status.filter({hasText:expected}).waitFor()
    if(decision==='用文字继续')return previous
    const frame=await p.waitForRequest(r=>{
      if(r.url()!==endpoint)return false
      const {op,view}=r.postDataJSON()
      return op==='frame'&&!!view&&view!==previous
    })
    return frame.postDataJSON().view
  }

  // Identical labels, opposite colours on the second visit. A model that
  // picks the same DOM position twice cannot get both seven-lesson results.
  let view=await browse(open,'open',/课程目录/)
  // Start from a new conversation with no saved turns. A live receipt may
  // offer an editor, but must never submit a job or import the website text.
  await p.route(/\/v1\/(?:live|studio)(?:[/?]|$)/,route=>{
    if(route.request().method()==='GET')return route.continue()
    unexpected.push('unexpected submission '+route.request().url())
    return route.abort()
  })
  for(const [goal,kind,button,title,field,material] of [
    ['先读当前目录，再每天跟进课程报价','watch','打开跟进草稿','持续跟进','跟进目标','本机资料'],
    ['读完当前目录后，帮我分析课时','studio','打开分析草稿','执行任务','执行目标','执行资料']
  ]){
    const reading=responseFor('agent')
    assert.equal((await choose(goal)).action,'read')
    const data=await (await reading).json()
    assert.equal(data.task?.state,'done',JSON.stringify(data))
    assert.equal(data.draft,kind)
    assert.equal(data.suggestedUrl,kind==='watch'?'https://course.example.org/':undefined)
    const offer=history.getByRole('article').last().getByRole('button',{name:button,exact:true})
    await offer.waitFor()
    const card=history.getByRole('article',{name:title,exact:true})
    assert.equal(await card.count(),0)
    await editor.fill('尚未提交的下一句话')
    await offer.click()
    await card.waitFor()
    const target=card.getByRole('textbox',{name:field})
    assert.equal(await target.inputValue(),goal)
    assert.equal(await card.getByRole('textbox',{name:material}).inputValue(),'')
    assert.equal(await editor.inputValue(),'尚未提交的下一句话')
    if(kind==='watch'){
      const url=card.getByRole('textbox',{name:'公开网址'})
      assert.equal(await url.inputValue(),'https://course.example.org/')
      await url.fill('')
      await target.fill('每周跟进课程报价')
      assert.equal(await url.inputValue(),'')
      await url.fill('https://course.example.org/catalog')
    }
    await target.fill('编辑后暂不提交')
    if(kind==='watch')assert.equal(await card.getByRole('textbox',{name:'公开网址'}).inputValue(),'https://course.example.org/catalog')
    await card.getByRole('button',{name:'关闭此操作'}).click()
    await btn('放弃草稿').click()
    await card.waitFor({state:'hidden'})
    assert.deepEqual(unexpected,[])
  }
  const currentWatch=history.getByRole('article',{name:'持续跟进',exact:true})
  assert.deepEqual(await choose('每天帮我盯这个页面'),{op:'watch',suggestedUrl:'https://course.example.org/'})
  await currentWatch.waitFor()
  assert.equal(await currentWatch.getByRole('textbox',{name:'公开网址'}).inputValue(),'https://course.example.org/')
  assert.equal(await currentWatch.getByRole('textbox',{name:'跟进目标'}).inputValue(),'每天帮我盯这个页面')
  await currentWatch.getByRole('button',{name:'关闭此操作'}).click()
  await btn('放弃草稿').click()
  await currentWatch.waitFor({state:'hidden'})
  assert.deepEqual(unexpected,[])
  const target='点开蓝色那门课程'
  await browse(target,'screenshot',/无法根据文字判断/,view,'用文字继续')
  assert.doesNotMatch(await journal(),/blue|click/)
  view=await browse(target,'screenshot',/七节课/,view,'仅本次允许')
  // Ask for pixels mid-task after a navigation. Consent must not replay the navigation.
  view=await browse(open+' 并点开蓝色那门课程','open',/七节课/,view,'本次对话允许')
  // A later visual task can use the session grant. Ordinary tools still receive no image.
  view=await browse(open,'open',/课程目录/,view)
  view=await browse(target,'screenshot',/七节课/,view)
  assert.deepEqual(operations.filter(op=>op==='imageConsent'),Array(3).fill('imageConsent'))
  const ask=await choose('我想看另一个，你知道指哪个吗')
  assert.deepEqual(ask,{op:'ask',reply:'请告诉我另一门课程的名称。'})
  await status.filter({hasText:ask.reply}).waitFor()
  assert.equal(operations.at(-1),'choose','追问不应提交执行请求')
  await btn('发送范围').click()
  await btn('撤销本次对话看图授权').click()
  granted=false
  await p.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click()
  const start=operations.length
  const reading=responseFor('agent')
  const analysis=await choose('核对一下当前网页的数据\n只读当前页')
  assert.equal(analysis.action,'read')
  assert.equal((await reading).status(),200)
  await status.filter({hasText:'页面记录七节课'}).waitFor()
  // The same URL goes straight to chat when the user limits this message.
  await editor.fill(open)
  await selectSource(p,'general')
  assert.equal(await currentSource(p),'general')
  await editor.press('Enter')
  await history.getByText('本轮仅作文字回答。',{exact:true}).waitFor()
  assert.deepEqual(operations.slice(start),['choose','agent','chat'])
  assert.equal(await currentSource(p),'auto')

  const files=await choose('请展示工作成果所在的文件夹')
  assert.deepEqual(files,{op:'files'})
  await desktop.getByRole('button',{name:'导入',exact:true}).waitFor()
  const plan=await choose('准备一条统计工作目录文件数量的命令')
  assert.deepEqual(plan,{op:'plan'})
  await desktop.getByText('统计工作目录中的文件数量。',{exact:true}).waitFor()
  assert.equal(await desktop.getByLabel('云电脑命令').inputValue(),'find . -type f | wc -l')
  await desktop.getByRole('button',{name:'确认并运行'}).waitFor()
  assert.deepEqual(operations.slice(start),['choose','agent','chat','choose','choose','plan'])
  assert.deepEqual(unexpected,[])
  assert.deepEqual(await choose('每天跟进课程报价'),{op:'watch'})
  await p.getByRole('article',{name:'持续跟进',exact:true}).waitFor()
  assert.equal(operations.at(-1),'choose')
  const events=await readFile(join(testDataDir,'desktop-options-events'),'utf8')
  assert.deepEqual(events.trim().split('\n'),[
    'open','finish','read','watch','read','studio','watch','screenshot','finish','screenshot','blue right','click','finish',
    'open','screenshot','blue left','click','finish',
    'open','finish','screenshot','blue right','click','finish',
    'ask','read','finish','chat','files','terminal','plan','watch'
  ])
  await p.reload()
  await p.getByText('联网就绪',{exact:true}).waitFor()
  assert.equal(await history.getByRole('button',{name:/打开(跟进|分析)草稿/}).count(),0)
  assert.equal(await p.locator('[data-home-work]').count(),0)
  assert.deepEqual(unexpected,[])
  // A persistent grant requires a distinct user decision, survives a reload,
  // and can be revoked without clearing the paired desktop or chat.
  const fresh=await browse(open,'open',/课程目录/)
  await browse(target,'screenshot',/七节课/,fresh,'此工作区允许')
  await p.reload()
  await p.getByText('联网就绪',{exact:true}).waitFor()
  assert.deepEqual(await choose('请展示工作成果所在的文件夹'),{op:'files'})
  await btn('发送范围').click()
  await btn('撤销此工作区看图授权').click()
  granted=false
  await p.reload()
  await p.getByText('联网就绪',{exact:true}).waitFor()
  assert.deepEqual(await choose('请展示工作成果所在的文件夹'),{op:'files'})
  assert.deepEqual(unexpected,[])
  console.log('通过 · 工作区看图授权跨刷新及撤销、浏览后接续跟进和分析草稿、按需看图、文字继续、对话授权与撤销、单次资料限制、模型追问、打开文件和待确认的命令')
},{codex:true,desktopFixture:'options'})
