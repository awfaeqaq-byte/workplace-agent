import {z} from 'zod'

const names = {
  'com.tencent.meeting':'腾讯会议', 'com.tencent.meeting.appstore':'腾讯会议',
  'com.tencent.wemeet':'腾讯会议', 'com.electron.lark':'飞书 / Lark',
  'com.bytedance.feishu':'飞书', 'com.bytedance.Lark':'飞书 / Lark', 'us.zoom.xos':'Zoom'
} as const

const target = z.strictObject({
  bundle:z.enum(Object.keys(names) as [keyof typeof names,...(keyof typeof names)[]]),
  pid:z.number().int().min(2).max(2147483647), launch:z.number().int().positive().safe()
})
export type MeetingTarget = z.infer<typeof target> & {name:string}
export const canReadSpeaker=(target:MeetingTarget)=>names[target.bundle]==='腾讯会议'

export function parseTargets(json:string):MeetingTarget[] {
  return z.array(target).max(24).parse(JSON.parse(json)).map(item=>({...item,name:names[item.bundle]}))
}

// The OS pipe splits bytes arbitrarily, including in the middle of a sample.
// Reassemble 100 ms of PCM16LE, then split at silence, keeping up to 300 ms of lead-in.
const frameBytes = 3200
type Receive=(pcm:Buffer,offset:number,voiceFrom:number,voiceUntil:number)=>void
export class MacFrames {
  private block = Buffer.alloc(frameBytes)
  private used = 0
  private frames:Buffer[] = []
  private voice = 0
  private voiceFrom = 0
  private quiet = 0
  private elapsed = 0
  private activity:'waiting'|'sound'|'quiet'='waiting'
  private stopped = false
  private receive:Receive
  constructor(receive:Receive) {this.receive=receive}

  // One coarse status per heartbeat, without sending audio levels or content.
  takeActivity(){
    const state=this.activity
    this.activity='waiting'
    return state
  }

  write(data:Buffer) {
    let offset=0
    while(!this.stopped && offset<data.length){
      const size=Math.min(data.length-offset,frameBytes-this.used)
      data.copy(this.block,this.used,offset,offset+size)
      this.used+=size
      offset+=size
      if(this.used===frameBytes)this.push()
    }
  }

  private push(){
    const block=this.block
    this.block=Buffer.alloc(frameBytes)
    this.used=0
    this.elapsed+=100
    let power=0
    for(let i=0;i<frameBytes;i+=2)power+=block.readInt16LE(i)**2
    this.frames.push(block)
    if(this.activity==='waiting')this.activity='quiet'
    if(power/1600 >= 160**2){
      this.activity='sound'
      if(!this.voice)this.voiceFrom=this.elapsed-100
      this.voice++;this.quiet=0
    }
    else if(this.voice)this.quiet++
    else if(this.frames.length>3)this.frames.shift()?.fill(0)
    if(this.quiet>=6||this.frames.length>=145)this.commit()
  }
  private commit(){
    const at=this.elapsed-this.frames.length*100
    const voiceUntil=this.elapsed-this.quiet*100
    const pcm=this.voice>=2 ? Buffer.concat(this.frames,Math.max(8000,this.frames.length*frameBytes)) : null
    for(const frame of this.frames)frame.fill(0)
    this.frames=[];this.voice=0;this.quiet=0
    if(pcm)this.receive(pcm,at,this.voiceFrom,voiceUntil)
  }
  finish(){
    if(this.stopped)return
    if(this.used%2)this.block[this.used-1]=0
    if(this.used>1)this.push()
    this.commit()
    this.cancel()
  }
  cancel(){
    this.stopped=true
    this.block.fill(0)
    for(const frame of this.frames)frame.fill(0)
    this.frames=[]
  }
}
