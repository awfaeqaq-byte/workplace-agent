import test from 'node:test'
import assert from 'node:assert/strict'
import {webTask} from '../shared/web-intent.ts'
import {describePair,readPair,rememberRead,type ReadingList} from '../server/agent/web-comparison.ts'

test('对照指令 · 只接收明确的已读两条，不截断复合请求或代为保存',()=>{
  for(const text of ['请帮我对比刚才看的两条','把刚才看的两条并排对比一下','比较一下刚刚打开的两个网页','对照最近读过的两篇'])
    assert.deepEqual(webTask(text),{compare:'recent'},text)
  for(const text of ['对比刚才看的两条，然后发给主管','对比刚才看的两条并总结','把刚才看的两条对比一下，写入 核对.md'])
    assert.deepEqual(webTask(text),{compare:'unsupported'},text)
  for(const text of ['不要对比刚才看的两条','对比刚才看的两个方案','我想知道他说的“对比刚才看的两条”是什么意思',
    '对比刚才看的两条，密码为 456','对比刚才看的两条，https://meeting.tencent.com/dm/demo?pwd=local'])
    assert.equal(webTask(text),null,text)
})

const first='https://www.bilibili.com/video/BV11example/'
const second='https://example.org/handbook'
const description='机械臂巡检时应先检查传动轴承的磨损情况，并记录测量温度。'
function samples(){
  const list:ReadingList={url:'https://search.bilibili.com/all?keyword=arm',source:Symbol()}
  const live=new Map<symbol,string>([[list.source,list.url]])
  const desk={documentKey:list.source,comparisonExcerpt:description,hasDocument:(key:symbol,url:string)=>live.get(key)===url}
  const add=(rank:number,url:string,excerpt=description,title='页面 '+rank)=>{
    list.selected=rank
    desk.documentKey=Symbol()
    live.set(desk.documentKey,url)
    desk.comparisonExcerpt=excerpt
    rememberRead(list,desk,{url,title},url.startsWith(first)?'video':'article',100)
  }
  return {list,desk,add}
}
test('对照依据 · 不能由重复页面、简介缺失或敏感内容拼出两条',()=>{
  for(const [url,text] of [[first+'?spm_id_from=other',description],[second,'只有标题'],[second,'（敏感内容已隐藏）'+description],
    [second,'密码：UnsafeFixture '+description],[second,'https://meeting.tencent.com/dm/demo?pwd=local '+description],
    [second+'?token=placeholder',description]]){
    const {list,desk,add}=samples()
    add(1,first)
    add(2,url,text)
    assert.equal(readPair(list,desk,120),'missing')
    assert.doesNotMatch(JSON.stringify(list.reads),/UnsafeFixture|pwd=local|token=placeholder/)
  }
})
test('对照依据 · 只存两条有界片段，超过工作区空闲时限或时钟异常即失效',()=>{
  const {list,desk,add}=samples()
  add(1,first)
  add(2,second,description.repeat(40))
  const pair=readPair(list,desk,120)
  assert.ok(Array.isArray(pair))
  assert.deepEqual(describePair(pair).comparison.map(item=>item.kind),['video','article'])
  assert.equal(pair[1].excerpt.length,360)
  assert.equal(readPair(list,desk,90),'changed')
  assert.equal(readPair(list,desk,100+45*60_000),'changed')
  add(3,second+'?part=2')
  assert.deepEqual(list.reads?.map(s=>s.meta.rank),[2,3])
})
