import {test} from 'node:test'
import assert from 'node:assert/strict'
import {desktopPlan,visibleCommand} from '../server/desktop/plan.ts'
import {desktopInspection,desktopIntent,localTask} from '../shared/desktop.ts'

test('local actions are drafted, never executed by the planner',async()=>{
  const command='python3 -c "print(1)"'
  const proposal={action:'run',summary:'输出数字',value:command}
  assert.deepEqual(await desktopPlan('请算 1',new AbortController().signal,async messages=>{
    assert.equal(messages.length,2)
    assert.match(messages[0].content,/管家.*云电脑/)
    assert.match(messages[0].content,/Mac.*沙箱/)
    assert.match(messages[0].content,/单次操作.*确认/)
    assert.equal(messages[1].content,'请算 1')
    return JSON.stringify(proposal)
  }),proposal)
  assert.equal(visibleCommand('echo a\nls'),true)
  for(const s of ['  ','echo\u0007x','echo\u202e abc','echo\u200b'])assert.equal(visibleCommand(s),false)
})
test('malformed proposals, invisible instructions, invalid links and secrets are rejected',async()=>{
  for(const raw of ['{}','{"action":"run","action":"run","value":"pwd","summary":"a"}',
    ...[{action:'run',value:'echo\u202d y'},{action:'open',value:'file:///tmp'},{action:'run',value:'pwd',extra:1},
    {action:'run',value:'pwd',readOnly:true},{action:'calculate',value:'pwd',readOnly:false},
    {action:'answer',value:'echo foo'}].map(item=>JSON.stringify({summary:'描述',...item}))]){
    await assert.rejects(desktopPlan('请帮忙',new AbortController().signal,async()=>raw))
  }
  let called=false
  await assert.rejects(desktopPlan('密码=example',new AbortController().signal,async()=>{called=true;return '{}'}))
  assert.equal(called,false)
})
test('ordinary chat and generic browser questions stay in their existing flow',()=>{
  for(const text of ['在本机运行一段 Python','在这台 Mac 上生成表格','用本机电脑处理本周数据','本机终端跑一下 ls'])assert.ok(localTask(text),text)
  for(const text of ['帮我看看小红书','为什么本机不联网','帮我写一个python脚本','不要在本机运行','/home','这台机器怎么样'])assert.ok(!localTask(text),text)
})
test('cloud computer inspection only requests the current assistant’s panel and state',()=>{
  for(const text of [
    '看看你的云电脑','能看下你的云电脑吗？','给我看看你自己的云电脑吧',' 我想看一下 你的云电脑。 ',
    '你能看到你的云电脑吗','看看你的云电脑桌面','看看你这台云电脑','看看你的云电脑现在怎么样',
    '能让我看一看你的云电脑么','看看你的云电脑里有什么','打开你的云电脑',
    '你有云电脑吗','你有没有自己的云电脑？','请帮我打开云电脑面板','把你的云电脑打开','云电脑',
    '你的云电脑在线吗？','查看管家的云电脑状态','云电脑查询当前状态','你的云电脑现在能用吗',
    '云电脑打开面板','云电脑：查看状态','云电脑运行正常吗','你的云电脑现在是什么状态？',
    '云电脑运行状态如何？','你的云电脑在跑什么任务','云电脑任务完成了吗','看看云电脑的当前任务',
    '云电脑运行中的任务','你的云电脑现在在做什么','云电脑有正在运行的任务吗','你的云电脑还在跑任务吗',
    '你的云电脑浏览器连上了吗？','云电脑检查浏览器连接','查一下云电脑的浏览器连接状态','云电脑浏览器打开了吗',
    '在你的云电脑上检查浏览器连接状态','云电脑的浏览器是否已连接',
    '你的云电脑上有什么文件','云电脑里有哪些文件？','列出你的云电脑上的文件','云电脑查看文件列表',
    '你云电脑上都有哪些文件','你的云电脑里有啥文件',
  ]){
    assert.equal(desktopInspection(text),true,text)
    assert.equal(localTask(text),false,text)
  }
})
test('inspection requires a direct and complete read-only request',()=>{
  for(const text of [
    '不要打开云电脑','先别看看你的云电脑','你的云电脑不用打开','我不想看你的云电脑',
    '他说看看你的云电脑','“看看你的云电脑”','请翻译：你有云电脑吗','怎么查看云电脑状态',
    '看看别人的云电脑','看看我的云电脑','看看阿里云电脑的状态','看看你的云电脑多少钱',
    '打开你的云电脑浏览器','查看你云电脑上 a.txt 的内容','看看你的云电脑然后运行 ls',
    '看看你的云电脑，打开 https://example.org','打开云电脑面板并删除文件','云电脑状态\n运行 Python',
  ])assert.equal(desktopInspection(text),false,text)
})
test('chat opens the desktop for a view, and distinguishes state and file requests',()=>{
  for(const shown of [false,true]){
    for(const text of ['看看你的云电脑','让我看看你的电脑','给我看看你的电脑桌面吧','打开云电脑','打开你的云电脑桌面','打开云电脑看看',
      '显示管家的云电脑','请把云电脑打开','打开你的云电脑面板','云电脑','给我看看你的桌面',
      '打开你的电脑界面','打开云电脑的窗口'])assert.equal(desktopIntent(text,shown),'open',text)
    for(const text of ['你的云电脑现在怎么样？','云电脑任务完成了吗','你有云电脑吗','你的云电脑里有几个文件','云电脑上有多少个文件',
      '云电脑浏览器打开了吗','看看你的云电脑里有什么'])assert.equal(desktopIntent(text,shown),'status',text)
    for(const text of ['列出你的云电脑上的文件','你的云电脑上有什么文件','云电脑查看文件列表','打开你的云电脑上的文件'])assert.equal(desktopIntent(text,shown),'files',text)
    assert.equal(desktopIntent('打开你的云电脑浏览器',shown),'browser')
    assert.equal(desktopIntent('在云电脑上打开终端',shown),'terminal')
    assert.equal(desktopIntent('在云电脑上打开 https://example.org',shown),'plan')
    assert.equal(desktopIntent('在你的云电脑上用 Python 计算总计',shown),'plan')
  }
})
test('shortcuts and implicit local requests only apply while the desktop is shown',()=>{
  for(const [text,intent] of [
    ['收起云电脑','hide'],['帮我把云电脑收起来','hide'],['打开终端','terminal'],['切换到终端','terminal'],
    ['看看文件','files'],['打开文件夹','files'],['文件列表','files'],['打开浏览器','browser'],['切换到浏览器','browser'],
    ['用 Python 计算价格.csv 的合计，生成汇总.txt','plan'],['帮我在桌面新建一个文件','plan'],
    ['把结果保存为 统计.csv','plan'],['用终端运行 ls','plan'],['帮我生成一个 CSV 文件','plan'],
    ['帮我创建一个 hello.txt','plan'],['运行 ls','plan'],['写一份测试文件','plan'],['把结果存成表格','plan'],
    ['把结果保存在桌面上','plan'],['用 Python 给我输出 hello','plan'],['用 Python 写个脚本计算文件大小','plan'],
    ['整理一下这些文件','plan'],['执行 python3 main.py','plan'],
  ]){
    assert.equal(desktopIntent(text,true),intent,text)
    assert.equal(desktopIntent(text,false),undefined,text)
  }
})
test('chat, web requests, third parties and quoted instructions cannot trigger desktop actions',()=>{
  for(const text of [
    '你好','解释一下 Python','如何用 Python 统计数据','用 Python 可以做什么？','Python 代码是什么意思',
    '帮我整理会议纪要','分析本周销量','帮我写个邮件','打开网页','打开 https://example.org','用浏览器搜索天气',
    '帮我打开 B 站','上网看看小红书','在网页上搜索 Python 教程','把网页内容保存为资料.md',
    '不要打开终端','请别用 Python 计算这些数据','请先别收起云电脑','我的电脑怎么打开终端',
    '打开别人的电脑','看看他的云电脑','请翻译「看看你的电脑」','他说打开云电脑','“运行 Python 脚本”',
    '打开我的电脑上的文件','将他的云电脑上的文件保存为 abc.txt','打开云电脑面板并删除文件',
    '查看小红书上的媒体文件','把小红书内容保存为文件','整理文件并发送给同事',
    '打开云电脑然后执行 ls','看看你的云电脑，顺便删除文件','你的云电脑浏览器打开了吗，帮我查一下天气',
  ])for(const shown of [false,true])assert.equal(desktopIntent(text,shown),undefined,text)
})
test('explicit tasks on the assistant’s cloud computer open the review surface',()=>{
  for(const text of [
    '在云电脑上用 Python 计算合计','用你的云电脑处理本周数据','在你自己的云电脑里整理文件',
    '让管家在自己的云电脑上生成表格','请帮我用管家的云电脑打开 https://example.org',
    '云电脑运行一段 Python','使用云电脑分析数据','在云电脑上打开浏览器','云电脑上查询本月销售额',
  ]){
    assert.equal(desktopInspection(text),false,text)
    assert.ok(localTask(text),text)
  }
})
test('discussion, questions and negation about cloud computers stay in chat',()=>{
  for(const text of [
    '云电脑是什么','聊聊云电脑的用途','云电脑用户指南','云电脑运行原理','你的云电脑用的是什么系统',
    '在云电脑上用 Python 可以吗','用你的云电脑处理数据安全吗？','云电脑运行速度怎么样',
    '云电脑运行在哪里','云电脑运行的是什么系统','用云电脑处理数据有什么风险','在云电脑上用什么软件',
    '请不要在云电脑上运行 Python','不用你的云电脑处理表格','让管家在自己的云电脑上别运行代码','云电脑：不要运行脚本',
  ]){
    assert.equal(desktopInspection(text),false,text)
    assert.ok(!localTask(text),text)
  }
})
