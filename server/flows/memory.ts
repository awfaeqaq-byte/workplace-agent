import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import {
  EMPTY_BOT_LOOK, beginRun, endRun, resolve, suggest, expired, lookHistory, type BotLookState
} from '../upstream/orca/suggestions.ts'
import { fail } from '../store.ts'
import { T, iso } from '../../shared/sales.ts'

const localTime=Date.parse(iso(T.monday))
const idea={title:'关注同一园区的扩建项目',why:'另外两家企业也发布了扩建动态。',ask:'是否要另行确认拓展范围？'}
export function patrol(state:BotLookState,at:number) {
  const session=randomUUID()
  const run=beginRun(expired(state,at),session,at)
  const res=suggest(run,session,idea,at)
  return endRun(res.state,session,at+1)
}
const sources=['员工设置 · 林岚','周一会话 · 林岚']
export type Pref={
  rev:number; valid:boolean; hour:number; sources:string[]
  quote:string; duplicates:number; proposal?:{rev:number;quote:string}
}
export type State={
  pref:Pref; day:number; look:BotLookState; message:string; readonlyShare:boolean
  focus:'none'|'suggest'|'active'|'owner'|'denied'; tracker:boolean; lastPrompt:string; answer:string
  generation?:string; expiresDay?:number; checkedDays?:number[]; lastNotice?:number
}
/** Long-lived preferences and suggestion suppression belong to the owner.
 * A customer prompt, consent to share a status and a one-week watch belong
 * to the particular delegation which authorized them. */
