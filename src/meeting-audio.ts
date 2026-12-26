import {workspaceFetch} from './workspace-intent.ts'

const hz=16000
export const blockSize=1600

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
export type CaptureInput={source:InputSource;track:MediaStreamTrack;stop:()=>void}

// Ask for the microphone only after verifying the selected tab. A browser
// chooser can resolve after cancellation, so any late stream must also stop.
export async function captureInputs(primary:InputSource,withMic:boolean,signal:AbortSignal,
  ended:(source:InputSource)=>void, muted:(sources:InputSource[])=>void):Promise<CaptureInput[]>{
  signal.throwIfAborted()
  const inputs=new Set<CaptureInput>()
  const reportMute=()=>muted([...inputs].filter(i=>i.track.muted).map(i=>i.source))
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
    const stream=source==='tab'
      ?await navigator.mediaDevices.getDisplayMedia({video:{displaySurface:'browser'},audio:true,
        selfBrowserSurface:'exclude',systemAudio:'exclude',surfaceSwitching:'exclude'} as DisplayMediaStreamOptions)
      :await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false})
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
      const input:CaptureInput={source,track,stop(){
        inputs.delete(input)
        track.removeEventListener('ended',onEnded)
        track.removeEventListener('mute',reportMute)
        track.removeEventListener('unmute',reportMute)
        stop()
      }}
      inputs.add(input)
      track.addEventListener('ended',onEnded)
      track.addEventListener('mute',reportMute)
      track.addEventListener('unmute',reportMute)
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
      catch{throw Error('麦克风未接通，已停止标签页共享。可不勾选麦克风，只收录会议网页声音。')}
    }
    signal.throwIfAborted()
    reportMute()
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
    if(level>=0.005){this.speech+=data.length;this.quiet=0}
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

export async function readRecording(file:File,ctx:AudioContext,signal:AbortSignal,
  send:(pcm:Int16Array,at:number)=>Promise<void>,progress:(percentage:number)=>void){
  if(!file.size||file.size>100*1024*1024)throw Error('请选择 100 MB 以内的非空录音。')
  const decoded=await ctx.decodeAudioData(await file.arrayBuffer()).catch(()=>{throw Error('无法解码该录音，请尝试 WAV、M4A 或 MP3。')})
  signal.throwIfAborted()
  if(decoded.duration>3600||decoded.sampleRate!==hz||decoded.numberOfChannels>8)
    throw Error('请使用不超过 60 分钟的普通单声道或立体声录音。')
  const channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i))
  let pending:Promise<void>|undefined
  const parts=new AudioSegments((pcm,at)=>{pending=send(pcm,at)})
  for(let i=0;i<decoded.length;i+=blockSize){
    signal.throwIfAborted()
    const block=new Float32Array(Math.min(blockSize,decoded.length-i))
    for(const channel of channels)for(let j=0;j<block.length;j++)block[j]+=channel[i+j]/channels.length
    parts.write(block)
    if(pending){
      await pending
      pending=undefined
      progress(Math.round(100*(i+block.length)/decoded.length))
    }
    // Long silent recordings still need to yield to the cancel button.
    if(i%(blockSize*600)===0)await new Promise<void>(r=>setTimeout(r,0))
  }
  parts.finish()
  await pending
  progress(100)
}
