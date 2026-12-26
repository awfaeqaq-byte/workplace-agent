import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {call,ChatIssue,converse} from '../src/chat-client.ts'
import {draftIssue,findRounds,keepDraft,readDraft,watchInput} from '../src/chat-draft.ts'
import {bindWorkspace,workspaceOwner} from '../src/workspace-intent.ts'
import type {ChatEvent,ChatView,Turn} from '../shared/chat.ts'

const thread:ChatView={id:'one',rev:3,turns:[],engine:{state:'ready',model:'test',detail:''}}
const turn:Turn={key:'q',text:'复核 A+B',output:'原始回复',kind:'answer',desk:'general',title:'',
  steps:[],refs:[],elapsed:200,model:'test',created:'2026-01-01T00:00:00Z'}
const next={...thread,rev:4,turns:[turn]}
const controller=new AbortController()
const signal=controller.signal
function endpoint(t:TestContext,responder:(url:string,options:RequestInit)=>Response){
  const prev=globalThis.fetch
  t.after(()=>{globalThis.fetch=prev})
  globalThis.fetch=async(url,options)=>responder(String(url),options??{})
}
const line=(...parts:unknown[])=>parts.map(s=>JSON.stringify(s)).join('\n')

test('对话草稿 · 同一身份短暂掉线保留输入，换设备、版本或超时不恢复',t=>{
  let now=100
  t.mock.method(Date,'now',()=>now)
  bindWorkspace('first')
  const owner=workspaceOwner()
  const draft={text:'我的目标',source:'auto',mode:'watch',edits:new Map()} as const
  keepDraft(owner,'lin/7/thread',draft)
  bindWorkspace('first')
  assert.deepEqual(readDraft(workspaceOwner(),'lin/7/thread'),draft)
  assert.equal(readDraft(owner,'lin/8/thread'),undefined)
  assert.equal(readDraft(owner,'director/7/thread'),undefined)
  bindWorkspace('second')
  assert.equal(readDraft(workspaceOwner(),'lin/7/thread'),undefined)
  bindWorkspace('first')
  assert.equal(readDraft(workspaceOwner(),'lin/7/thread'),undefined)
  now+=15*60_000
  assert.equal(readDraft(owner,'lin/7/thread'),undefined)
  keepDraft(owner,'lin/7/thread',draft)
  keepDraft(owner,'lin/7/thread')
  assert.equal(readDraft(owner,'lin/7/thread'),undefined)
  bindWorkspace('')
})

test('对话草稿 · 只提取明确委托中的公开地址，允许在转交前覆盖周期',()=>{
  const goal='请每天关注 https://example.org/ 的更新'
  assert.deepEqual(watchInput(' '+goal+' '),{goal,urls:['https://example.org/'],minutes:1440})
  assert.equal(watchInput(goal,10080)?.minutes,10080)
  assert.deepEqual(watchInput('别人说“请每天关注 https://example.org/ 的更新”')?.urls,[])
  assert.deepEqual(watchInput('每天关注 https://user:password@example.org/ 的更新')?.urls,[])
  assert.deepEqual(watchInput('设备报价'),{goal:'设备报价',urls:[],minutes:1440})
  assert.equal(watchInput('   '),undefined)
  assert.equal(watchInput('x'.repeat(301)),undefined)
  for(const [mode,cap] of [['chat',2000],['studio',600],['watch',300]] as const){
    assert.equal(draftIssue(mode,'字'.repeat(cap)),'')
    assert.match(draftIssue(mode,'字'.repeat(cap+5)),/删减 5 字/)
    assert.equal(!!draftIssue(mode,'好'),mode!=='chat')
  }
})

test('对话查找 · 按可见轮次匹配，优先搜索正在编辑或已保存的文本，清除后不留命中',()=>{
  const edits=new Map([['q','经过编辑 A+B'],['two','旧编辑']])
  const turns=[turn,{...turn,key:'two',text:'第二轮',saved:{content:'保存版 a+b',version:1}}]
  assert.deepEqual(findRounds(turns,edits,' a+b '),['q','two'])
  assert.deepEqual(findRounds(turns,edits,'原始回复'),[])
  assert.deepEqual(findRounds(turns,edits,'旧编辑'),[])
  assert.deepEqual(findRounds(turns,edits,'编辑'),['q'])
  assert.deepEqual(findRounds(turns,edits,' '),[])
  assert.deepEqual(findRounds([],edits,'编辑'),[])
})

