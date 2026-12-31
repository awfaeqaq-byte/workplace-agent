import {useEffect, useState} from 'react'
import {Bell, Check, CheckCheck, CircleAlert, Clock3, FileCheck2, FileText, LockKeyhole, Mail, Pause, Play, Repeat2, RotateCcw, Scale, ShieldCheck, ShieldOff, SkipForward, Video} from 'lucide-react'
import type {FlowProps} from '../../shared/flows.ts'
import type {MeetingView} from '../../server/flows/meeting.ts'
import {NexusSelect,NexusOption} from '../NexusSelect.tsx'

import './business.css'

type ActiveMeeting = Extract<MeetingView, {revoked:false}>
const samples = {standard:'许宁自己改口',other:'林岚代改时间',noCorrection:'没有更正',uncertain:'承诺人身份待核',unclear:'没有明确负责人',unrelated:'插入另一份合同'}
const states:Record<string,string> = {
  review:'待核准', needsContract:'缺少合同', approved:'已核准', blocked:'未接入', idle:'无待办', clarify:'待澄清',
  waiting:'等待意见', received:'已收意见', draft:'私有草稿', restricted:'查阅受限',
}
const times = ['13:30','14:30','14:35']
const newMeeting = {op:'start',sample:'standard',sales:true,legal:true,consent:true,closed:true}
const definitions:Record<string,string> = {readContract:'法务查合同',disclose:'法务可分享',receive:'销售可接收',draft:'销售可拟稿',remind:'提醒许宁'}
function annotation(line:ActiveMeeting['lines'][number], data:ActiveMeeting) {
  if (line.id === 'T1') return '客户请求，交期未改'
  if (line.id === 'T2') return line.speaker === '待核身份' ? '身份待核' : line.text.includes('谁有空') ? '等待明确负责人' : '承诺核对 · 15:00'
  if (line.id === 'T3') return line.speaker !== '许宁' ? '他人发言，不改期限' :
    data.lines.some(x => x.id === 'T2' && x.speaker === '许宁' && x.text.startsWith('我来')) ? '本人更正 · 14:00' : '缺少有效承诺'
  return line.id === 'T4' ? '等待法务意见' : '不影响当前核查'
}

