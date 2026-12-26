import {workspaceFetch} from './workspace-intent.ts'

const hz=16000
export const blockSize=1600
const segmentationLevel=.005

// One listening session per room and browser profile. A participant who
// only publishes their own LiveKit track does not take this lock.
export async function acquireCapture(roomId:string,signal:AbortSignal):Promise<void>{
  signal.throwIfAborted()
  if(!navigator.locks)throw Error('本浏览器无法防止同场重复采集，请使用桌面版 Chrome。')
  return new Promise<void>((resolve,reject)=>{
    void navigator.locks.request('nexus-meeting-audio-'+roomId,{ifAvailable:true},lock=>{
      if(!lock)throw Error('另一标签页正在采集本场声音。请先停止那边的采集，再切换来源。')
      signal.throwIfAborted()
      const held=new Promise<void>(release=>signal.addEventListener('abort',()=>release(),{once:true}))
      resolve()
      return held
    }).catch(reject)
  })
}

type InputSource='tab'|'mic'
export type CaptureInput={source:InputSource;track:MediaStreamTrack;stop:()=>void;signal:InputSignal}

// Measure the actual 100 ms blocks, never the time since an ASR response.
// Silence after a sound check is normal. A stalled worklet is a separate case.
export class InputSignal{
  private started:number
  private frame:number
  private sound?:number
  private faint?:number
  private strong=0
  private weak=0
  constructor(now=performance.now()){this.started=this.frame=now}
  observe(rms:number,now=performance.now()){
    this.frame=now
    this.strong=rms>=segmentationLevel?this.strong+1:0
    this.weak=rms>0.0001&&rms<segmentationLevel?this.weak+1:0
    if(this.strong>=2)this.sound=now
    if(this.weak>=2)this.faint=now
  }
  state(now:number,blocked=false){
    if(blocked)return 'muted'
    if(now-this.frame>=12000)return 'missing'
    if(this.sound!==undefined){
      const since=now-this.sound
      return since<1800?'sound':since<60000?'quiet':'longPause'
    }
    if(now-this.started<12000)return 'waiting'
    return this.faint!==undefined&&now-this.faint<1800?'weak':'silent'
  }
}

// Ask for the microphone only after verifying the selected tab. A browser
// chooser can resolve after cancellation, so any late stream must also stop.
export async function captureInputs(primary:InputSource,withMic:boolean,signal:AbortSignal,
  ended:(source:InputSource)=>void):Promise<CaptureInput[]>{
  signal.throwIfAborted()
  const inputs=new Set<CaptureInput>()
  let timer:ReturnType<typeof setInterval>|undefined
  const close=()=>{clearInterval(timer);for(const input of inputs)input.stop()}
  signal.addEventListener('abort',close,{once:true})
  function lost(source:InputSource){
    close()
    ended(source)
  }
  function check(){
    for(const input of inputs)if(input.track.readyState==='ended')return lost(input.source)
  }
  async function open(source:InputSource){
    signal.throwIfAborted()
    let stream:MediaStream
    try{
      if(source==='tab'){
        if(!navigator.mediaDevices?.getDisplayMedia)throw Error('当前浏览器不支持共享标签页声音。请在桌面版 Chrome 打开本机工作台，或导入录音。')
        stream=await navigator.mediaDevices.getDisplayMedia({video:{displaySurface:'browser'},audio:true,
          selfBrowserSurface:'exclude',systemAudio:'exclude',surfaceSwitching:'exclude'} as DisplayMediaStreamOptions)
      }else{
        if(!navigator.mediaDevices?.getUserMedia)throw Error('无法在本页开启麦克风。请从本机工作台重新进入，或导入录音。')
        stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false})
      }
    }catch(e){
      if(e instanceof DOMException&&['NotAllowedError','AbortError','SecurityError'].includes(e.name))
        throw Error(source==='tab'?'已取消或未获共享许可。可重新选中播放会议声音的标签页，并勾选「共享标签页音频」。':
          '未获麦克风许可或已取消。请检查浏览器的本网站权限和系统麦克风权限。')
      if(e instanceof DOMException&&e.name==='NotFoundError'&&source==='mic')
        throw Error('未找到麦克风。请连接设备并检查系统默认输入，或导入录音。')
      throw e
    }
    const stop=()=>stream.getTracks().forEach(t=>t.stop())
    try{
      signal.throwIfAborted()
      const video=stream.getVideoTracks(),surface=video[0]?.getSettings().displaySurface
      for(const t of video)t.stop()
      if(source==='tab'&&surface!=='browser')throw Error('只允许会议标签页。请重新选择浏览器标签，勾选共享音频。')
      const audio=stream.getAudioTracks()
      const track=audio.find(t=>t.readyState==='live')
      if(!track)throw Error(source==='tab'?'没有收到声音轨道。请选中会议标签页并勾选共享音频，或改用录音。':'没有收到麦克风声音，请检查设备。')
      for(const t of audio)if(t!==track)t.stop()
      const onEnded=()=>lost(source)
      const input:CaptureInput={source,track,signal:new InputSignal(),stop(){
        inputs.delete(input)
        track.removeEventListener('ended',onEnded)
        stop()
      }}
      inputs.add(input)
      track.addEventListener('ended',onEnded)
      // stop() sets readyState without dispatching ended. Also watch the
      // primary while the independent microphone prompt is still open.
      timer??=setInterval(check,500)
      check()
      signal.throwIfAborted()
    }catch(e){stop();throw e}
  }
  try{
    await open(primary)
    if(primary==='tab'&&withMic){
      try{await open('mic')}
      catch(e){
        const why=e instanceof Error&&e.name==='Error'?e.message:'麦克风未接通，请检查设备。'
        throw Error(why+'已停止标签页共享。可不勾选麦克风，只收录会议网页声音。')
      }
    }
    signal.throwIfAborted()
    // Time in the second permission chooser is not silence.
    for(const input of inputs)input.signal=new InputSignal()
    return [...inputs]
  }catch(e){close();throw e}
}

