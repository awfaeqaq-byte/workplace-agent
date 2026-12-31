import {useEffect,useRef} from 'react'

export function VoiceWaveform({audio,track,active}:{audio:AudioContext;track:MediaStreamTrack;active:boolean}){
  const canvas=useRef<HTMLCanvasElement>(null)
  const activeRef=useRef(active)
  const wake=useRef<()=>void>(()=>{})
  useEffect(()=>{activeRef.current=active;wake.current()},[active])
  useEffect(()=>{
    const element=canvas.current!
    if(!element)return
    const source=audio.createMediaStreamSource(new MediaStream([track]))
    const analyser=audio.createAnalyser()
    analyser.fftSize=256
    analyser.smoothingTimeConstant=.72
    source.connect(analyser)
    const values=new Uint8Array(analyser.fftSize)
    const shape=new Float32Array(28)
    const drawing=element.getContext('2d')!
    let width=0,height=0,ratio=1,frame=0,running=false,level=0,last=performance.now()
    const resize=()=>{
      width=element.clientWidth;height=element.clientHeight;ratio=Math.min(2,window.devicePixelRatio||1)
      element.width=Math.max(1,Math.round(width*ratio));element.height=Math.max(1,Math.round(height*ratio))
    }
    const observer=new ResizeObserver(resize)
    observer.observe(element)
    resize()
    function draw(now:number){
      const elapsed=Math.min(64,Math.max(1,now-last));last=now
      let rms=0
      if(activeRef.current){
        analyser.getByteTimeDomainData(values)
        for(const value of values){const sample=(value-128)/128;rms+=sample*sample}
        rms=Math.sqrt(rms/values.length)
      }
      const target=activeRef.current&&rms>.002?Math.min(1,rms*9):0
      level+=(target-level)*(1-Math.exp(-elapsed/(target>level?48:135)))
      const smoothing=1-Math.exp(-elapsed/(activeRef.current?34:115))
      for(let i=0;i<shape.length;i++){
        const at=Math.round(i/(shape.length-1)*(values.length-1))
        const sample=activeRef.current?(values[at]-128)/128:0
        shape[i]+=(sample-shape[i])*smoothing
      }
      drawing.setTransform(ratio,0,0,ratio,0,0)
      drawing.clearRect(0,0,width,height)
      drawing.fillStyle=getComputedStyle(element).color
      const center=height/2
      for(let i=0;i<shape.length;i++){
        const energy=Math.min(1,Math.abs(shape[i])*(1.4+level*4))
        const dot=Math.max(2.5,Math.min(5,width*.012))
        const bar=Math.min(height-6,3+energy*height*.78*(.3+level*2.4))
        const x=(i+.5)/shape.length*width
        drawing.globalAlpha=.38+Math.min(1,level*1.6+energy*.5)*.62
        drawing.beginPath()
        drawing.roundRect(x-dot/2,center-bar/2,dot,bar,dot/2)
        drawing.fill()
      }
      if(activeRef.current||level>.001||shape.some(value=>Math.abs(value)>.002))frame=requestAnimationFrame(draw)
      else running=false
    }
    wake.current=()=>{
      if(running)return
      running=true;last=performance.now();frame=requestAnimationFrame(draw)
    }
    wake.current()
    return ()=>{
      cancelAnimationFrame(frame);running=false;wake.current=()=>{}
      observer.disconnect();source.disconnect();analyser.disconnect()
    }
  },[audio,track])
  return <canvas ref={canvas} className="mc-voice-wave" role="img" aria-label="实时音频波形" data-active={active}/>
}
