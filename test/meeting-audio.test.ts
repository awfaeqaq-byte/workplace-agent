import assert from 'node:assert/strict'
import test from 'node:test'
import {AudioSegments,pcmBase64} from '../src/meeting-audio.ts'
test('静音不上传，短停顿保留，长停顿分段，结束能交付最后一句',()=>{
  const clips:{pcm:Int16Array;at:number}[]=[]
  const engine=new AudioSegments((pcm,at)=>clips.push({pcm,at}))
  const steps=(count:number,volume:number)=>{
    for(let i=0;i<count;i++)engine.write(new Float32Array(1600).fill(volume))
  }
  steps(16,0);assert.equal(clips.length,0)
  steps(6,0.2);steps(2,0);steps(8,0.1);steps(9,0)
  assert.equal(clips.length,1)
  assert.ok(clips[0].at>=1200&&clips[0].at<=1600)
  assert.ok(clips[0].pcm.length>16000*1.6)
  steps(4,0.1);engine.finish();engine.finish()
  assert.equal(clips.length,2)
  assert.deepEqual(Buffer.from(pcmBase64(clips[0].pcm),'base64'),Buffer.from(clips[0].pcm.buffer))
})
test('长语音强制切段，单段时长有上限，丢弃时没有迟到的最后一句',()=>{
  const clips:number[]=[]
  const engine=new AudioSegments(pcm=>clips.push(pcm.length))
  for(let i=0;i<520;i++)engine.write(new Float32Array(1600).fill(0.8))
  engine.discard();engine.finish()
  assert.ok(clips.length>=2&&clips.every(n=>n<=25*16000&&n>=8000))
})