export function pcmBase64(pcm:Int16Array){
  const bytes=new Uint8Array(pcm.buffer,pcm.byteOffset,pcm.byteLength)
  let raw=''
  for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384))
  return btoa(raw)
}

// Keep a little lead-in so that the onset of short Mandarin syllables isn't
// clipped. The recognizer sees one speaker at a time, never a flattened mix
// unless the chosen source is itself mixed (tab, microphone or imported file).
export class AudioSegments{
  private blocks:Float32Array[]=[]
  private elapsed=0
  private speech=0
  private quiet=0
  private stopped=false
  private ready:(pcm:Int16Array,at:number)=>void
  constructor(ready:(pcm:Int16Array,at:number)=>void){this.ready=ready}
  write(data:Float32Array){
    if(this.stopped||!data.length)return 0
    let power=0
    for(const value of data)power+=value*value
    const level=Math.sqrt(power/data.length)
    this.elapsed+=data.length
    this.blocks.push(data)
    if(level>=segmentationLevel){this.speech+=data.length;this.quiet=0}
    else if(this.speech)this.quiet+=data.length
    else if(this.blocks.length>3)this.blocks.shift()
    if(this.quiet>=0.6*hz||this.blocks.length>=145)this.commit()
    return level
  }
  private commit(){
    const samples=this.blocks.reduce((n,b)=>n+b.length,0)
    if(this.speech>=0.16*hz){
      const pcm=new Int16Array(Math.max(samples,8000))
      let i=0
      for(const block of this.blocks)for(const v of block)pcm[i++]=Math.max(-32768,Math.min(32767,Math.round(v*32767)))
      this.ready(pcm,Math.round(1000*(this.elapsed-samples)/hz))
    }
    this.blocks=[];this.speech=0;this.quiet=0
  }
  finish(){if(!this.stopped)this.commit();this.stopped=true}
  discard(){this.stopped=true;this.blocks=[]}
}

export async function meetingRequest<T>(sessionRev:number,path:string,body?:unknown,signal?:AbortSignal,ms=15_000):Promise<T>{
  const timeout=AbortSignal.timeout(ms)
  const res=await workspaceFetch('/v1/'+path,{method:body?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(sessionRev),...body?{'content-type':'application/json'}:{}},
    body:body?JSON.stringify(body):undefined,signal:signal?AbortSignal.any([signal,timeout]):timeout})
  const result=await res.json()
  if(!res.ok)throw Object.assign(Error(result.message||'本场会议不可用，请刷新状态。'),{status:res.status})
  return result
}

