import test from 'node:test'
import assert from 'node:assert/strict'
import {chatMeeting} from '../src/meeting-intent.ts'

test('自然语言可直达开会、共享、录音和现场，原文优先留在核对区',()=>{
  const route=(text:string)=>chatMeeting(text,'auto',false)
  for(const ask of ['开个会','帮我开个会','打开会议管家','让销售管家参加会议','把你拉进会议'])assert.equal(route(ask)?.mode,'listen',ask)
  for(const ask of ['帮我把录音转成会议纪要','录音转纪要','导入会议录音','总结一下会议录音'])assert.equal(route(ask)?.preferred,'file',ask)
  assert.equal(route('帮我现场听会')?.preferred,'mic')
  assert.equal(route('共享会议声音')?.preferred,'tab')
  assert.equal(route('用 Mac 应用听会')?.preferred,'mac')
  assert.equal(route('帮我参加腾讯会议')?.platform,'腾讯会议')
  assert.equal(route('腾讯会议')?.platform,'腾讯会议')
  assert.equal(route('不要加入腾讯会议'),null)
  assert.equal(route('怎么参加腾讯会议'),null)
  assert.equal(route('整理腾讯会议录音')?.preferred,'file')
  assert.equal(route('打开会议室 https://meet.google.com/aaa-bbbb-ccc')?.platform,'Google Meet')
  assert.equal(route('整理会议录音：小陈：我明天核对报价。')?.raw,'小陈：我明天核对报价。')
  for(const ask of ['不要开个会','怎么把录音转成纪要','在 B 站搜索会议录音','明天一起开个会怎么样','开个会员','帮我开个会员','会议是什么','我刚开完会'])assert.equal(route(ask),null,ask)
})
