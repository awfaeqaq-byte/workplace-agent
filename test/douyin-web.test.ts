import test from 'node:test'
import assert from 'node:assert/strict'
import {isKnownHomepage,publicSiteRequest,webIntent,webTask} from '../shared/web-intent.ts'
import {browserChoice,browserMenu} from '../server/agent/browser-choice.ts'
import {decide,directUrl} from '../server/agent/planner.ts'

const douyin='https://www.douyin.com/'
const originals=['能不能刷下抖音看看','你云电脑里不是有浏览器吗，在里面刷抖音不就行了']
const signal=new AbortController().signal

test('站点首页 · 刷、看、逛和浏览器口语指令只指向点名站点',()=>{
  for(const [text,target] of [
    ...originals.map(text=>[text,douyin]),
    ['请帮我在你的云电脑里刷一刷抖音吧',douyin],
    ['你不是有浏览器吗？用它刷一下抖音',douyin],
    ['打开你的云电脑浏览器，去抖音看看',douyin],
    ['你帮我用云电脑里的浏览器刷会儿抖音呗',douyin],['打开抖音刷刷',douyin],
    ['能不能帮我打开抖音看看？',douyin],
    ['去抖音刷几个视频',douyin],['用浏览器打开 Douyin 首页',douyin],
    ['看看抖音推荐页',douyin],['刷抖音',douyin],['能不能刷抖音',douyin],
    ['在云电脑里打开 B 站','https://www.bilibili.com/'],
    ['浏览器里刷下哔哩哔哩看看','https://www.bilibili.com/'],
    ['帮我逛逛小红书','https://www.xiaohongshu.com/'],
    ['用浏览器访问维基百科','https://zh.wikipedia.org/'],
    ['请打开网页 Bing','https://www.bing.com/'],
  ]){
    assert.equal(publicSiteRequest(text),target,text)
    assert.equal(isKnownHomepage(target),true,text)
    assert.deepEqual(webIntent(text),{kind:'open',target},text)
    assert.deepEqual(webTask(text),{intent:{kind:'open',target}},text)
    assert.equal(directUrl(target,text),true,text)
  }
  assert.deepEqual(webIntent('用百度搜抖音'),{kind:'search',target:'抖音'})
  assert.deepEqual(webTask('打开抖音，读取标题'),{intent:{kind:'open',target:douyin},view:'title'})
})

test('站点首页 · 白名单只接受预设完整首页，没有子路径、重定向参数或任意外链',()=>{
  for(const url of ['https://www.douyin.com',douyin+'?ref=1',douyin+'#a',douyin+'user','http://www.douyin.com/',
    'https://www.douyin.com.example.org/','https://user@www.douyin.com/','https://www.douyin.com:443/',
    'https://example.org/','http://127.0.0.1/','about:blank',''])
    assert.equal(isKnownHomepage(url),false,url)
})

test('站点首页 · 不抽取引用、否定、能力询问、复合及敏感指令，不向其他平台传递查询',()=>{
  const denied=['抖音','能不能打开B站','你会刷抖音吗','你能刷抖音吗？','别在云电脑里刷抖音',
    '不要打开抖音','别刷抖音','不许刷抖音','我不刷抖音','同事说刷抖音','他说“打开抖音”','帮他刷抖音',
    '在他的云电脑里刷抖音','你能打开抖音吗','帮我分析为什么要刷抖音','为什么不能刷抖音',
    '请翻译：刷抖音','你云电脑里不是有浏览器吗，在里面不要刷抖音','假如让我刷抖音',
    '刷抖音并点赞','刷抖音然后下载视频','刷抖音再发给客户','打开抖音和B站','登录抖音',
    '打开抖音私信','在抖音搜索机械臂','帮我看看抖音上的教培机构','刷抖音\u200b','抖音密码123456789']
  for(const text of denied){
    assert.equal(publicSiteRequest(text),undefined,text)
    assert.equal(webIntent(text),null,text)
    assert.equal(webTask(text),null,text)
    if(text.includes('抖音')){
      assert.equal(directUrl(douyin,text),false,text)
      assert.equal(browserMenu(text),undefined,text)
    }
  }
})

test('工作区规划 · 站点访问只提供固定目标，抖音站内请求不能更换搜索提供方',async()=>{
  const input={goal:originals[0],previous:[],history:[],page:'',files:[],remaining:5}
  const proposal={tool:'open',target:douyin,value:''}
  assert.deepEqual(await decide({...input,allowed:['open']},signal,async(_,options)=>{
    const schema=options.jsonSchema as {anyOf:{properties:{target:unknown}}[]}
    assert.deepEqual(schema.anyOf[0].properties.target,{enum:[douyin]})
    return JSON.stringify(proposal)
  }),proposal)
  const blocked=await decide({...input,goal:'在抖音搜索机械臂',allowed:['search','ask']},signal,
    async()=>JSON.stringify({tool:'search',target:'机械臂',value:''}))
  assert.equal(blocked.tool,'ask')
})

test('模型选网页 · 抖音主页只可按固定地址访问或不访问，拒绝跨站与扩展目标',async()=>{
  for(const text of originals){
    assert.deepEqual(browserMenu(text),{action:'open',url:douyin})
    assert.equal(await browserChoice(text,signal,async()=>JSON.stringify({action:'none',target:''})),null)
    assert.deepEqual(await browserChoice(text,signal,async()=>JSON.stringify({action:'open',target:douyin})),
      {intent:{kind:'open',target:douyin},summarize:true})
    for(const value of [{action:'open',target:douyin+'user'},{action:'open',target:'https://www.baidu.com/'},{action:'search',target:'抖音'}])
      await assert.rejects(browserChoice(text,signal,async()=>JSON.stringify(value)),/本轮/)
  }
})
