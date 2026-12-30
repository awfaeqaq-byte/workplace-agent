import {strict as assert} from 'node:assert'
import test from 'node:test'
import {matchesSearchSite,proposedHomepage,webIntent,webTask} from '../shared/web-intent.ts'

test('网页直达 · 区分打开首页与指定 B 站站内检索',()=>{
  for(const text of [
    '打开B站','请打开 B 站官网。','打开 bilibili','用浏览器打开哔哩哔哩首页','请打开网页 https://www.bilibili.com/',
  ])assert.deepEqual(webIntent(text),{kind:'open',target:'https://www.bilibili.com/'},text)
  for(const text of [
    '在 B 站搜 编程入门 JS','打开bilibili搜索 编程入门 JS','请帮我在哔哩哔哩上搜索 编程入门 JS',
    '用浏览器打开B站，然后搜索 编程入门 JS','打开 B 站并搜索编程入门 JS','在 B 站官网搜搜 编程入门 JS',
  ])assert.deepEqual(webIntent(text),{kind:'open',target:'https://search.bilibili.com/all?keyword='+encodeURIComponent('编程入门 JS')},text)
})

test('网页直达 · 快手中英文名称与云电脑指向同一首页，不改写否定和指定引擎',()=>{
  for(const text of ['打开快手','请打开快手网页版','打开 Kuaishou','去快手看看']){
    assert.deepEqual(webIntent(text),{kind:'open',target:'https://www.kuaishou.com/'},text)
  }
  assert.equal(webIntent('不要打开快手'),null)
  assert.deepEqual(webIntent('用百度搜快手'),{kind:'search',target:'快手'})
})

test('站点授权 · 指定搜索位置时，检索词中的站名不能授权另一平台',()=>{
  for(const [goal,host] of [['在百度搜索快手','www.baidu.com'],['在B站搜索快手','www.bilibili.com'],
    ['在 www.bilibili.com 搜索快手','www.bilibili.com'],['用快手检索百度','www.kuaishou.com']]){
    const other=host==='www.kuaishou.com'?'www.baidu.com':'www.kuaishou.com'
    assert.equal(matchesSearchSite(goal,host),true,goal)
    assert.equal(matchesSearchSite(goal,other),false,goal)
    assert.equal(proposedHomepage(goal,'https://'+other+'/'),undefined,goal)
    assert.equal(proposedHomepage(goal,'https://'+host+'/'),'https://'+host+'/',goal)
  }
  assert.equal(matchesSearchSite('在 kuaishou.com.example.org 搜索露营','www.kuaishou.com'),false)
  assert.equal(matchesSearchSite('搜索露营','example.org'),true)
})

test('站点授权 · 明确给出完整根域名时接受官方首页和站名，拒绝路径与嵌套域',()=>{
  const home='https://www.bilibili.com/'
  for(const input of ['https://www.bilibili.com','https://www.bilibili.com/','www.bilibili.com','bilibili.com/']){
    assert.equal(proposedHomepage('打开 '+input,home),home)
    assert.equal(proposedHomepage('打开 '+input,'哔哩哔哩'),home)
  }
  for(const input of ['www.bilibili.com/video','https://www.bilibili.com/?q=哔哩哔哩',
    'www.bilibili.com.example.org','example.org/www.bilibili.com','https://foo@www.bilibili.com/']){
    assert.equal(proposedHomepage('打开 '+input,'哔哩哔哩'),undefined,input)
  }
})

test('网页直达 · 保留公开网址和完整搜索原词',()=>{
  for(const [text,target] of [
    ['访问 https://example.com/research?q=watch','https://example.com/research?q=watch'],
    ['打开网址 http://example.org/path','http://example.org/path'],
    ['请访问 example.com','https://example.com/'],
    ['打开百度','https://www.baidu.com/'],
  ])assert.deepEqual(webIntent(text),{kind:'open',target},text)
  for(const [text,target] of [
    ['用浏览器搜索xxx','xxx'],['开网页搜索 bilibili 官方公告','bilibili 官方公告'],
    ['使用百度搜B站','B站'],['打开百度搜索 bilibili','bilibili'],['用百度搜 bilibili','bilibili'],
    ['打开网页，搜“机械臂价格”','机械臂价格'],
    ['请帮我上网搜一下 机械臂 AR6 报价','机械臂 AR6 报价'],
    ['打开浏览器并搜索北京天气','北京天气'],['网页搜索 B站 财报','B站 财报'],
  ])assert.deepEqual(webIntent(text),{kind:'search',target},text)
})

test('网页直达 · 完整站名从本机目录匹配，界面能预览网址和原词',()=>{
  for(const [text,siteName] of [
    ['开网页搜bilibili','bilibili'],['帮我打开浏览器搜索哔哩哔哩','哔哩哔哩'],
    ['打开浏览器，帮我搜一下 bilibili','bilibili'],['打开一个网页搜下B站','B站'],
    ['在浏览器里搜索 BILIBILI','BILIBILI'],['搜一下bilibili','bilibili'],['搜索 bilibili','bilibili'],
    ['打开浏览器搜索“bilibili”','bilibili'],
  ])assert.deepEqual(webIntent(text),{kind:'open',target:'https://www.bilibili.com/',siteName},text)
  assert.deepEqual(webIntent('搜维基百科'),{kind:'open',target:'https://zh.wikipedia.org/',siteName:'维基百科'})
})

