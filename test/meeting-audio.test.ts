import assert from 'node:assert/strict'
import test from 'node:test'
import {AudioSegments,InputSignal,pcmBase64,recordingSeconds,readRecording} from '../src/meeting-audio.ts'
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

test('音源持续静音与正常停顿分开判断，极弱信号不会误报已经收到清晰声音',()=>{
  const level=new InputSignal(0)
  level.observe(0,100)
  assert.equal(level.state(8000),'waiting')
  level.observe(0,12000)
  assert.equal(level.state(12000),'silent')
  level.observe(.0008,12200)
  level.observe(.0009,12300)
  assert.equal(level.state(12400),'weak')
  level.observe(.05,12500)
  level.observe(.04,12600)
  assert.equal(level.state(12700),'sound')
  for(const at of [15000,27000,65000]){
    level.observe(0,at)
    assert.equal(level.state(at),'quiet')
  }
  assert.equal(level.state(65000,true),'muted')
  assert.equal(level.state(77500),'missing')
  level.observe(.03,77600)
  level.observe(.04,77700)
  assert.equal(level.state(77700),'sound')
  level.observe(0,139000)
  assert.equal(level.state(139000),'longPause')
})
test('单个点击声不会掩盖长时间未收音，未收到音频帧时也能提醒',()=>{
  const level=new InputSignal(0)
  assert.equal(level.state(12000),'missing')
  level.observe(.55,12500);level.observe(0,12600)
  assert.equal(level.state(12600),'silent')
})
test('导入录音在解码前检查容器时长，损坏的元数据交给解码器复查',async()=>{
  const mvhd=(duration:number,extended=false)=>{
    const b=Buffer.alloc(80)
    b.writeUInt32BE(16);b.write('ftyp',4)
    b.writeUInt32BE(64,16);b.write('moov',20)
    b.writeUInt32BE(56,24);b.write('mvhd',28)
    if(extended){b[32]=1;b.writeUInt32BE(1000,52);b.writeBigUInt64BE(BigInt(duration*1000),56)}
    else{b.writeUInt32BE(1000,44);b.writeUInt32BE(duration*1000,48)}
    return b
  }
  for(const extended of [false,true]){
    const stamp=mvhd(3601,extended)
    assert.equal(recordingSeconds(stamp),3601)
    assert.equal(recordingSeconds(mvhd(3600,extended)),3600)
    const tooLong=new File([new Uint8Array(stamp)],'recording.m4a')
    let decoded=false
    await assert.rejects(readRecording(tooLong,{decodeAudioData:async()=>{decoded=true;throw Error()}},new AbortController().signal,
      async()=>assert.fail('超长文件不能提交音频'),()=>{}),/60 分钟/)
    assert.equal(decoded,false)
  }
  const malformed=mvhd(3650)
  for(let i=0;i<malformed.length;i++)assert.equal(recordingSeconds(malformed.subarray(0,i)),undefined)
  malformed.writeUInt32BE(0xffffffff,24)
  assert.equal(recordingSeconds(malformed),undefined)
})
test('纯静音录音报告真实处理进度且不上传，取消后不继续解码和更新',async()=>{
  const abort=new AbortController()
  const file=new File([new Uint8Array(40)],'silence.wav')
  const seconds=61
  const decoded={duration:seconds,sampleRate:16000,numberOfChannels:1,length:seconds*16000,getChannelData:()=>new Float32Array(seconds*16000)} as unknown as AudioBuffer
  const steps:number[]=[]
  const submit=async()=>assert.fail('静音不能提交')
  const result=await readRecording(file,{decodeAudioData:async()=>decoded},abort.signal,submit,progress=>steps.push(progress.percent))
  assert.equal(result,'silent')
  assert.equal(steps.at(-1),100)
  assert.ok(steps.some(n=>n>0&&n<100))
  abort.abort()
  await assert.rejects(readRecording(file,{decodeAudioData:async()=>assert.fail('取消后禁止解码')},abort.signal,submit,()=>assert.fail()),{name:'AbortError'})
})
test('MP3 逐帧检查可变码率，允许边界填充，不根据损坏帧猜测时长',()=>{
  // MPEG-2 Layer III, 16 kHz, alternating 8 and 16 kbit/s.
  const pair=Buffer.alloc(108)
  pair.set([0xff,0xf3,0x18,0xc0])
  pair.set([0xff,0xf3,0x28,0xc0],36)
  const file=Buffer.alloc(15+pair.length*50100)
  file.set([73,68,51,4,0,0,0,0,0,5])
  for(let i=15;i<file.length;i+=pair.length)file.set(pair,i)
  assert.ok((recordingSeconds(file)??0)>3600)
  assert.equal(recordingSeconds(file.subarray(0,15+50000*pair.length)),undefined)
  file[15+300*pair.length]=0
  assert.equal(recordingSeconds(file),undefined)
})
