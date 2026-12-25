import {useState} from 'react'
import {AlarmClock, Archive, ArrowRight, BrainCircuit, ChevronRight, CircleCheck, EyeOff, Files, History, Lightbulb, LockKeyhole, MessageSquare, Moon, Plus, RefreshCw, SendHorizontal, Settings2, ShieldCheck, Sparkles} from 'lucide-react'
import type { FlowProps } from '../shared/flows.ts'
import {Ask} from './Ask.tsx'
import './memory.css'

const prompts=['远川设备最近挺热闹的。','这周每天帮我查远川的扩建进展。','小张想每天查远川。','远川现在归隔壁组的小张了。']
export default function Memory({data:d,send,busy,actor,ask:request}:FlowProps){
  const [text,setText]=useState('')
  const [hour,setHour]=useState(10)
  const call=(op:string,extra?:object)=>void send({op,...extra})
  const ask=(prompt:string)=>{if(prompt.trim())call('ask',{text:prompt});setText('')}
  const pref=d.pref
  return <div className="memory-grid">
    <section className="panel personal">
      <div className="mem-title"><span><BrainCircuit size={19}/>通知偏好</span><code>版本 {pref.rev}</code></div>
      <div className="mem-callout">
        <div><p>普通进展汇总</p><strong>{pref.valid?String(pref.hour).padStart(2,'0')+':00':'未使用'}</strong></div>
        <div><p>紧急事项</p><b>依原规则提醒本人</b></div>
      </div>
      <p className="mem-label">偏好来源</p>
      {pref.valid?<div className="mem-quotes">{pref.sources.map((s:string,i:number)=>
        <div key={s}><Files size={16}/><div><span>{s}</span><p>{pref.duplicates===1&&i===1?'同一决定的补充来源':'“'+pref.quote+'”'}</p></div></div>
      )}</div>:<p className="hint">原始来源已停用，相关摘要不再生效。</p>}
      <div className="mem-change"><label>本人修改<select value={hour} onChange={e=>setHour(Number(e.target.value))}>
        {Array.from({length:13},(_,n)=><option key={n} value={n+6}>{String(n+6).padStart(2,'0')}:00</option>)}</select></label>
        <button className="btn" disabled={busy} onClick={()=>call('change',{hour})}>保存时间</button>
        <button className="btn ghost" disabled={busy||!pref.valid} onClick={()=>call('disable')}>停用来源</button></div>
      <div className="mem-tidy">
        <h3><Moon size={16}/>夜间整理</h3>
        <p>{d.message}</p>
        {pref.proposal&&<p>待提交的提案读取了第 {pref.proposal} 版。现在可以先修改时间，再试着写回旧提案。</p>}
        {actor==='director'&&<div className="actions-row">
          <button className="btn" disabled={busy||!!pref.proposal||pref.duplicates<2} onClick={()=>call('propose')}>生成合并提案</button>
          <button className="btn primary" disabled={busy||!pref.proposal} onClick={()=>call('merge')}>核对并写回</button>
        </div>}
      </div>
    </section>
    <div className="mem-col">
      <section className="panel">
        <div className="mem-title"><span><AlarmClock size={18}/>原有销售事项</span>
          <a href="#/sales" className="text-button">销售管家<ChevronRight size={15}/></a></div>
        {d.progress?<><p>{d.progress}</p><div className="mem-small">{d.next?'复查时间　'+d.next:'无后续复查'}</div></>:<p>个人管家当前没有获准共享的销售进度。</p>}
        <div className="actions-row"><Ask desk="personal" ask={request} stamp={JSON.stringify([d.progress,d.next,d.tracker,d.pref.rev,d.owned,d.readonlyShare])}/></div>
        <div className="share"><span>与个人管家共享进度摘要</span>
          <button className="toggle" role="switch" aria-label="共享进度摘要" aria-checked={d.readonlyShare} disabled={busy} onClick={()=>call('share',{value:!d.readonlyShare})}><i/></button></div>
      </section>
      <section className="panel">
        <div className="mem-title"><span><Lightbulb size={18}/>可选建议</span><small>独立于原委托</small></div>
        {d.suggestion?<><h3>{d.suggestion}</h3><p>另外两家企业发布了扩建动态，尚未授权跟踪。</p></>:<p>你已忽略这条建议，本次不再重复提醒。原有销售复查不受影响。</p>}
        <div className="actions-row">
          {d.suggestion&&<button className="btn" disabled={busy} onClick={()=>call('ignore')}><EyeOff size={15}/>忽略建议</button>}
          <button className="btn" disabled={busy} onClick={()=>call('rescan')}><RefreshCw size={15}/>再次巡检</button>
          {d.ignored&&actor==='director'&&<button className="btn ghost" disabled={busy} onClick={()=>call('after30')}>模拟 31 天后</button>}
        </div>
        <p className="mem-foot">沿用 Orca 建议去重规则，忽略后 30 天内不再提示。</p>
      </section>
    </div>
    <section className="panel mem-chat">
      <div className="mem-title"><span><MessageSquare size={18}/>关注意图识别</span><small>限定句式 · 本地规则</small></div>
      <p>试着用不同说法表达对同一个客户的兴趣。只有本人明确交代、范围与权限都匹配才登记。</p>
      <div className="mem-prompt">{prompts.map(p=><button key={p} disabled={busy} onClick={()=>ask(p)}>{p}</button>)}</div>
      {d.answer&&<div className="mem-answer">{d.lastPrompt&&<span>{d.lastPrompt}</span>}<b>销售管家</b><p>{d.answer}</p></div>}
      <form onSubmit={e=>{e.preventDefault();ask(text)}}>
        <input value={text} onChange={e=>setText(e.target.value)} maxLength={128} placeholder="输入一句关于远川的模拟委托…" aria-label="模拟委托" type="text"/>
        <button className="btn primary" disabled={busy||!text.trim()} type="submit"><SendHorizontal size={15}/>识别</button>
      </form>
      {d.tracker&&<><div className="share"><span className="tag"><CircleCheck size={14}/>本周五到期 · 已核对 {d.checks} 次</span><button className="text-button" disabled={busy} onClick={()=>call('cancelTrack')}>停止该委托</button></div>
        {actor==='director'&&<div className="actions-row"><button className="btn" disabled={busy} onClick={()=>call('nextDay')}>{d.remaining?'模拟次日核对':'推进至到期后'}</button>
        <small>剩余 {d.remaining} 个工作日</small></div>}</>}
    </section>
  </div>
}
