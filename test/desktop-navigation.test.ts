import assert from 'node:assert/strict'
import test from 'node:test'
import {browserGesture,browserReceipt,desktopGesture,gesturePreview,gestureProgress} from '../src/desktop-navigation.ts'
import {allowsPageNavigation,desktopViewIntent} from '../shared/desktop-view-intent.ts'

test('对话直接浏览只用点名的固定首页，保留通用网页核阅',()=>{
  for(const q of ['能不能刷下抖音看看','你云电脑里不是有浏览器吗，在里面刷抖音不就行了','刷一下抖音']){
    const g=browserGesture(q,false,false)
    assert.deepEqual(g,{op:'site',url:'https://www.douyin.com/'})
    assert.match(gesturePreview(g!),/www\.douyin\.com/)
  }
  assert.equal(browserGesture('打开B站',false,false),undefined)
  assert.deepEqual(browserGesture('打开B站',true,false),{op:'site',url:'https://www.bilibili.com/'})
  for(const q of ['在云电脑里打开百度','在云电脑里打开 www.baidu.com','用云电脑访问 https://www.baidu.com/']){
    assert.deepEqual(browserGesture(q,false,false),{op:'site',url:'https://www.baidu.com/'})
  }
  for(const q of ['打开 https://www.baidu.com/?q=a','打开 www.baidu.com.test','打开 www.baidu.com/abc','打开 https://127.0.0.1','打开 www.baidu.com 然后点登录'])
    assert.equal(browserGesture(q,true,false),undefined)
  for(const q of ['不用打开抖音','“刷下抖音看看”','打开某人的抖音账号','https://www.douyin.com/','请把这句话翻译成英文：刷抖音','能不能刷下抖音看看，然后点赞'])
    assert.equal(browserGesture(q,true,true),undefined,q)
})
test('相对控制只在当前抖音窗口和当前话题生效',()=>{
  for(const [q,action] of [['下一条','next'],['上一条视频','previous'],['现在在播放吗','inspect']]){
    assert.equal(browserGesture(q,false,true),undefined)
    assert.equal(browserGesture(q,true,false),undefined)
    assert.deepEqual(browserGesture(q,true,true),{op:'feed',action})
  }
  for(const q of ['不要下一条','下一条商机','发给别人','给下一条点赞','下一条，然后评论','请解释下一条','“上一条”'])
    assert.equal(browserGesture(q,true,true),undefined,q)
})
test('打开、访问受限、画面未变不等于已切换或已播放',()=>{
  const next={op:'feed',action:'next'} as const
  for(const state of ['login','verification','wrongPage','unavailable','loading','unchanged','paused','playing'] as const)
    assert.doesNotMatch(browserReceipt(next,{state,changed:false}),/已切到|正在播放/)
  assert.match(browserReceipt(next,{state:'playing',changed:true}),/已切到下一条。视频正在播放/)
  assert.doesNotMatch(browserReceipt({op:'site',url:'https://www.douyin.com/'}),/正在播放/)
})

test('云电脑的明确地址与别名走同一个打开接口，不替用户构造搜索',()=>{
  for(const text of ['在云电脑浏览器中打开4399','在云电脑浏览器中打开 https://www.4399.com/','请在你的云电脑浏览器里打开 www.4399.com']){
    assert.deepEqual(desktopViewIntent(text,false),{op:'open',url:'https://www.4399.com/'},text)
  }
  assert.deepEqual(desktopViewIntent('打开 www.example.technology/news',true),{op:'open',url:'https://www.example.technology/news'})
  for(const q of ['打开4399','打开 www.example.org','打开这个弹跳火柴人看看','看看当前网页','请总结这个页面的内容']){
    assert.equal(desktopViewIntent(q,false),undefined,q)
  }
  for(const q of ['打开 https://127.0.0.1','打开 http://localhost','打开 www.example.local','打开 http://test.com:81',
    '打开 https://a:b@www.example.com','打开 https://www.example.com/?ticket=abc','打开 https://example.com/?%74oken=abc',
    '打开 https://meeting.tencent.com/dm/abc','打开 www.example.com 然后点击第一条','www.4399.com','打开 www.example.com，然后发送邮件']){
    assert.equal(desktopViewIntent(q,true),undefined,q)
  }
})

