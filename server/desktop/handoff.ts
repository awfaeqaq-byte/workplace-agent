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
  constructor(){super('等待手动验证已超时，任务已停止。')}
}

// Capability lives on this pending operation only. No gate details, screen,
// URL or resume token are persisted in RuntimeTurns.
export class BrowserHandoff{
  private pending?:{info:DesktopHandoff;checkpoint:Checkpoint;resume:(view:string)=>void;checking:boolean}
  get current(){return this.pending?.info}
  get acceptingInput(){return !!this.pending&&!this.pending.checking}

  async wait(checkpoint:Checkpoint,progress:Progress,signal:AbortSignal,timeout=120_000){
    signal.throwIfAborted()
    await progress(checkpoint.gate==='login'?'awaiting_login':'awaiting_verification')
    signal.throwIfAborted()
    const {promise,resolve,reject}=Promise.withResolvers<string>()
    const info={token:randomUUID(),expiresAt:Date.now()+timeout}
    this.pending={info,checkpoint,resume:resolve,checking:false}
    const timer=setTimeout(()=>reject(new HandoffTimeout()),timeout)
    const stop=()=>reject(signal.reason)
    signal.addEventListener('abort',stop,{once:true})
    try{return await promise}
    finally{
      this.pending=undefined
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
    }
  }

  async resume(token:string,view:string,authorize:()=>Promise<void>){
    const hold=this.pending
    if(!hold||hold.checking||token!==hold.info.token||Date.now()>=hold.info.expiresAt)return false
    hold.checking=true
    try{
      if(!await hold.checkpoint.cleared(view))return false
      await authorize()
      if(hold!==this.pending||Date.now()>=hold.info.expiresAt)return false
      this.pending=undefined
      hold.resume(view)
      return true
    }finally{hold.checking=false}
  }
}
