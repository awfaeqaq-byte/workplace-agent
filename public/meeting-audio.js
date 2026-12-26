// No microphone calls or network IO here. The page connects only the track
// selected by the participant. Transfer 100 ms blocks, never play them back.
class NexusMeetingAudio extends AudioWorkletProcessor {
  constructor(){
    super()
    this.buffer=new Float32Array(1600)
    this.index=0
    this.port.onmessage=e=>{
      if(e.data==='flush'){
        if(this.index)this.emit()
        this.port.postMessage('flushed')
      }
    }
  }
  emit(){
    this.port.postMessage(this.buffer,[this.buffer.buffer])
    this.index=0
    this.buffer=new Float32Array(1600)
  }
  process(inputs){
    const channels=inputs[0]
    if(!channels.length)return true
    for(let i=0;i<channels[0].length;i++){
      let mono=0
      for(const channel of channels)mono+=channel[i]
      this.buffer[this.index++]=mono/channels.length
      if(this.index===1600)this.emit()
    }
    return true
  }
}
registerProcessor('nexus-meeting-audio',NexusMeetingAudio)
