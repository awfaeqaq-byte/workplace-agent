// Loaded only by livekit-browser.mjs. No physical input, recordings, accounts or cloud APIs.
import {createRoot} from 'react-dom/client'
import LiveKitMeeting from '../src/LiveKitMeeting.tsx'
import '../src/base.css'
import '../src/shell.css'
import '../src/meeting-desk.css'

const opts=new URLSearchParams(location.search)
const probe=window.probe={microphones:[],received:{},stopped:[]}
const context=new AudioContext()
document.addEventListener('click',()=>void context.resume(),{capture:true,once:true})
Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async constraints=>{
  if(!constraints.audio||constraints.video!==false)throw Error('Unexpected capture constraints')
  if(probe.hold)await new Promise(resolve=>{probe.release=resolve})
  const output=context.createMediaStreamDestination()
  const source=context.createOscillator()
  source.frequency.value=Number(opts.get('frequency'))
  source.connect(output)
  source.start()
  const mic=output.stream.getAudioTracks()[0]
  probe.microphones.push(mic)
  return output.stream
}})
function onTrack(track,name){
  const input=context.createMediaStreamSource(new MediaStream([track]))
  const meter=context.createAnalyser(),mute=context.createGain()
  mute.gain.value=0
  input.connect(meter).connect(mute).connect(context.destination)
  const bins=new Float32Array(meter.frequencyBinCount)
  const ticker=setInterval(()=>{
    meter.getFloatFrequencyData(bins)
    const peak=Math.max(...bins)
    if(peak>-60)probe.received[name]=Math.round(bins.indexOf(peak)*context.sampleRate/meter.fftSize)
  },40)
  return ()=>{
    clearInterval(ticker)
    input.disconnect();meter.disconnect();mute.disconnect()
    delete probe.received[name]
    probe.stopped.push(name)
  }
}
const react=createRoot(document.getElementById('root'))
react.render(<main className="meet-desk"><section className="panel mr">
  <LiveKitMeeting roomId={opts.get('id')} sessionRev={7} name="销售管家" onTrack={onTrack}/>
</section></main>)
