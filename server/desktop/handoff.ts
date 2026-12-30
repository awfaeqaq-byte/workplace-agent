import {randomUUID} from 'node:crypto'
import type {DesktopHandoff,DesktopTask} from '../../shared/desktop.ts'

export type Progress=(step:DesktopTask['step'])=>Promise<void>
type Gate='verification'|'login'
type Checkpoint={gate:Gate;cleared:(view:string)=>Promise<boolean>}

// Serialized into an isolated browser world. Only a category comes back.
export function visibleGate():Gate|undefined{
  const visible=(el:Element)=>{
    const r=el.getBoundingClientRect()
    return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.top<innerHeight&&r.left<innerWidth&&
      el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
  }
  const any=(selector:string)=>Array.from(document.querySelectorAll(selector)).some(visible)
  if(any('iframe[src*="verify" i],iframe[src*="captcha" i],[id*="captcha" i],[class*="captcha" i],[data-e2e*="verify" i],input[autocomplete="one-time-code" i]'))
    return 'verification'
  if(any('input[type=password i],input[autocomplete=username i],iframe[src*="login" i],[class*="login-modal" i],[class*="login-popup" i],[data-e2e*="login-modal" i]'))
    return 'login'
  for(const el of document.querySelectorAll<HTMLElement>('dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[class*="modal" i],[class*="popup" i],[class*="dialog" i],h1,h2,[role=alert]')){
    if(!visible(el))continue
    const text=el.innerText?.slice(0,500)??''
    if(/验证码|安全验证|请完成验证|人机验证|滑块验证|captcha|verify you are human/i.test(text))return 'verification'
    if(/登[录陆]|扫码|sign in|log in/i.test(text))return 'login'
  }
}

export class HandoffTimeout extends Error{
  readonly statusCode=409
  image:boolean
  constructor(image=false){
    super(image?'等待看图授权超时，未发送截图。':'等待手动验证已超时，任务已停止。')
    this.image=image
  }
}

type Pause={info:DesktopHandoff;checking:boolean}&(
  {step:'awaiting_login'|'awaiting_verification';checkpoint:Checkpoint;resume:(view:string)=>void}|
  {step:'awaiting_image';view:string;resume:(allow:boolean)=>void})

// Capability lives on this pending operation only. No gate details, screen,
// URL or resume token are persisted in RuntimeTurns.
export class BrowserHandoff{
  private pending?:Pause
  get current(){return this.pending?.info}
  get step(){return this.pending?.step}
  get acceptingInput(){return !!this.pending&&this.pending.step!=='awaiting_image'&&!this.pending.checking}

  wait(checkpoint:Checkpoint,progress:Progress,signal:AbortSignal,timeout=120_000){
    return this.pause<string>((info,resume)=>({info,resume,checkpoint,checking:false,
      step:checkpoint.gate==='login'?'awaiting_login':'awaiting_verification'}),progress,signal,timeout)
  }
  waitForImage(view:string,progress:Progress,signal:AbortSignal,timeout=120_000){
    return this.pause<boolean>((info,resume)=>({info,resume,view,checking:false,step:'awaiting_image'}),progress,signal,timeout)
  }
  private async pause<T>(create:(info:DesktopHandoff,resume:(value:T)=>void)=>Pause,progress:Progress,signal:AbortSignal,timeout:number){
    signal.throwIfAborted()
    const {promise,resolve,reject}=Promise.withResolvers<T>()
    const hold=create({token:randomUUID(),expiresAt:0},resolve)
    await progress(hold.step)
    signal.throwIfAborted()
    if(this.pending)throw Error('上一步操作仍在等待确认。')
    hold.info.expiresAt=Date.now()+timeout
    this.pending=hold
    const timer=setTimeout(()=>reject(new HandoffTimeout(hold.step==='awaiting_image')),timeout)
    const stop=()=>reject(signal.reason)
    signal.addEventListener('abort',stop,{once:true})
    try{return await promise}
    finally{
      if(this.pending===hold)this.pending=undefined
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
    }
  }

  resume(token:string,view:string,authorize:()=>Promise<void>){
    return this.resolve(token,view,authorize)
  }
  imageConsent(token:string,view:string,allow:boolean,authorize:()=>Promise<void>){
    return this.resolve(token,view,authorize,allow)
  }
  private async resolve(token:string,view:string,authorize:()=>Promise<void>,allow?:boolean){
    const hold=this.pending
    if(!hold||hold.checking||token!==hold.info.token||Date.now()>=hold.info.expiresAt)return false
    // A login continuation must never stand in for a screenshot grant,
    // even when both pauses happen on the same page in the same task.
    if(hold.step==='awaiting_image'?hold.view!==view||typeof allow!=='boolean':allow!==undefined)return false
    hold.checking=true
    try{
      if(hold.step!=='awaiting_image'&&!await hold.checkpoint.cleared(view))return false
      await authorize()
      if(hold!==this.pending||Date.now()>=hold.info.expiresAt)return false
      this.pending=undefined
      if(hold.step==='awaiting_image')hold.resume(allow===true)
      else hold.resume(view)
      return true
    }finally{hold.checking=false}
  }
}