test('当前页观察和按标题打开仅指向正在显示的网页',()=>{
  for(const q of ['现在这个网页上有什么','你看到什么了','你现在能看到什么','云电脑浏览器现在是什么情况','看看当前网页',
    '你看到了什么','你能看到吗','你现在在什么网站','你在看哪个页面','你看看当前界面','看看你现在的屏幕','云电脑现在是什么情况',
    '你能看到云电脑的画面吗','你能看到云电脑的情况吗','看看你云电脑的画面','当前有哪些链接','这个页面有什么内容？','你看得到当前网页吗']){
    assert.deepEqual(desktopViewIntent(q,true),{op:'observe'},q)
  }
  assert.deepEqual(desktopViewIntent('看看云电脑浏览器的画面',false),{op:'observe'})
  for(const q of ['打开这个弹跳火柴人看看','点开弹跳火柴人','点击当前页面上的弹跳火柴人链接','帮我打开“弹跳火柴人”']){
    assert.deepEqual(desktopViewIntent(q,true),{op:'observe',target:'弹跳火柴人'},q)
  }
  for(const q of ['不打开这个链接','先别打开这个弹跳火柴人','打开这个弹跳火柴人并转发','打开这个弹跳火柴人然后登录','打开这个游戏看看，之后发送给我',
    '“打开这个弹跳火柴人”','打开文件','打开终端','打开浏览器','打开工作区','打开云电脑','查阅工作区里的当前网页','帮我写封邮件',
    '你看到了什么问题','打开百度','打开B站','打开任务.xlsx','点击登录','点击下载','下一条','总结一下','这个页面的技术是怎么实现的',
    '看看你的云电脑','打开云电脑浏览器','查看云电脑运行状态','你看看']){
    assert.equal(desktopViewIntent(q,true),undefined,q)
  }
})

test('复杂页面问题只在当前网页处理，导航需要明确的单一指令',()=>{
  for(const goal of ['帮我总结这个页面的内容','概括当前网页','在当前页面找一个益智游戏并打开','打开最新发布的那个','现在这个页面有哪些游戏',
    '这个网页是干嘛的','这个页面有什么值得看的','页面里有哪些游戏']){
    assert.deepEqual(desktopViewIntent(goal,true),{op:'assist',goal},goal)
  }
  for(const q of ['在当前页面找一个益智游戏并打开','打开最新发布的那个','点击当前页面上的推荐链接']){
    assert.equal(allowsPageNavigation(q),true,q)
  }
  for(const q of ['帮我总结这个页面的内容','能打开这个链接吗','请问怎么打开这个链接','不要打开','打开这个然后点登录','打开这个和那个',
    '打开这个网页，点击下载','看到“打开链接”几个字了吗','打开这个页面并支付','打开这个页面后转发链接','点击这个按钮，然后发送邮件','随便点一下',
    '打开这个链接会发生什么','打开这个游戏好不好','打开第一个链接是什么意思','打开并不意味着点击']){
    assert.equal(allowsPageNavigation(q),false,q)
  }
})

test('发送前锁定当前画面，失去画面不改送其他网页工作区',()=>{
  const view=crypto.randomUUID()
  const goal='帮我总结这个页面的内容'
  assert.deepEqual(desktopGesture('在云电脑浏览器中打开4399',false,false,''),{op:'open',url:'https://www.4399.com/'})
  assert.deepEqual(desktopGesture('打开这个弹跳火柴人看看',true,false,view),{op:'observe',target:'弹跳火柴人',view})
  assert.deepEqual(desktopGesture('下一条',true,true,view),{op:'feed',action:'next'})
  const request=desktopGesture(goal,true,false,view)!
  assert.deepEqual(request,{op:'assist',goal,view})
  assert.match(gesturePreview(request),/已过滤的当前网页信息交给 Codex/)
  for(const paused of [desktopGesture(goal,true,false,''),desktopGesture(goal,false,false,view,true)]){
    assert.deepEqual(paused,{op:'assist',goal,view:''})
    assert.match(gestureProgress(paused!),/恢复实时画面/)
  }
})

test('本地回执压缩导航文字，保留可见标题和链接，无法确认时不声称成功',()=>{
  const gesture={op:'observe' as const,view:'screen',target:'图片详情'}
  const page={title:'图片详情页',text:'图片\n'.repeat(200)+'| 大小：11.1MB | 日期：2026-10-17\n这里整理了近期拍摄的图片。',host:'www.example.org',
    links:[{label:'图片',ref:'@e1'},{label:'摄影集',ref:'@e2'}]}
  const result=browserReceipt(gesture,undefined,{...page,state:'opened'})
  assert.match(result,/已打开「图片详情」/)
  assert.match(result,/摄影集/)
  assert.match(result,/近期拍摄/)
  assert.doesNotMatch(result,/@e1/)
  assert.ok(result.length<180)
  for(const state of ['missing','ambiguous','blocked','stale'] as const)
    assert.doesNotMatch(browserReceipt(gesture,undefined,{...page,state}),/已打开/)
})
