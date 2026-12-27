import {test} from 'node:test'
import assert from 'node:assert/strict'
import {TencentSpeakers} from '../server/meetings/tencent-speaker.ts'
import {MacFrames} from '../server/meetings/mac-audio-stream.ts'

const sample=(at:number,value:string)=>'speaker:'+at+':'+Buffer.from(value).toString('base64')
test('腾讯会议 · 只按实际有声区间匹配，静音前后的其他人不干扰本句',()=>{
  const hints=new TencentSpeakers()
  for(let ms=0;ms<3450;ms+=250)hints.read(sample(ms,ms<1000?'甲':ms<2000?'周同学':'乙'))
  const lines:unknown[]=[]
  const frames=new MacFrames((_pcm,offset,from,until)=>lines.push([offset,from,until,hints.match(from,until)]))
  frames.write(Buffer.alloc(32000))
  frames.write(Buffer.alloc(32000,12))
  frames.write(Buffer.alloc(32000))
  frames.write(Buffer.alloc(16000,12))
  frames.finish()
  assert.deepEqual(lines,[[700,1000,2000,'周同学'],[2700,3000,3500,'乙']])
})

test('腾讯会议 · 交叠、换人、断流、空白和过期的发言状态都不猜姓名',()=>{
  for(const invalid of ['甲、乙','甲，乙','甲,乙','甲 和 乙','甲\n乙','甲：新内容','甲\u202E','1234567890',
    '甲等2人','乙','','无','未知','\u0000','A'.repeat(50)]){
    const h=new TencentSpeakers()
    for(const [t,v] of [ [0,'甲'],[250,invalid],[500,'甲'] ] as const)h.read(sample(t,v))
    assert.equal(h.match(0,750),undefined,invalid)
  }
  for(const values of [[0],[0,250],[0,700,900],[500,750],[0,250,500,250]]){
    const h=new TencentSpeakers()
    for(const at of values)h.read(sample(at,'甲'))
    assert.equal(h.match(0,1000),undefined,values.toString())
  }
  for(const status of ['speaker-hidden','speaker-unavailable','speaker:zzz','speaker:1:???']){
    const h=new TencentSpeakers()
    h.read(sample(0,'甲'));h.read(sample(250,'甲'))
    h.read(status)
    assert.equal(h.match(0,450),undefined)
  }
})

test('腾讯会议 · 只保留近期采样，权限恢复后可重新观察，状态里没有昵称',()=>{
  const h=new TencentSpeakers()
  assert.equal(h.read('unrelated'),undefined)
  assert.match(h.read('speaker-unavailable')??'',/辅助功能/)
  assert.equal(h.read('speaker-unavailable'),undefined)
  assert.match(h.read('speaker-hidden')??'',/正在讲话/)
  assert.doesNotMatch(h.read(sample(0,'Leo Lee'))??'',/Leo Lee/)
  for(let at=250;at<60000;at+=250)h.read(sample(at,'Leo Lee'))
  assert.equal(h.match(0,1000),undefined)
  assert.equal(h.match(59000,60000),'Leo Lee')
  h.clear()
  assert.equal(h.match(59000,60000),undefined)
})
