import assert from 'node:assert/strict'
import test from 'node:test'
import {allowsDesktopImage} from '../shared/desktop-view-intent.ts'
import {submission} from '../server/desktop/turn.ts'
import {decide,type PlanInput} from '../server/agent/planner.ts'
import {browseDesktop} from '../server/desktop/browse.ts'

const goal='按画面打开蓝色课程链接'
const task={op:'browse',view:'list',goal} as const

test('只对已提示的网页任务启用图片，重放必须匹配传图选择',()=>{
  assert.equal(allowsDesktopImage(goal),true)
  assert.equal(allowsDesktopImage('在抖音搜教培，浏览两条结果，比较价格'),true)
  for(const text of ['在抖音连续看两条视频，总结文案','打开抖音','在当前网页搜索验证码','在当前网页搜索验证方式',
    '在抖音搜教培，仅文字','在抖音搜教培，只用文字','在抖音搜教培，纯文本','在抖音搜教培，不传图']){
    assert.equal(allowsDesktopImage(text),false,text)
  }
  assert.notDeepEqual(submission('id',task),submission('id',{...task,image:true}))
})

test('图文规划只解码经过核准且当前可见的编号，坐标及纯文本候选不能越界',async()=>{
  const input:PlanInput={goal,previous:[],history:[],page:'标题 课程\n[1] link 课程\n[2] link 课程\n正文\n示例',
    files:[],allowed:['ask','click'],remaining:2,siteOnly:true,visualIds:['2','37']}
  for(const wrong of ['1','330,570']){
    let attempts=0
    const result=await decide(input,new AbortController().signal,async(messages,opts)=>{
      assert.match(messages[0].content,/截图/)
      assert.deepEqual(JSON.parse(messages[1].content).截图链接编号,['2'])
      const schema=opts.jsonSchema as {anyOf:{properties:{tool:{const:string};target:{enum:string[]}}}[]}
      assert.deepEqual(schema.anyOf.find(x=>x.properties.tool.const==='click')?.properties.target.enum,['2'])
      return JSON.stringify({tool:'click',target:attempts++?'2':wrong,value:''})
    })
    assert.equal(result.target,'2')
    assert.equal(attempts,2)
  }
})

function fixture(){
  let opened='',checks=0,captures=0,stale=false,empty=false,noTargets=false
  const browser={
    frame:async()=>({view:task.view}),
    position:async()=>opened||'https://course.example.org/',
    retainDocument:()=>()=>{},
    checkpoint:async()=>undefined,
    observe:async()=>({state:'seen',host:'course.example.org',title:opened?'详情':'目录',text:opened?'共三节课。':'推荐课程',
      links:opened?[]:[{ref:'@e7',label:'课程'},{ref:'@e9',label:'课程'}]}),
    destinationFor:(_view:string,ref:string)=>'https://course.example.org/'+ref.slice(2),
    visualFrame:async(_view:string,refs:string[],signal:AbortSignal)=>{
      signal.throwIfAborted()
      assert.deepEqual(refs,opened?[]:['@e7','@e9'])
      captures++
      if(empty)return
      return {image:Buffer.from('must_not_serialize'),targets:opened||noTargets?[]:[{ref:'@e9',left:30,top:20,right:180,bottom:70}],
        follow:async(ref:string,active:AbortSignal)=>{
          active.throwIfAborted()
          checks++
          if(stale)return {state:'stale'}
          opened=browser.destinationFor(task.view,ref)
          return {state:'opened'}
        },
        recheck:async(active=signal)=>{
          active.throwIfAborted()
          checks++
          if(stale)throw Error('重排')
        }}
    },
    follow:async(_view:string,ref:string)=>{
      opened=browser.destinationFor(_view,ref)
      return {state:'opened'}
    },
  }
  const run=(planner:typeof decide,data:Parameters<typeof browseDesktop>[1]={...task,image:true},progress:Parameters<typeof browseDesktop>[4]=async()=>{})=>
    browseDesktop(browser as unknown as Parameters<typeof browseDesktop>[0],data,AbortSignal.timeout(5000),async()=>{},progress,async()=>undefined,planner)
  return {run,get status(){return {opened,checks,captures}},stale(){stale=true},empty(){empty=true},noTargets(){noTargets=true}}
}