export async function audioContext(){
  const ctx=new AudioContext({sampleRate:hz,latencyHint:'interactive'})
  try{
    await Promise.all([ctx.resume(),ctx.audioWorklet.addModule('/meeting-audio.js')])
    if(ctx.state!=='running'||ctx.sampleRate!==hz)throw Error()
    return ctx
  }catch{
    await ctx.close().catch(()=>{})
    throw Error('音频处理器无法启动，请用最新版 Chrome 打开本机工作台。')
  }
}

export type Tap={finish:()=>Promise<void>;cancel:()=>void}
export function audioTap(ctx:AudioContext,track:MediaStreamTrack,ready:(pcm:Int16Array,at:number)=>void,level:(rms:number)=>void):Tap{
  const source=ctx.createMediaStreamSource(new MediaStream([track]))
  const node=new AudioWorkletNode(ctx,'nexus-meeting-audio',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]})
  const segments=new AudioSegments(ready)
  let closed=false,resolve:(()=>void)|undefined,done:Promise<void>|undefined
  let timer:ReturnType<typeof setTimeout>|undefined
  const close=(flush:boolean)=>{
    if(closed)return
    closed=true
    clearTimeout(timer)
    try{source.disconnect();node.disconnect()}catch{/* Already disconnected. */}
    node.port.onmessage=null
    node.port.close()
    if(flush)segments.finish()
    else segments.discard()
    resolve?.()
  }
  node.port.onmessage=e=>{
    if(e.data==='flushed')close(true)
    else if(e.data instanceof Float32Array)level(segments.write(e.data))
  }
  source.connect(node)
  // Outputs are silence. Keep the processor alive even when the input is muted.
  node.connect(ctx.destination)
  return {
    finish(){
      if(closed)return Promise.resolve()
      if(!done)done=new Promise<void>(r=>{
        resolve=r
        source.disconnect()
        timer=setTimeout(()=>close(true),450)
        node.port.postMessage('flush')
      })
      return done
    },
    cancel:()=>close(false)
  }
}

// Walk contiguous MPEG Layer III frames. The bit rate can vary per frame.
// Only reject a clearly overlong stream. Encoder delay, padding and tags
// make exact duration unreliable near the one-hour boundary.
function overlongMp3(bytes:Uint8Array):number|undefined{
  let p=0,seconds=0
  if(bytes.length>=10&&bytes[0]===73&&bytes[1]===68&&bytes[2]===51){
    for(let i=6;i<10;i++){
      if(bytes[i]>127)return
      p=128*p+bytes[i]
    }
    p+=10
  }
  const mpeg1=[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]
  const mpeg2=[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]
  const rates=[44100,48000,32000]
  // At most 150,042 complete frames are needed to cross the threshold.
  for(let n=0;p+4<=bytes.length&&n<151000;n++){
    const flags=bytes[p+1],frame=bytes[p+2]
    const version=(flags>>3)&3
    if(bytes[p]!==255||(flags&0xe6)!==0xe2||version===1)return
    const rate=rates[(frame>>2)&3]/(version===3?1:version===2?2:4)
    const bits=(version===3?mpeg1:mpeg2)[frame>>4]*1000
    if(!bits||!rate)return
    const samples=version===3?1152:576
    p+=Math.floor(samples*bits/(8*rate))+((frame>>1)&1)
    if(p>bytes.length)return
    seconds+=samples/rate
    if(seconds>3601)return seconds
  }
}

