import assert from 'node:assert/strict'
import {test} from 'node:test'
import {MacFrames} from '../server/meetings/mac-audio-stream.ts'

test('Mac 听会 · 每次心跳区分未收到数据、静音和出现过声音',()=>{
  const frames=new MacFrames(()=>assert.fail('单块声音不送识别'))
  assert.equal(frames.takeActivity(),'waiting')
  frames.write(Buffer.alloc(3200))
  assert.equal(frames.takeActivity(),'quiet')
  frames.write(Buffer.alloc(3200,12))
  frames.write(Buffer.alloc(3200))
  assert.equal(frames.takeActivity(),'sound')
  assert.equal(frames.takeActivity(),'waiting')
  frames.cancel()
})

test('Mac 听会 · 对端长时间无声不送识别，恢复后仍按完整音轨对齐发言人',()=>{
  const segments:number[][]=[]
  const frames=new MacFrames((pcm,offset,from,until)=>{
    segments.push([offset,from,until])
    pcm.fill(0)
  })
  const second=Buffer.alloc(32000)
  const signal=Buffer.alloc(16000,12)
  for(let i=0;i<90;i++)frames.write(second)
  assert.equal(segments.length,0)
  frames.write(signal)
  for(let i=0;i<90;i++)frames.write(second)
  assert.deepEqual(segments,[[89700,90000,90500]])
  frames.write(signal)
  frames.finish()
  assert.deepEqual(segments,[[89700,90000,90500],[180200,180500,181000]])
})

test('Mac 听会 · 静音时撤销后丢弃新到声音，正常结束也不生成空片段',()=>{
  for(const stop of ['cancel','finish'] as const){
    const frames=new MacFrames(()=>assert.fail('静音或停止后不应提交片段'))
    frames.write(Buffer.alloc(32000))
    frames[stop]()
    frames.write(Buffer.alloc(32000,12))
    frames.finish()
  }
})
