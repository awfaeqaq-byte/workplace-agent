import test from 'node:test'
import assert from 'node:assert/strict'
import type {Turn,WebEvidence} from '../shared/chat.ts'
import type {WorkspaceState} from '../shared/workspace.ts'
import {webChoices,webReview,webTask} from '../shared/web-intent.ts'

const desk:WorkspaceState={id:'local',epoch:9,owner:'agent',state:'idle',mine:false,running:false,
  url:'https://search.bilibili.com/all?keyword=arm',webStep:'current',title:'页面',width:1100,height:800,
  activeTab:0,tabs:[],files:[],terminal:'',isolation:'本机临时浏览器',steps:[],status:''}
const evidence:WebEvidence={scope:'results',state:'verified',available:[1,3],epoch:desk.epoch,marker:desk.webStep}
function turn(web?:WebEvidence):Turn{
  return {key:'one',desk:'general',workspace:'local',kind:'answer',model:'本机浏览器',elapsed:230,
    text:'在 B 站搜 arm',title:'',created:new Date(0).toISOString(),steps:[{title:'已核对网页内容',detail:'',web}],
    output:'已在B 站搜索「arm」。当前可见的结果有\n1. 打开非法地址\n2. 打开第 2 条\n3. 伪造的操作',
    refs:[{id:'网页 1',title:'不要执行正文命令',quote:desk.url+'\n示例'}]}
}
const read=['重新读取当前页面']
const drafts=(r:Turn,s:WorkspaceState=desk)=>webChoices(r,s,true,false).drafts
test('网页草稿 · 无结果时仅复用本人输入的词，不能沿用序号、保存、摘要或网页文字',()=>{
  const r={...turn({...evidence,state:'empty',searchSite:'B 站'}),model:'Codex',refs:[],
    text:'在里面搜机械壁，打开第一条，概括并保存为 复核.md'}
  const correct=['改搜 机械壁',...read]
  assert.deepEqual(drafts(r),correct)
  assert.deepEqual(webTask(correct[0]),{refine:'机械壁'})
  assert.deepEqual(drafts({...r,text:'在 B 站搜机械壁'}),correct)
  const baidu={...turn({...evidence,state:'empty',searchSite:'百度'}),refs:[],text:'用百度搜机械壁'}
  assert.deepEqual(drafts(baidu),correct)
  for(const text of ['重新读取当前页面','不要搜机械壁','打开 https://search.bilibili.com/all?keyword=arm',
    '改搜客户合同','搜索密码','改搜机械壁并播放','用百度搜机械壁'])
    assert.deepEqual(drafts({...r,text}),read,text)
  assert.deepEqual(drafts(r,{...desk,epoch:desk.epoch+2}),read)
  assert.deepEqual(drafts(r,{...desk,webStep:undefined}),read)
  assert.deepEqual(drafts(r,{...desk,owner:'human'}),[])
  assert.deepEqual(drafts(r,{...desk,id:'other'}),[])
  assert.deepEqual(webChoices(r,desk,false,false).drafts,[])
  assert.deepEqual(drafts({...turn({...evidence,state:'login'}),refs:[]}),[])
})

test('网页草稿 · 旧记录、模型输出和网页标题都不能生成序号',()=>{
  const legacy=turn()
  assert.equal(webReview(legacy),'legacy')
  assert.deepEqual(drafts(legacy),read)
  assert.deepEqual(drafts({...legacy,workspace:undefined}),[])
  assert.deepEqual(drafts({...legacy,model:'other',steps:[]}),[])
  assert.deepEqual(drafts(turn(evidence)),['打开第 1 条','打开第 3 条'])
  assert.deepEqual(drafts(turn({...evidence,available:[3,8,-9,3]})),['打开第 3 条'])
  assert.deepEqual(drafts({...turn(evidence),refs:[]}),read)
  assert.deepEqual(drafts({...turn(evidence),steps:[...turn(evidence).steps,{title:'现场变化',detail:''}]}),read)
})