function MeetingDesk({data:d, actor, busy, send}: FlowProps<ActiveMeeting>) {
  const director = actor === 'director'
  const [playing,setPlaying] = useState(false)
  const paused = !d.closed && !playing
  const restart = (changes:Record<string,unknown> = {}) => {
    setPlaying(false)
    void send({...newMeeting,sample:d.sample, ...d.invited,consent:d.consent,...changes})
  }
  useEffect(()=>{
    if (!playing || !director || d.closed || busy) return
    const timer = window.setTimeout(()=>{ void send({op:'advance'}) },1200)
    return ()=>window.clearTimeout(timer)
  },[playing, director, d.closed, d.cursor, busy, send])
  const toggle = async () => {
    if (d.closed) {
      await send({...newMeeting,sample:d.sample,...d.invited,consent:d.consent,closed:false})
      setPlaying(true)
    } else setPlaying(v=>!v)
  }
  const task = d.legal?.task
  const ready = d.consent && d.closed && (d.invited?.sales || d.invited?.legal)
  const valid = !!d.lines.length
  const legal = d.legal
  const sales = d.sales
  const current = d.at.startsWith('周二') ? d.at.slice(-5) : ''
  const shown = (status?:string) => status ? states[status] : '会中'
  return <div className="bx">
    <div className="panel bx-meeting-head">
      <div className="bx-row bx-spread">
        <div className="bx-row"><span className="bx-icon"><Video/></span><div><h2 className="bx-title">远川交付评审会</h2>
          <div className="bx-caption">第二批交货能否改到下周一？</div></div></div>
        <div className="bx-row"><span className="bx-time"><Clock3/>{d.at}</span>
          {director && <><button disabled={busy} className="btn primary" onClick={toggle}>
            {d.closed || paused ? <Play/> : <Pause/>}{d.closed ? '逐句回放' : paused ? '继续回放':'暂停'}</button>
            {!d.closed && <button disabled={busy} className="btn" onClick={()=>{setPlaying(false);void send({op:'finish'})}}><SkipForward/>快进散会</button>}</>}
        </div>
      </div>
      {director && <div className="bx-row bx-rule bx-attendance">
        <label className="bx-inline">会议样本
          <NexusSelect aria-label="选择会议样本" disabled={busy} value={d.sample} onChange={e=>restart({sample:e.target.value})}>
            {Object.entries(samples).map(([id,name])=><NexusOption value={id} key={id}>{name}</NexusOption>)}
          </NexusSelect>
        </label>
        {(['sales','legal','consent'] as const).map(key=><label className="bx-check" key={key}>
          <input type="checkbox" disabled={busy} checked={key==='consent' ? d.consent : d.invited?.[key] ?? false}
            onChange={e=>restart({[key]:e.target.checked})}/>
          {key==='sales' ? '邀请销售管家' : key==='legal' ? '邀请法务管家' : '主持人允许转写'}</label>)}
        <span className="bx-caption">更换样本或邀请会重开一场</span>
      </div>}
    </div>

    {director && ready && <div className="bx-row bx-spread bx-sim">
      <div className="bx-row bx-clock-steps"><b>次日复查</b>{times.map(time=><button key={time} disabled={busy || current>time}
        className="bx-chip" aria-pressed={current===time} onClick={()=>void send({op:'clock',time})}>{time}</button>)}</div>
      <span className="bx-caption">{task ? '未交付时，在约定时间前 30 分钟提醒许宁一次。' : '没有法务承诺，销售不代建核查。'}</span>
    </div>}

    <div className="bx-split bx-meeting-body">
      <section className="panel bx-card">
        <div className="bx-row bx-spread"><h3 className="bx-title">会议转写</h3>
          <span className={'bx-pill'+ (d.consent ? '' : ' muted')}><ShieldCheck/>{!d.consent?'未获许可': d.closed ? '已散会' : '转写中'}</span>
        </div>
        {valid ? <div className="bx-talk" aria-live="polite">
          {d.lines.map(line=><article key={line.id}>
            <span className={'bx-avatar' + (line.speaker==='许宁' ? ' legal' : '')}>{line.speaker==='待核身份'?'?':line.speaker[0]}</span>
            <div><div className="bx-row"><b>{line.speaker}</b><time>{line.at}</time><small>{line.id}</small></div>
            <p>{line.text}</p><span className="bx-caption">{annotation(line,d)}</span></div>
          </article>)}
        </div> : <div className="bx-empty"><LockKeyhole/><b>{!d.consent ? '未读取会议内容' : d.closed?'没有获邀的管家':'等待首条发言'}</b>
          <p>{!d.consent?'仅有参会邀请，无法依据发言建立任务。': d.closed?'邀请对应管家后，才能接收该场会议。':'本场结束后再核对最终转写。'}</p></div>}
        {director && <div className="bx-row bx-rule bx-spread">
          {valid && <button className="bx-link" disabled={busy} onClick={()=>void send({op:'redeliver'})}><Repeat2/>重投末句{d.duplicates ? ' · 已去重 '+d.duplicates+' 次' : ''}</button>}
          {d.consent && <button className="bx-link warn" disabled={busy} onClick={()=>void send({op:'revoke'})}><ShieldOff/>撤回本场许可</button>}
          {!d.closed && (['sales','legal'] as const).map(role=>d.invited?.[role] && <button key={role} className="bx-link" disabled={busy}
            onClick={()=>void send({op:'remove',role})}>移出{role==='sales'?'销售':'法务'}管家</button>)}
        </div>}
      </section>

      <div className="bx-stack">
        {(director || actor==='legal') && <section className="panel bx-card">
          <div className="bx-row bx-spread"><h3 className="bx-row bx-title"><Scale/>法务 · 许宁</h3>
            <span className={'bx-pill'+(legal?.status==='review'?' warm':'')}>{shown(legal?.status)}</span></div>
          {task ? <>
            <div className="bx-row bx-rule bx-spread">
              <div><b>核对第六条，给林岚意见</b><div className="bx-caption">1 项待办 · 依据 {task.evidence.join('、')}</div></div>
              <div className="bx-deadline"><span>周二</span> {task.due.slice(11,16)}</div>
            </div>
            {legal?.internal ? <div className="bx-callout"><b>{d.document}</b><p>{legal.internal}</p>
              {d.contract==='draft' && <p className="bx-warning">补充协议仍是草稿，暂不按周一安排交期。</p>}</div>
              : <p className="bx-hint"><CircleAlert/>缺少条款查阅权，待办仍在，暂不能核准。</p>}
            <div className="bx-row">
              {legal?.status==='review' && <button className="btn primary" disabled={busy} onClick={()=>void send({op:'approve',document:d.document})}><FileCheck2/>核准法务意见</button>}
              {legal?.status==='approved' && <span className="bx-hint"><CheckCheck/>{d.delivered?'已交付核准结论':'意见已核准，销售尚未收到'}</span>}
            </div>
            {d.notifiedAt && <div className="bx-hint"><Bell/>{d.notifiedAt} 已私信许宁一次</div>}
            {d.contract && <details className="bx-details bx-rule"><summary><FileText/>合同版本与两批交期</summary>
              <p>{d.clause}</p>
              <div className="bx-row bx-spread"><span>第一批 · 原定日期</span><span>第二批 · {d.deadline}</span></div>
              {director && d.contract!=='effective' && <button className="btn" disabled={busy} onClick={()=>void send({op:'amend',stage:d.contract==='original'?'draft':'effective'})}>
                {d.contract==='original'?'模拟收到补充协议草稿':'模拟双方确认生效'}</button>}
            </details>}
          </> : <p className="bx-caption bx-gap">{!d.closed?'散会时再复核承诺与更正。':legal?.status==='blocked'?'未获邀请或未获转写许可，未建立核查任务。':'没有可核实的承诺，请主持人确认负责人。'}</p>}
        </section>}

        {(director || actor==='lin') && <section className="panel bx-card">
          <div className="bx-row bx-spread"><h3 className="bx-row bx-title"><Mail/>销售 · 林岚</h3>
            <span className="bx-pill">{shown(sales?.status)}</span></div>
          {!d.closed ? <p className="bx-caption bx-gap">散会后核对销售所需的意见。</p> :
            sales?.draft ? <><div className="bx-paper"><b>关于第二批的交付安排</b><p>{sales.draft}</p></div>
              <button className="btn" disabled={busy || d.seen} onClick={()=>void send({op:'acknowledge',document:d.draftFor})}><Check/>{d.seen?'林岚已查阅':'标为已查阅'}</button></> :
            sales?.status==='received' ? <div className="bx-callout"><b>{sales.opinion}</b><p>结论已收到。无拟稿权，留给林岚自行处理。</p></div> :
            sales?.status==='restricted' ? <p className="bx-copy">林岚已查阅本版意见。当前权限已收紧，隐藏意见和草稿。</p> :
            <p className="bx-copy">{sales?.status==='waiting'?'等法务交回核准意见，再准备回复。':'未登记销售待办。'}</p>}
          <div className="bx-caption bx-hint"><LockKeyhole/>未向客户发送邮件</div>
        </section>}
      </div>
    </div>

    {director && ready && <section className="panel bx-card bx-permissions">
      <div className="bx-row bx-spread"><h3 className="bx-row bx-title"><ShieldCheck/>本轮权限</h3><span className="bx-caption">更改后立即复核，保留已有提醒记录</span></div>
      <div className="bx-row bx-gap">{Object.entries(d.grants ?? {}).map(([field,enabled])=>
        <label className="bx-check" key={field}><input type="checkbox" checked={enabled} disabled={busy}
          onChange={e=>void send({op:'grant', field, enabled:e.target.checked})}/>{definitions[field]}</label>)}</div>
    </section>}
    {director && <details className="panel bx-card bx-details"><summary>处理记录 · {d.log?.length}</summary>
      {d.log?.map((row,i)=><div className="bx-log" key={i}><time>{row.at}</time><span>{row.text}</span></div>)}
      <p className="bx-caption">模拟 Attendee 转写事件。会后处理完成只代表会议服务完成转写。</p>
    </details>}
  </div>
}

export default function Meeting(props:FlowProps<MeetingView>) {
  if (props.data.revoked) return <div className="bx"><div className="panel bx-empty"><ShieldOff/>
    <h3>本场转写许可已撤回</h3><p>依赖转写的待办和提醒已停止，意见与草稿不再展示。</p>
    <button className="btn primary" disabled={props.busy} onClick={()=>void props.send(newMeeting)}><RotateCcw/>开始新一场演练</button></div></div>
  return <MeetingDesk {...props} data={props.data}/>
}
