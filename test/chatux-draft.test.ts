import assert from 'node:assert/strict'
import test from 'node:test'
import {keepDraft,readDraft,sameDraft,type ComposerDraft} from '../src/chat-draft.ts'

const ordinary:ComposerDraft={text:'核对报价',mode:'chat',source:'general',computer:false}
const watch:ComposerDraft={...ordinary,mode:'watch',minutes:60}
test('同一句话切换资料、工作区或周期，仍能找回原草稿',()=>{
  assert.ok(sameDraft(ordinary,{...ordinary}))
  for(const draft of [watch,{...ordinary,source:'auto' as const},{...ordinary,computer:true},{...ordinary,text:'新消息'}])
    assert.equal(sameDraft(ordinary,draft),false)
  assert.equal(sameDraft(watch,{...watch,minutes:1440}),false)
})
test('待编辑草稿独立于正在发送的内容，按身份、对话版本及有效期隔离',t=>{
  let now=0
  t.mock.method(Date,'now',()=>now)
  const owner={},scope='director/1/room/3/false/false'
  const draft={...ordinary,text:'',held:watch,edits:new Map()}
  keepDraft(owner,scope,draft)
  assert.deepEqual(readDraft(owner,scope)?.held,watch)
  assert.equal(readDraft({},scope),undefined)
  assert.equal(readDraft(owner,'director/1/room/4/false/false'),undefined)
  now+=15*60_000
  assert.equal(readDraft(owner,scope),undefined)
})
test('不把入会信息存入断线恢复的任一草稿',()=>{
  const owner={},scope='room'
  const invite={...ordinary,text:'会议号 123456789'}
  keepDraft(owner,scope,{...invite,held:watch,interrupted:invite.text,failure:{recover:invite,check:true},edits:new Map()})
  const restored=readDraft(owner,scope)
  assert.deepEqual(restored?.held,watch)
  assert.equal(restored?.text,'')
  assert.equal(restored?.interrupted,undefined)
  assert.equal(restored?.failure,undefined)
  keepDraft(owner,scope,{...ordinary,held:invite,edits:new Map()})
  assert.equal(readDraft(owner,scope)?.held,undefined)
  assert.equal(readDraft(owner,scope)?.text,ordinary.text)
})
