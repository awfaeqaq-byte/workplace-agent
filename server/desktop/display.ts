import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import type {CDPSession,Frame,Page} from 'playwright'
import {desktopKeys,type DesktopInput} from '../../shared/desktop.ts'

export const displaySize={width:1200,height:760}
export type BrowserFrame={jpeg:Buffer;view:string;host:string;seq:number}

function coordinate(fraction:number,extent:number){
  if(!Number.isFinite(fraction)||fraction<0||fraction>1)throw Error()
  return Math.min(extent-1,Math.floor(fraction*extent))
}

// One document in one private browser. A replacement document, including a
// reload at the same URL, must not receive keystrokes for the previous view.
export class BrowserDisplay{
  private page:Page
  private host:string
  private next:()=>number
  private view=randomUUID()
  private session?:CDPSession
  private latest?:BrowserFrame
  private stopped=false
  private streaming=false
  private retained=false
  private idle?:NodeJS.Timeout
  private ack?:NodeJS.Timeout
  private refreshed=0

  constructor(page:Page,host:string,next:()=>number){
    this.page=page
    this.host=host
    this.next=next
    page.on('framenavigated',this.navigation)
    page.once('close',this.stop)
    page.once('crash',this.stop)
  }
  private navigation=(frame:Frame)=>{
    if(frame===this.page.mainFrame())this.stop()
  }
  matches(page:Page){
    return !this.stopped&&this.page===page&&!page.isClosed()
  }
  hasFrame(view:string){
    return this.matches(this.page)&&this.latest?.view===view
  }
  holds(view:string){
    return this.retained&&this.view===view&&this.matches(this.page)
  }
  // An accepted link choice can outlive the viewing tab. Keep the document
  // listeners, never the pixels. Navigation, crash and close still invalidate it.
  retain(view:string){
    if(this.stopped||this.retained||this.view!==view)return
    this.retained=true
    return ()=>{
      this.retained=false
      if(!this.session)this.stop()
    }
  }
  stop=()=>{
    if(this.stopped)return
    this.stopped=true
    this.page.off('framenavigated',this.navigation)
    this.page.off('close',this.stop)
    this.page.off('crash',this.stop)
    this.stopFrames()
  }
  private stopFrames(){
    clearTimeout(this.idle)
    clearTimeout(this.ack)
    this.ack=undefined
    this.refreshed=0
    this.latest=undefined
    const session=this.session
    this.session=undefined
    if(session){
      if(this.streaming)void session.send('Page.stopScreencast').catch(()=>{})
      void session.detach().catch(()=>{})
    }
    this.streaming=false
  }
  private receive(data:string){
    if(this.stopped||!data||data.length>3*1024*1024)return
    const jpeg=Buffer.from(data,'base64')
    if(jpeg[0]!==0xff||jpeg[1]!==0xd8)return
    this.refreshed=Date.now()
    if(this.latest?.jpeg.equals(jpeg))return
    this.latest={jpeg,host:this.host,view:this.view,seq:this.next()}
  }
  private async start(){
    const session=await this.page.context().newCDPSession(this.page)
    if(this.stopped)return session.detach().catch(()=>{})
    this.session=session
    session.on('Page.screencastVisibilityChanged',({visible})=>{if(session===this.session&&!visible)this.stop()})
    session.on('Page.screencastFrame',({data,sessionId})=>{
      if(this.stopped||this.session!==session)return
      this.receive(data)
      // Limit encodes even when a site paints at 120 Hz. Keep only the
      // newest frame, never queue video when the viewer falls behind.
      const ack=()=>session.send('Page.screencastFrameAck',{sessionId}).catch(()=>{})
      if(this.ack){void ack();return}
      this.ack=setTimeout(()=>{this.ack=undefined;void ack()},60).unref()
    })
    try{
      await session.send('Page.startScreencast',{format:'jpeg',quality:76,
        maxWidth:displaySize.width,maxHeight:displaySize.height,maxFramesInFlight:1,sendLastFrame:true})
      this.streaming=true
    }catch{/* Chromium builds without screencast support use the bounded pull below. */}
  }
  private async pull(){
    if(!this.session)await this.start()
    const session=this.session
    if(this.stopped||!session)return
    if(this.streaming&&!this.latest)await wait(60)
    // A static document need not emit frames. Reconcile it occasionally
    // so a lost final compositor update cannot leave an old image forever.
    if(!this.stopped&&this.needsCapture()){
      const before=this.refreshed
      const {data}=await session.send('Page.captureScreenshot',{format:'jpeg',quality:76,captureBeyondViewport:false})
      if(this.refreshed===before)this.receive(data)
    }
    return this.latest
  }
  private needsCapture(){
    return Date.now()-this.refreshed>=(this.streaming?2000:95)
  }
  async frame(){
    if(this.stopped)return
    clearTimeout(this.idle)
    this.idle=setTimeout(()=>this.retained?this.stopFrames():this.stop(),3000).unref()
    if(!this.needsCapture())return this.latest
    let timer:NodeJS.Timeout|undefined
    const deadline=new Promise<undefined>(resolve=>{
      timer=setTimeout(()=>{this.stop();resolve(undefined)},1800).unref()
    })
    try{return await Promise.race([this.pull(),deadline])}finally{clearTimeout(timer)}
  }
  async input(view:string,input:DesktopInput,signal?:AbortSignal){
    const page=this.page
    const valid=()=>!signal?.aborted&&this.matches(page)&&this.latest?.view===view
    if(!valid())throw Error()
    switch(input.kind){
      case 'drag':{
        // Relay only the pointer path the human actually drew. Neither
        // planner has a drag action or access to this manual trajectory.
        if(input.points.length<2||input.points.length>128)throw Error()
        const [from,...path]=input.points.map(({x,y})=>({x:coordinate(x,displaySize.width),y:coordinate(y,displaySize.height)}))
        await page.mouse.move(from.x,from.y)
        if(!valid())throw Error()
        await page.mouse.down()
        try{
          for(const p of path){
            if(!valid())throw Error()
            await page.mouse.move(p.x,p.y)
          }
        }finally{await page.mouse.up().catch(()=>{})}
        return
      }
      case 'move':case 'click':case 'wheel':{
        const x=coordinate(input.x,displaySize.width),y=coordinate(input.y,displaySize.height)
        if(input.kind==='click')return page.mouse.click(x,y)
        if(input.kind==='wheel'&&![input.deltaX,input.deltaY].every(v=>Number.isFinite(v)&&Math.abs(v)<=2000))throw Error()
        await page.mouse.move(x,y)
        if(input.kind==='wheel'){
          if(!valid())throw Error()
          await page.mouse.wheel(input.deltaX,input.deltaY)
        }
        return
      }
      case 'key':
        if(!desktopKeys.some(key=>key===input.key))throw Error()
        return page.keyboard.press(input.key)
      case 'text':
        if(!input.text||!input.text.isWellFormed()||input.text.length>256||/\p{Cc}/u.test(input.text))throw Error()
        return page.keyboard.insertText(input.text)
      case 'history':{
        const options={waitUntil:'commit' as const,timeout:10000}
        if(input.action==='back')await page.goBack(options)
        else if(input.action==='forward')await page.goForward(options)
        else if(input.action==='reload')await page.reload(options)
        else throw Error()
        return
      }
      default:throw Error()
    }
  }
}