// Probe ordinary WAV, MP3 and M4A containers before allocating decoded PCM.
// Do not play a blob URL or loosen the workbench's Content Security Policy.
// Unknown headers defer to the browser decoder. Always check its result too.
export function recordingSeconds(bytes:Uint8Array):number|undefined{
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const tag=(p:number)=>String.fromCharCode(...bytes.subarray(p,p+4))
  if(tag(0)==='RIFF'&&tag(8)==='WAVE'){
    let rate=0
    for(let p=12,n=0;p+8<=bytes.length&&n<256;n++){
      const len=v.getUint32(p+4,true)
      if(p+8+len>bytes.length)return
      if(tag(p)==='fmt '&&len>=16&&[1,3,65534].includes(v.getUint16(p+8,true))){
        rate=v.getUint32(p+12,true)*v.getUint16(p+20,true)
      }
      if(tag(p)==='data'&&rate>0)return len/rate
      p+=8+len+len%2
    }
    return
  }
  if(tag(4)!=='ftyp')return overlongMp3(bytes)
  const box=(start:number,end:number,name:string)=>{
    for(let p=start,n=0;p+8<=end&&n<256;n++){
      const size=v.getUint32(p)
      const head=size===1?16:8
      if(p+head>end)return
      const len=size===1?Number(v.getBigUint64(p+8)):size||end-p
      if(len<head||p+len>end)return
      if(tag(p+4)===name)return {start:p+head,end:p+len}
      p+=len
    }
  }
  const moov=box(0,bytes.length,'moov')
  const mvhd=moov&&box(moov.start,moov.end,'mvhd')
  if(!mvhd||mvhd.start>=mvhd.end)return
  const version=bytes[mvhd.start]
  if(version>1)return
  const scaleAt=mvhd.start+(version?20:12)
  if(scaleAt+(version?12:8)>mvhd.end)return
  const rate=v.getUint32(scaleAt)
  const ticks=version?v.getBigUint64(scaleAt+4):BigInt(v.getUint32(scaleAt+4))
  if(!rate||ticks===(version?0xffffffffffffffffn:0xffffffffn))return
  return Number(ticks)/rate
}

export type RecordingProgress={percent:number;seconds:number;duration:number}
const checkDuration=(seconds:number)=>{
  if(seconds>3600)throw Error('录音超过 60 分钟。请先按时间分段，每段不超过 60 分钟、100 MB，分场导入。')
}

export async function readRecording(file:File,ctx:Pick<BaseAudioContext,'decodeAudioData'>,signal:AbortSignal,
  send:(pcm:Int16Array,at:number)=>Promise<void>,progress:(value:RecordingProgress)=>void){
  signal.throwIfAborted()
  if(!file.size)throw Error('选中的录音是空文件。请检查原始录音后重新选择。')
  if(file.size>100*1024*1024)throw Error('录音超过 100 MB。请压缩为 MP3、M4A，或分成 60 分钟以内、100 MB 以内的录音，分场导入。')
  const bytes=await file.arrayBuffer().catch(()=>{throw Error('无法读取所选文件。请确认录音已下载到本机，再重新选择。')})
  signal.throwIfAborted()
  checkDuration(recordingSeconds(new Uint8Array(bytes))??0)
  const decoded=await ctx.decodeAudioData(bytes).catch(()=>{throw Error('无法解码该录音，请尝试 WAV、M4A 或 MP3。')})
  signal.throwIfAborted()
  checkDuration(decoded.duration)
  if(!decoded.length||decoded.sampleRate!==hz||decoded.numberOfChannels>8)
    throw Error('录音格式不受支持，请转为普通单声道或立体声录音。')
  progress({percent:0,seconds:0,duration:decoded.duration})
  const channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i))
  let pending:Promise<void>|undefined
  let peak=0,previous=0
  const parts=new AudioSegments((pcm,at)=>{pending=send(pcm,at)})
  for(let i=0;i<decoded.length;i+=blockSize){
    signal.throwIfAborted()
    const block=new Float32Array(Math.min(blockSize,decoded.length-i))
    for(const channel of channels)for(let j=0;j<block.length;j++)block[j]+=channel[i+j]/channels.length
    peak=Math.max(peak,parts.write(block))
    if(pending){
      await pending
      signal.throwIfAborted()
      pending=undefined
    }
    const percent=Math.min(99,Math.floor(100*(i+block.length)/decoded.length))
    if(percent>previous){previous=percent;progress({percent,seconds:(i+block.length)/hz,duration:decoded.duration})}
    // Long silent recordings still need to yield to the cancel button.
    if(i%(blockSize*600)===0)await new Promise<void>(r=>setTimeout(r,0))
  }
  signal.throwIfAborted()
  parts.finish()
  await pending
  signal.throwIfAborted()
  progress({percent:100,seconds:decoded.duration,duration:decoded.duration})
  return peak===0?'silent':peak<segmentationLevel?'weak':'sound'
}