export function bind(original:State,generation:string,permitted:boolean,day:number) {
  const s=structuredClone(original)
  if(s.generation!==generation) {
    if(s.generation || s.tracker || s.lastPrompt) s.readonlyShare=false
    s.generation=generation
    s.lastPrompt='';s.answer='';s.focus='none';s.tracker=false
    delete s.expiresDay;delete s.checkedDays;delete s.lastNotice
  }
  s.day=Math.max(s.day,day)
  if(!permitted) {
    const denied=s.focus==='denied'
    s.tracker=false;s.lastPrompt='';s.answer=denied?'当前委托不足，不启动查询。':'';s.focus=denied?'denied':'none'
    delete s.expiresDay;delete s.checkedDays;delete s.lastNotice
  }else if(s.tracker && (s.expiresDay===undefined || s.day>s.expiresDay)){
    s.tracker=false;s.focus='none';s.answer='限期委托已到期，自动关注结束。'
    s.lastPrompt='';delete s.expiresDay;delete s.checkedDays
  }
  return s
}
export function initial():State{
  return {pref:{rev:7,valid:true,hour:9,sources:[...sources],quote:'普通进展早九点汇总',duplicates:2},
    day:0,look:patrol(EMPTY_BOT_LOOK,localTime),message:'发现两条相同偏好，等待整理。',readonlyShare:true,focus:'none',tracker:false,lastPrompt:'',answer:''}
}
const spec=z.discriminatedUnion('op',[
  z.strictObject({op:z.enum(['propose','merge','disable','ignore','rescan','after30','nextDay','cancelTrack'])}),
  z.strictObject({op:z.literal('change'),hour:z.number().int().min(6).max(18)}),
  z.strictObject({op:z.literal('share'),value:z.boolean()}),
  z.strictObject({op:z.literal('ask'),text:z.string().trim().min(1).max(128)})
])
export function understand(s:State,text:string,own:boolean) {
  s.lastPrompt=text
  if(/转述|小张想|他想|她说|听说|别人|他说|主管说|同事说|同事想/.test(text)){
    s.focus='none';s.answer='这是转述，双方都没有新增委托。'
  }else if(/转交|隔壁组|负责|归小张/.test(text)){
    s.focus='owner';s.answer='已标记归属待核。正式移交需要原系统确认。'
  }else if(!/远川/.test(text) || /[?？]|吗|参考|取消|停止|别查|不要|无需|不再|不用|不想|[“”「」"]/.test(text)){
    s.focus='none';s.answer='未创建跟踪。管理已登记的事项请使用对应的停止按钮。'
  }else if(/^(这周|本周)每天(帮我)?(查|查询|跟踪|关注)(一下|一次)?远川(设备)?(的)?(扩建)?(进展|动态)?[。！]?$/.test(text)){
    if(!own||s.day%7>4){s.tracker=false;s.focus='denied';s.answer=own?'本周已过工作日，未创建委托。':'当前委托不足，不启动查询。';return}
    s.focus='active'
    s.answer=s.tracker?'已有相同委托，沿用原工作日安排。':'客户归属与范围一致，已登记至周五，仅允许只读查询。'
    if(!s.tracker){s.expiresDay=s.day+(4-s.day%7);s.checkedDays=[s.day]}
    s.tracker=true
  }else{s.focus='suggest';s.answer='想持续关注远川吗？这句话只作为关注建议，不会新增外查。'}
}
export function apply(state:State,cmd:Record<string,unknown>,actor:string,own=true,noticeVersion=1):State{
  if(!['lin','director'].includes(actor))fail(404)
  const s=structuredClone(state),a=spec.parse(cmd),p=s.pref
  if(actor!=='director' && ['after30','nextDay','propose','merge'].includes(a.op))fail(403,'仅演示员可模拟后台时钟与整理')
  const at=localTime+s.day*86400000
  switch(a.op){
    case 'propose':
      if(!p.valid||p.duplicates<2)fail(409,'当前没有可合并的有效记录')
      p.proposal={rev:p.rev,quote:p.quote};s.message=`已读版本 ${p.rev}，合并前会再次核对。`;break
    case 'change':
      p.rev++;p.valid=true;p.hour=a.hour;p.quote=`普通进展 ${String(a.hour).padStart(2,'0')}:00 汇总`
      p.duplicates=1;p.sources=['员工设置 · 林岚'];s.message='已保存本人新决定，原定复查和紧急通知不受影响。';break
    case 'disable':
      p.rev++;p.valid=false;p.sources=[];p.quote='';p.duplicates=0
      if(p.proposal)p.proposal.quote=''
      s.message='已撤回来源，停止使用旧偏好。';break
    case 'merge':
      if(!p.proposal)fail(409,'请先生成合并建议')
      if(!p.valid)s.message='来源已撤回，已隔离旧提案。'
      else if(p.rev!==p.proposal.rev||p.quote!==p.proposal.quote)s.message='本人已修改偏好，丢弃过期提案。'
      else{p.duplicates=1;p.rev++;s.message='已合并为一条记录，保留两处原话来源。'}
      delete p.proposal;break
    case 'ignore':{
      const open=s.look.suggestions.find(x=>x.status==='open')
      if(!open)fail(409,'这条建议已处理')
      s.look=resolve(s.look,open.id,'dismissed',at+2).state
      break
    }
    case 'rescan':s.look=patrol(s.look,at+3);break
    case 'after30':
      s.day+=31;s.look=patrol(s.look,at+31*86400000)
      if(s.tracker){
        s.tracker=false;s.answer='限期委托已到期，自动关注结束。';s.lastPrompt='';s.focus='none'
        delete s.expiresDay;delete s.checkedDays
      }
      break
    case 'nextDay':
      if(!own || !s.tracker || s.expiresDay===undefined)fail(409,'没有可执行的限期委托')
      s.day++
      if(s.day>s.expiresDay){
        s.tracker=false;s.answer='已到约定的周五，限期委托结束。';s.lastPrompt='';s.focus='none'
        delete s.expiresDay;delete s.checkedDays
      }else{
        s.checkedDays=[...(s.checkedDays??[]),s.day]
        s.answer=s.lastNotice!==noticeVersion
          ?`已按委托核对公告，发现 N8 第 ${noticeVersion} 版。请在客户跟进页查看更正。`
          :`已按委托核对 N8 第 ${noticeVersion} 版，未发现新的项目版本。`
        s.lastNotice=noticeVersion
      }
      break
    case 'share':s.readonlyShare=a.value;break
    case 'ask':
      understand(s,a.text,own)
      if(s.tracker&&!state.tracker)s.lastNotice=noticeVersion
      break
    case 'cancelTrack':s.tracker=false;delete s.expiresDay;delete s.checkedDays;s.focus='none';s.answer='已停止限期跟踪，原销售事项独立执行。';break
  }
  return s
}
export function view(s:State,actor:string){
  if(!['lin','director'].includes(actor))return null
  const {pref:p}=s
  return {pref:{hour:p.valid?p.hour:null,rev:p.rev,proposal:p.proposal?.rev,valid:p.valid,sources:p.sources,duplicates:p.duplicates,quote:p.quote},
    suggestion:s.look.suggestions.find(x=>x.status==='open')?.title,
    ignored:lookHistory(s.look,localTime+s.day*86400000+5).dismissed.length>0,day:s.day,
    message:s.message,readonlyShare:s.readonlyShare,focus:s.focus,tracker:s.tracker,lastPrompt:s.lastPrompt,answer:s.answer,
    ...(s.tracker&&{checks:s.checkedDays?.length,remaining:(s.expiresDay??s.day)-s.day})}
}