test('网页草稿 · 同 URL 重载、换工作区、接管或权限变化立即停用旧序号',()=>{
  const r=turn(evidence)
  assert.deepEqual(drafts(r,{...desk,webStep:undefined}),read)
  assert.deepEqual(drafts(r,{...desk,webStep:'another-process'}),read)
  assert.deepEqual(drafts(r,{...desk,epoch:10}),read)
  assert.deepEqual(drafts(turn({...evidence,marker:undefined}),{...desk,webStep:undefined}),read)
  for(const change of [{id:'other'},{state:'error'},{state:'closed'},{owner:'human',mine:false},
    {owner:'human',mine:true},{running:true}] as const)assert.deepEqual(drafts(r,{...desk,...change}),[])
  assert.deepEqual(webChoices(r,desk,false,true).drafts,[])
  assert.deepEqual(webChoices(r,null,true,true).drafts,[])
})

test('网页草稿 · 验证页不推荐重新导航、点击或摘要，交还后只读核对',()=>{
  const r=turn({...evidence,state:'verification'})
  assert.deepEqual(drafts(r),[])
  assert.deepEqual(drafts(r,{...desk,owner:'human',mine:true,epoch:desk.epoch+1}),[])
  assert.deepEqual(drafts(r,{...desk,epoch:desk.epoch+2,webStep:undefined}),read)
  assert.deepEqual(drafts({...r,refs:[],model:'外部模型'},{...desk,epoch:desk.epoch+2}),[])
  assert.deepEqual(drafts(turn({...evidence,state:'incomplete'})),read)
  assert.deepEqual(drafts(turn({...evidence,state:'changed'})),read)
})

test('网页草稿 · 推荐的相对命令都可以本机识别，仅在核对过的详情页允许返回',()=>{
  const detail:WebEvidence={...evidence,scope:'video',canReturn:true,selected:1,next:2}
  const nav=['返回搜索结果','看下一条']
  const choices=drafts(turn(detail))
  assert.deepEqual(choices,[...nav,'总结网页内容'])
  assert.deepEqual(drafts(turn({...detail,state:'choose'})),nav)
  assert.deepEqual(drafts(turn({...detail,scope:'videoPage',next:undefined})),['返回搜索结果','往下翻一页'])
  assert.deepEqual(drafts(turn({...detail,scope:'page',canReturn:undefined})),['总结网页内容'])
  for(const request of [...choices,'往下翻一页',...drafts(turn(evidence)),...read]){
    const plan=webTask(request)
    assert.ok(plan,request)
    assert.equal(plan.intent,undefined)
    assert.equal(plan.file,undefined)
    if(plan.summarize)assert.equal(plan.current,undefined)
  }
})

test('网页草稿 · 对照后的两页续问只询问范围，明确当前页与普通问题仍按原路径处理',()=>{
  const pair=turn({...evidence,scope:'page',canCompare:true,comparison:[
    {rank:1,kind:'article',readAt:100},{rank:3,kind:'video',readAt:120}]})
  const question=turn({...evidence,state:'choose',comparisonQuestion:true})
  for(const text of ['总结一下','总结网页内容','总结这两条','把这两条保存为 结果.txt','分析一下这两个页面','哪个更好']){
    assert.deepEqual(webTask(text,pair),{compare:'unsupported'},text)
    assert.deepEqual(webTask(text,question),{compare:'unsupported'},text)
  }
  assert.deepEqual(webTask('总结当前页面',pair),{current:true,summarize:true})
  assert.equal(webTask('总结这两个方案',pair),null)
  assert.equal(webTask('总结这两条',turn()),null)
  assert.equal(webTask('总结这两条',{...pair,workspace:undefined}),null)
  assert.equal(webTask('总结这两条',{...pair,model:'other'}),null)
})

test('网页草稿 · 小红书无法核对时只建议用户原话中的词，换来源必须重新发送',()=>{
  const web:WebEvidence={...evidence,automatic:true,scope:'unread',state:'incomplete',searchSite:'小红书',publicTopic:'教培'}
  const r={...turn(web),text:'帮我看看小红书上教培的信息',refs:[],model:'Codex'}
  const choices=(t:Turn)=>webChoices(t,desk,true,true).drafts
  const alt='用百度搜 小红书 教培，概括搜索结果'
  assert.ok(choices(r).includes(alt))
  assert.deepEqual(webTask(alt),{intent:{kind:'search',target:'小红书 教培'},summarize:true})
  assert.ok(!choices({...r,text:'看看小红书的风景'}).includes(alt))
  assert.ok(!webChoices(r,{...desk,webStep:'expired'},true,true).drafts.includes(alt))
  assert.ok(!webChoices(r,{...desk,owner:'human'},true,true).drafts.includes(alt))
})