test('对话传输 · 支持中文跨块、空行和末行无换行，并携带会话版本和用户编辑',async t=>{
  const edited={key:'q',content:'我改过的草稿'}
  const events:ChatEvent[]=[
    {type:'step',step:{title:'读取',detail:'查原文'}},
    {type:'refs',desk:'general',refs:[{id:'Q1',title:'资料',quote:'引用'}]},
    {type:'start',kind:'answer',title:'摘要'},
    {type:'token',text:'中文和 🛠'},
  ]
  endpoint(t,(url,options)=>{
    assert.equal(url,'/v1/chat/send')
    assert.equal(options.method,'POST')
    assert.equal(new Headers(options.headers).get('x-session-revision'),'11')
    assert.deepEqual(JSON.parse(String(options.body)),{id:thread.id,rev:3,text:turn.text,source:'sales',edited,expired:true})
    const bytes=new TextEncoder().encode('\n'+line(...events)+'\n\n'+line({type:'done',view:next}))
    return new Response(new ReadableStream({
      start(controller){
        for(let i=0;i<bytes.length;i+=3)controller.enqueue(bytes.slice(i,i+3))
        controller.close()
      },
    }))
  })
  const emitted:ChatEvent[]=[]
  assert.deepEqual(await converse(11,signal,{...thread,expired:true},turn.text,'sales',e=>emitted.push(e),edited),next)
  assert.deepEqual(emitted,events)
})

test('对话传输 · 切换电脑后不带编辑和业务路由，核对操作只读取当前记录',async t=>{
  let requests=0
  const computer={client:'browser',id:'isolated'}
  endpoint(t,(url,options)=>{
    requests++
    if(requests===1){
      assert.equal(url,'/v1/chat/send')
      assert.deepEqual(JSON.parse(String(options.body)),{id:'one',rev:3,text:turn.text,computer,source:'auto'})
      return new Response(line({type:'done',view:next}))
    }
    assert.equal(url,'/v1/chat')
    assert.equal(options.method,'GET')
    assert.equal(options.body,undefined)
    assert.equal(options.cache,'no-store')
    return Response.json(next)
  })
  await converse(11,signal,thread,turn.text,'sales',()=>{}, {key:'q',content:'私稿'},computer)
  const response=await call('',11,signal)
  assert.deepEqual(await response.json(),next)
  assert.equal(requests,2)
})

test('对话传输 · 拒收损坏、截断和跨对话数据，结果不明时不重复提交',async t=>{
  let calls=0,current=''
  endpoint(t,()=>{calls++;return new Response(current)})
  const done={type:'done',view:next}
  const broken=['','{',line({type:'token',text:'半截中文'}),line({type:'unknown'},done),
    line({type:'step'},done),line({type:'refs',refs:[null]},done),line({type:'token',text:{}},done),
    line({type:'start',title:'坏数据',kind:'unknown'},done),line({type:'done',view:thread}),
    line({type:'done',view:{...next,id:'another'}}),line({type:'done',view:{...next,turns:[{}]}})]
  for(const body of broken){
    current=body
    await assert.rejects(converse(11,signal,thread,turn.text,'auto',()=>{}),
      e=>e instanceof ChatIssue&&e.uncertain&&!e.expired)
  }
  assert.equal(calls,broken.length)
})

test('对话传输 · 权限过期、明确失败和服务器错误分别处理',async t=>{
  const answers=[
    new Response(line({type:'failure',expired:true,message:'授权已变化'})),
    Response.json({message:'对话变更'},{status:409}),Response.json({},{status:400}),
    new Response('offline',{status:503}),
  ]
  endpoint(t,()=>answers.shift()!)
  const send=()=>converse(11,signal,thread,turn.text,'auto',()=>{})
  await assert.rejects(send(),e=>e instanceof ChatIssue&&e.expired&&!e.uncertain&&e.message==='授权已变化')
  await assert.rejects(send(),e=>e instanceof ChatIssue&&e.expired&&!e.uncertain&&e.message==='对话变更')
  await assert.rejects(send(),e=>e instanceof ChatIssue&&!e.uncertain&&!e.expired)
  await assert.rejects(send(),e=>e instanceof ChatIssue&&e.uncertain&&!e.expired)
})