test('网页直达 · 讨论、引用、否定、身份不明、指定引擎与复合要求不降级成单步查询',()=>{
  for(const text of [
    'bilibili','B站官网','我刚刚让他开网页搜bilibili他怎么不会啊','打开网页搜索是什么意思',
    '能不能打开B站','教我打开网页搜索b站','不要打开 B站','打开浏览器不要联网','开网页搜B站吗？',
    '只解释“开网页搜bilibili”','他让我开网页搜bilibili','例如打开B站','开网页搜bilibili这句话翻译成英文',
    '打开浏览器，搜索框输入b站但不要提交','用浏览器在谷歌搜b站','用必应搜bilibili',
    '开网页搜B站，再打开第一条','在 B 站搜猫并播放第一条','打开B站然后下载视频','开网页搜bilibili并截图',
    '搜索天气然后发给同事','搜索北京天气并总结','打开网站','用浏览器搜索','开网页搜一下','搜索\n打开 B 站',
    '打开 https://example.com，读取网页标题和正文，保存为 example.txt','打开https://example.com/并保存',
    '搜索天气再告诉我穿搭建议',
  ])assert.equal(webIntent(text),null,text)
})

test('网页直达 · 不转交凭据、内部资料、私有地址或文件路径',()=>{
  for(const text of [
    '搜索客户名单','网页搜索我的手机号','搜一下 test@example.org','打开公司内部报表.csv',
    '搜索 /Users/me/private.txt','网页搜索 13800138000','上网搜索 API_KEY=example',
    '打开 file:///tmp/report','打开 chrome://settings','打开 javascript:alert(1)',
    '打开https://example.com/?access_token=x','访问https://example.com/#session=x','打开 https://example.com/?code=test',
    '打开 https://example.com/%XX','搜索 \ud800',
    '打开https://alice:secret@example.com','开网页搜 https://example.com/?sig=abc',
    '打开 http://127.0.0.1/','打开 https://work.internal/','打开 http://localhost:4322/',
    '上网搜索'+'猫'.repeat(301),'搜索凭据\u200b信息',
  ])assert.equal(webIntent(text),null,text)
})

test('网页直达 · 明确检索会议产品和资料可用，邀请链接和入会数据拒绝直达',()=>{
  for(const s of [
    '打开 https://example.org/join?pwd=DemoPass',
    '打开 https://meeting.tencent.com/dm/fake',
    '访问 http://meeting.tencent.com/dm/fake',
    '打开 https://meet.google.com/abc-defg-hij',
    '打开 https://example.org/?return=https%3A%2F%2Fmeet.google.com%2Faaa-bbbb-ccc',
    '打开 https://example.org/?passcode=DEMO',
    '访问 https://example.org/?%70wd=DEMO',
    '搜索会议号 654-321-987','搜索 meeting ID 1234',
  ])assert.equal(webIntent(s),null,s)
  assert.equal(webIntent('在 B 站搜会议总结')?.target,'https://search.bilibili.com/all?keyword='+encodeURIComponent('会议总结'))
  assert.deepEqual(webIntent('搜索会议纪要模板'),{kind:'search',target:'会议纪要模板'})
  assert.deepEqual(webIntent('打开 https://docs.feishu.cn/docx/example'),{kind:'open',target:'https://docs.feishu.cn/docx/example'})
})

test('网页续问 · 口语站内搜索、按序号查看与读完后总结保持完整指令',()=>{
  for(const s of ['在里面搜机械臂','请帮我在里边搜一下机械臂','在这个网站里搜索机械臂','在这里面再搜机械臂','在里面搜一下“机械臂”'])
    assert.deepEqual(webTask(s),{refine:'机械臂'},s)
  for(const s of ['帮我再看看第二条','再看一下第二条结果','看第二个视频','接着看第 2 个'])
    assert.deepEqual(webTask(s),{result:2},s)
  assert.deepEqual(webTask('在里面搜机械臂，帮我再看一下第二条'),{refine:'机械臂',result:2})
  for(const s of ['读完以后总结这个页面','看完这个网页后帮我总结一下','读完这个页面之后概括要点'])
    assert.deepEqual(webTask(s),{current:true,view:'text',summarize:true},s)
  assert.deepEqual(webTask('打开第二条，读完以后总结这个页面'),{result:2,view:'text',summarize:true})
  for(const s of ['返回','返回刚才的搜索结果','回到结果列表','回到上一页'])
    assert.deepEqual(webTask(s),{returnResults:true},s)
  assert.deepEqual(webTask('返回搜索结果，再看第二条'),{returnResults:true,result:2})
  assert.deepEqual(webTask('换一个'),{chooseAnother:true})
  assert.deepEqual(webTask('换一条看看'),{chooseAnother:true})
  assert.deepEqual(webTask('帮我看下一条'),{nextResult:true})
  assert.deepEqual(webTask('换下一个视频并读一下简介'),{nextResult:true,view:'text'})
})
test('网页续问 · 否定、转述、模糊目标或外部操作不降级成续搜和换页',()=>{
  for(const s of ['不要返回','上一页写着什么','怎么返回','返回上一个账号','请不要换一个','换一个收款人',
    '换一个并下载','在里面搜客户合同','在里面搜会议号 123-456-789','在里面搜机械臂并发给采购',
    '在里面搜机械臂然后登录','请告诉我怎么在里面搜机械臂','读完以后总结这个页面并发送给他',
    '读完以前不要总结这个页面','返回搜索结果并登录','在里面搜机械臂，再点第二个并播放','换一个，保存为 新的.txt',
    '在里面搜这个','点击下一页并下单','读完以后总结我的内部资料','在里面搜机械臂，有结果再支付'])
    assert.equal(webTask(s),null,s)
})
