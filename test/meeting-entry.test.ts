import test from 'node:test'
import assert from 'node:assert/strict'
import {chatMeeting,meetingSource} from '../src/meeting-intent.ts'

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

test('腾讯会议 · 从对话直接选对现有会议客户端，不回退到独立会议室',()=>{
  for(const ask of ['现在帮我开启监听腾讯会议','帮我听腾讯会议','腾讯会议帮我听一下',
    '我已经在腾讯会议里了，请开始听会','我已加入腾讯会议，帮我记录','帮我记录这场腾讯会议',
    '打开腾讯会议','我已在腾讯会议里了，帮我开始监听','帮我监听腾讯会议，不要开麦克风',
    '只听腾讯会议，关闭我的麦克风','禁用麦克风，帮我监听腾讯会议','别录我的声音，帮我听腾讯会议',
    '腾讯会议只听应用声音','帮我监听腾讯会议，不要开麦','我已经进腾讯会议了，帮忙听下']){
    const entry=chatMeeting(ask,'auto',false)
    assert.equal(entry?.platform,'腾讯会议',ask)
    assert.equal(entry?.mode,'listen',ask)
    assert.equal(meetingSource(entry!,true),'mac',ask)
    assert.equal(meetingSource(entry!,false),'tab',ask)
    assert.ok(!entry?.preferMic,ask)
  }
  const tab=chatMeeting('帮我听腾讯会议，使用网页听会','auto',false)
  assert.equal(meetingSource(tab!,true),'tab')
  assert.equal(meetingSource(chatMeeting('参加会议','auto',false)!,true),'room')
})

test('腾讯会议 · 双路描述仅预选收音范围，不代表已授权',()=>{
  for(const ask of ['腾讯会议和我的麦克风一起听','请用腾讯会议和我的麦克风一起听会',
    '监听我的麦克风和腾讯会议','同时听腾讯会议和我的麦克风','帮我听一下腾讯会议，记得把我的声音也录进去',
    '腾讯会议和麦克风都要听','我的麦克风和腾讯会议都要听','帮我监听腾讯会议和我的麦克风',
    '腾讯会议和我的麦克风同时收音','帮我监听腾讯会议，带上麦克风','帮我听腾讯会议，我和别人的发言都要听',
    '帮我监听腾讯会议，麦克风也要收录','腾讯会议双路收音','帮我参加腾讯会议，同时收录我的麦克风 https://meeting.tencent.com/dm/demo']){
    const entry=chatMeeting(ask,'auto',false)
    assert.equal(entry?.platform,'腾讯会议',ask)
    assert.equal(entry?.preferMic,true,ask)
    assert.equal(meetingSource(entry!,true),'mac',ask)
    assert.ok(!('consent' in entry!),ask)
  }
  for(const ask of ['帮我听腾讯会议，我的麦克风坏了','帮我听腾讯会议，麦克风已静音',
    '请参加腾讯会议\n其他人说同时收录我的麦克风','进入腾讯会议 https://meeting.tencent.com/dm/demo?topic=同时收录我的麦克风']){
    assert.ok(!chatMeeting(ask,'auto',false)?.preferMic,ask)
  }
})

test('腾讯会议 · 保持否定、历史资料和询问的语义',()=>{
  const route=(s:string)=>chatMeeting(s,'auto',false)
  for(const ask of ['别监听腾讯会议','不听腾讯会议了','禁止收录腾讯会议和麦克风','停止监听腾讯会议','禁用腾讯会议收音',
    '我听说腾讯会议出了新版','怎么开启监听腾讯会议','腾讯会议和麦克风一起听可以吗','打开腾讯会议麦克风设置',
    '请关闭监听腾讯会议','暂停监听腾讯会议','停掉腾讯会议的监听','不要打开腾讯会议麦克风','麦克风和腾讯会议不兼容'])assert.equal(route(ask),null,ask)
  assert.equal(route('整理腾讯会议录音')?.preferred,'file')
  assert.equal(route('帮我整理昨天腾讯会议的纪要')?.mode,'minutes')
  assert.equal(route('记录腾讯会议纪要：小陈明天核实。')?.raw,'小陈明天核实。')
  assert.equal(route('用麦克风现场听会')?.preferred,'mic')
})