test('看图选链、操作前复查、详情另取新图。图片不进入执行记录',async()=>{
  const f=fixture()
  const answer=await f.run(async(input,_signal,infer)=>{
    assert.ok(infer)
    assert.doesNotMatch(JSON.stringify(input),/must_not_serialize/)
    assert.deepEqual(input.visualIds,input.history.length?[]:['9'])
    if(!input.history.length)return {tool:'click',target:'9',value:''}
    assert.match(input.page,/三节课/)
    return {tool:'finish',target:'',value:'课程共三节课。'}
  })
  assert.ok(answer.complete)
  assert.equal(f.status.captures,2)
  assert.ok(f.status.checks>=2)
  assert.match(f.status.opened,/\/9$/)
})

test('看图动作越界、页面重排或候选不可用时均不点击',async()=>{
  for(const issue of ['wrong','stale','hidden']){
    const f=fixture()
    if(issue==='hidden')f.empty()
    const action=f.run(async()=>({tool:'click',target:issue==='wrong'?'7':'9',value:''}),undefined,async step=>{
      if(issue==='stale'&&step==='opening')f.stale()
    })
    if(issue==='hidden')assert.equal((await action).complete,false)
    else await assert.rejects(action,{statusCode:409})
    assert.equal(f.status.opened,'')
  }
})

test('旧请求不取图，拒绝强行给纯文字和验证任务附图',async()=>{
  const f=fixture()
  const text={...task,goal:'在当前网页浏览一条课程详情'}
  await f.run(async(input,_signal,infer)=>{
    assert.equal(infer,undefined)
    assert.equal(input.visualIds,undefined)
    return {tool:'ask',target:'',value:'请指定一条。'}
  },text)
  await assert.rejects(f.run(async()=>assert.fail("未拦截传图"),{...text,goal:text.goal+'，仅文字',image:true}),{statusCode:400})
  assert.equal(f.status.captures,0)
})

test('文字偏好覆盖默认看图，直接口语选链区分选择与只看',()=>{
  for(const phrase of ['不附带图片','勿传图','只把文字传给模型','文字即可','without images','免截图','不要发截图','只需要文本','不需要图像','仅传文本','不带任何图片','文字就行','图片不要','不要把图片发过去','文字模式','no screenshots']){
    assert.equal(allowsDesktopImage('在当前网页浏览一条课程详情，'+phrase),false,phrase)
  }
  for(const phrase of ['按截图打开蓝色课程链接','点击蓝色的课程链接','打开右侧的课程链接','按画面告诉我哪个链接是蓝色的？']){
    assert.ok(allowsDesktopImage(phrase),phrase)
  }
})

test('只看画面时不启用导航、搜索、键鼠或文件操作，即使已有本地视觉定位',async()=>{
  const f=fixture()
  const read={...task,goal:'按画面告诉我哪个链接是蓝色的？'}
  await assert.rejects(f.run(async()=>assert.fail('缺少传图授权'),read),{statusCode:400})
  const answer=await f.run(async input=>{
    assert.deepEqual(input.visualIds,['9'])
    assert.deepEqual(input.allowed.sort(),['ask','finish'])
    return {tool:'finish',target:'',value:'右边的课程链接为蓝色。'}
  },{...read,image:true})
  assert.ok(answer.complete)
  assert.equal(f.status.opened,'')
})

test('仅剩标题能出图时，普通选链回到文字；指定颜色的请求不猜',async()=>{
  const f=fixture()
  f.noTargets()
  const result=await f.run(async(input,_signal,infer)=>{
    assert.equal(input.visualIds,null)
    assert.equal(infer,undefined)
    assert.ok(input.allowed.includes('click'))
    return {tool:'ask',target:'',value:'请提供具体的课程名称。'}
  },{...task,goal:'在当前网页浏览一条课程详情',image:true})
  assert.match(result.reply,/仅核对了网页文字/)
  const missing=await f.run(async()=>assert.fail('未得到合格链接时不应要求模型猜测'))
  assert.equal(missing.complete,false)
  assert.equal(f.status.opened,'')
})
