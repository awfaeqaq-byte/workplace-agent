import {useState} from 'react'
import {Bot,Clock3,ShieldCheck} from 'lucide-react'
import {peerClarification,peerFollowUps,peerTerms,peerWindows,type PeerTerm,type PeerAutonomy,type PeerAutonomyCommand,type PeerAutonomyItem,type PeerFollowUp} from '../shared/peer-autonomy.ts'
import type {PeerSource,PeerWork} from '../shared/peer-work.ts'
import {peerReplyState,type WorkState} from '../shared/peer-reply.ts'
import type {Ticket} from './PeerPanel.tsx'
import {time} from './HandoffScope.tsx'
import {Overlay} from './ui.tsx'
import './peers.css'

type Once={from:string;expires:number}
export type AccessBox={autonomy?:PeerAutonomy;delegate?:Once&Pick<PeerWork,'mode'>;permit?:Once}
type Run=(command:PeerAutonomyCommand)=>Promise<boolean>
const scopes={
  question:'只介绍管家代号和能力',
  project:'介绍管家并核对 Git 提交数',
  runtime:'介绍管家并核对任务统计',
  both:'介绍管家并核对 Git 提交数和任务统计',
} satisfies Record<PeerSource,string>
const disclosures={
  project:'本机项目模块、Git 记录与改动摘要',
  runtime:'本岗执行中心和主动调查的任务统计',
  both:'本机项目模块、Git 记录与改动摘要和本岗任务统计',
}
const answerCounts={
  project:'近 7 天 Git 提交数',
  runtime:'本岗执行中心任务数和主动调查数',
  both:'近 7 天 Git 提交数、本岗执行中心任务数和主动调查数',
}

export function peerAccess(box:AccessBox,name:string){
  const now=Date.now()
  const matching=(rule:Once)=>rule.from===name&&rule.expires>now
  const grant=box.autonomy?.grants.find(matching)
  const once=box.permit&&matching(box.permit)?{expires:box.permit.expires,label:'已授权一次固定答复'}:
    box.delegate&&matching(box.delegate)?{expires:box.delegate.expires,
      label:box.delegate.mode==='receipt'?'已授权回传一次统计':'管家仅拟稿，由我答复'}:undefined
  const tasks=new Map(box.autonomy?.items.filter(i=>i.peer===name).map(i=>[i.id,i]))
  const full=(box.autonomy?.grants.filter(g=>g.expires>now).length??0)>=8
  return {grant,once,tasks,full}
}
type Access=ReturnType<typeof peerAccess>

export {peerReplyState,type WorkState}

export function peerReplyLabel(t:Ticket,own:boolean,work?:WorkState,task?:PeerAutonomyItem){
  switch(peerReplyState(t,own,work,task)){
    case 'cancelled':return '已撤回'
    case 'answered':return own?'对方已答复':task?.state==='sent'||work?.status==='sent'?'我的管家已答复':'已答复'
    case 'outgoing':return t.question.startsWith('【委托】')?'等对方处理委托':'等对方或其授权管家答复'
    case 'automatic':return '我的管家处理中'
    case 'manual':
      if(work?.status==='ready')return '草稿待我核对'
      if(work?.status==='failed')return '调查未完成 · 待我答复'
      if(work?.mode==='review'&&['queued','running','confirming'].includes(work.status))return '管家拟稿中 · 由我答复'
      return '待我答复'
  }
}

export function FollowChoice({value,change,disabled}:{value?:PeerFollowUp;change:(v?:PeerFollowUp)=>void;disabled:boolean}){
  return <select className="pa-follow" aria-label="自动追问" value={value??''} disabled={disabled}
    onChange={e=>change(e.target.value?(e.target.value as PeerFollowUp):undefined)}>
    <option value="">不自动追问</option>
    <option value="project">追问 Git 提交数</option>
    <option value="runtime">追问任务统计</option>
  </select>
}

export function FollowPreview({topic}:{topic:PeerFollowUp}){
  return <div className="pa-follow-preview">
    <b>允许管家在 8 小时内自动追问一次</b>
    <div>仅当对方原样回复「{peerClarification}」时，管家才会另发下面这句话。请保持 Nexus 运行。</div>
    <strong>{peerFollowUps[topic]}</strong>
  </div>
}

const taskLabels={
  waiting:'等待确认',thinking:'管家处理中',sent:'已发送',review:'请你处理',done:'已有答复',stopped:'已停止',
} satisfies Record<PeerAutonomyItem['state'],string>

export function PeerProgress({task,busy,run,viewNext}:{task:PeerAutonomyItem;busy:boolean;run:Run;viewNext?:()=>void}){
  const label=task.state==='done'&&task.nextId?'追问已答复':taskLabels[task.state]
  const stopId=task.stopId
  return <div className={'pa-progress '+task.state}>
    <span><b>{label}</b> · {task.detail}</span>
    {viewNext&&<button type="button" className="text-button" onClick={viewNext}>查看追问</button>}
    {stopId&&<button type="button" className="text-button" disabled={busy}
      onClick={()=>void run({op:'stopAutonomy',id:stopId})}>停止处理本条</button>}
    {task.state==='waiting'&&!task.nextId&&<button type="button" className="text-button" disabled={busy}
      onClick={()=>void run({op:'stopFollowUp',id:task.id})}>取消自动追问</button>}
  </div>
}

// Offline, only expose local controls. Do not infer the current wording
// or status of any remote ticket from the last successful sync.
export function OfflineAutonomy({data,busy,run}:{data:PeerAutonomy;busy:boolean;run:Run}){
  const plans=data.items.filter(t=>t.state==='waiting'&&!t.nextId)
  const singles=data.items.filter(t=>t.stopId)
  if(!data.grants.length&&!plans.length&&!singles.length)return null
  return <section className="ho-preview">
    <b>本机协作授权</b>
    {data.grants.map(g=><div key={g.id} className="ho-line">
      <small>{g.from} · {time(g.expires)} 到期</small>
      <button className="text-button ho-danger" type="button" disabled={busy} onClick={()=>void run({op:'stopAutonomy',id:g.id})}>撤销授权</button>
    </div>)}
    {singles.map(t=><div key={t.id} className="ho-line">
      <small>{t.peer} · {time(t.updated)} · {t.id.slice(0,6)}</small>
      <button className="text-button ho-danger" type="button" disabled={busy} onClick={()=>void run({op:'stopAutonomy',id:t.stopId!})}>停止处理本条</button>
    </div>)}
    {plans.map(t=><div key={t.id} className="ho-line">
      <small>{t.peer} · {time(t.updated)} · {t.id.slice(0,6)}</small>
      <button className="text-button ho-danger" type="button" disabled={busy} onClick={()=>void run({op:'stopFollowUp',id:t.id})}>取消自动追问</button>
    </div>)}
    <small>离线也能停止本机后续处理，已送达的内容无法收回。</small>
  </section>
}

type Settings={
  name:string;self:string;access:Access;tickets:Ticket[];target?:Ticket;run:Run;busy:boolean
}

export function PeerAutonomyDialog({close,choose,...props}:Settings&{close:()=>void;choose?:{names:string[];select:(v:string)=>void}}){
  const {name,self,busy,access,tickets,run}=props
  const tasks=tickets.filter(t=>t.status!=='cancelled'&&t.expires>Date.now()&&access.tasks.has(t.id))
    .sort((a,b)=>b.created-a.created)
  const [problem,setProblem]=useState('')
  const perform:Run=async cmd=>{
    setProblem('')
    const ok=await run(cmd)
    if(!ok)setProblem('操作未确认，请核对当前授权和来信状态后重试。')
    else if(cmd.op==='stopAutonomy'||cmd.op==='autonomy'&&cmd.term==='ticket')close()
    return ok
  }
  return <Overlay title={name?'与 '+name+' 自主协作':'自主协作'} sub={'我的管家 · '+self} close={()=>{if(!busy)close()}}>
    <div className="pa-settings">
      {choose&&<label>联系的管家
        <select value={name} disabled={busy} onChange={e=>{setProblem('');choose.select(e.target.value)}}>
          <option value="">选择一位管家</option>
          {choose.names.map(n=><option key={n} value={n}>{n}</option>)}
        </select>
      </label>}
      {name&&<Grant key={name+'/'+access.grant?.id+'/'+props.target?.id} {...props} run={perform}/>}
      {problem&&<span role="alert">{problem}</span>}
      {!!tasks.length&&<section className="pa-timeline" aria-label="协作进度">
        <h3>协作进度</h3>
        {tasks.map(t=><article key={t.id}>
          <small>{t.from===self?'我发起的':'对方发来的'} · {time(t.created)}</small>
          <div dir="auto">{t.question}</div>
          <PeerProgress task={access.tasks.get(t.id)!} busy={busy} run={perform}/>
        </article>)}
      </section>}
    </div>
  </Overlay>
}

function Grant({name,self,access:{grant,once,full},target,tickets,run,busy}:Settings){
  const [source,select]=useState<PeerSource>('question')
  const [term,setTerm]=useState<PeerTerm>(target?'ticket':'shift')
  const single=term==='ticket'
  const window=peerWindows[term]
  const refillNotice='额度恢复后，管家会自动补处理尚未过期的待答来信。你可以先手动答复或撤销授权。'
  const conditions=single?'仅处理这条来信，其他来信不受影响。授权最长 8 小时，来信到期即失效。':
    window.label+'内'+(term==='shift'?'':'每 24 小时')+'最多 '+window.limit+' 次，直接转给你的来信不计次。'
  const [preview,review]=useState<Extract<PeerAutonomyCommand,{op:'autonomy'}>>()
  const proposed={op:'autonomy' as const,from:name,source,term,...(target?{id:target.id}:{})}
  function confirm(){
    if(!preview&&!single||busy)return
    // Start the selected window at confirmation and reuse this ID on retry.
    const cmd=preview?.attempt?preview:{...proposed,attempt:{id:crypto.randomUUID(),issuedAt:Date.now()}}
    review(cmd)
    void run(cmd)
  }
  const available=target&&tickets.some(t=>t.from===name&&t.to===self&&t.id===target.id&&
    t.created===target.created&&t.question===target.question&&t.status==='pending'&&t.expires>Date.now())
  if(grant)return <>
    <div className="pa-grant" role="status">
      <b><ShieldCheck size={17}/>{grant.remaining?'已开启自动答复':grant.refillAt?'自动答复等待额度恢复':'次数已用完，请亲自答复新消息'}</b>
      <div>{scopes[grant.source]}。{grant.source!=='question'&&'进度问题不明确时，管家会先问清统计范围。'}</div>
      <small>{grant.term&&grant.term!=='shift'?'每 24 小时最多 '+peerWindows[grant.term].limit+' 次 · ':''}剩余 {grant.remaining} 次 · {time(grant.expires)} 到期</small>
      {grant.refillAt&&<small>{time(grant.refillAt)} 起恢复。{refillNotice}</small>}
    </div>
    <div className="actions-row end">
      <small>撤销无法收回已发出的答复。</small>
      <button className="btn pa-revoke" type="button" disabled={busy}
        onClick={()=>void run({op:'stopAutonomy',id:grant.id})}>撤销授权</button>
    </div>
  </>
  if(once)return <p>{once.label}。对 {name} 的一次性授权将于 {time(once.expires)} 到期。要开启自主协作，请先在「小组管家」撤销原授权。</p>
  if(full&&!target)return <p>已有 8 位联系人开启自主协作。请先在「小组管家」撤销一项授权。</p>
  if(target&&!available)return <p role="status">这条来信已变化，未新增授权。请返回核对。</p>
  return <>
    {preview?<div className="pa-grant">
      <b><ShieldCheck size={17}/>确认 {self} 可直接回复 {name}</b>
      <div>{scopes[source]}。{source!=='question'&&'进度问题不明确时，管家会先问清统计范围。'}</div>
      <small>{!single&&(target?'包含下面这条来信及后续新消息 · ':'仅处理授权后收到的新消息 · ')}{conditions}</small>
      {target&&<blockquote dir="auto">{target.question}</blockquote>}
    </div>:<>
      {target?<div className="pa-grant"><b>让 {self} 直接回复 {name} 的这条来信</b>
        <blockquote dir="auto">{target.question}</blockquote>
      </div>:<p>让你的管家 {self} 自动回复 {name} 的新消息。想让对方的管家答复你，需要对方也开启授权。</p>}
      <label>允许自动答复的范围
        <select aria-label="允许自动答复的范围" value={source} disabled={busy} onChange={e=>select(e.target.value as PeerSource)}>
          {Object.entries(scopes).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label>授权时长
        <select aria-label="授权时长" value={term} disabled={busy} onChange={e=>setTerm(e.target.value as PeerTerm)}>
          {peerTerms.filter(key=>key!=='ticket'||target).map(key=><option key={key} value={key} disabled={full&&key!=='ticket'}>
            {target&&key!=='ticket'?'本条及未来 ':''}{peerWindows[key].label}</option>)}
        </select>
      </label>
      <small><Clock3 size={14}/>{conditions}请保持本机 Nexus 运行。</small>
    </>}
    {!single&&term!=='shift'&&<small>{refillNotice}</small>}
    <small>{source==='question'?'本机按规则回复，不调用模型。':
      '查统计时，将问题和'+disclosures[source]+'交给 Codex 复核，消耗本机账号额度。仅回传'+answerCounts[source]+'。'}
      委托和其他请求由你处理。中继管理员可读，消息最多保留 24 小时。</small>
    <div className="actions-row end">
      {preview?<><button key="edit" className="btn" type="button" disabled={busy} onClick={()=>review(undefined)}>返回修改</button>
        <button className="btn primary" type="button" disabled={busy} onClick={confirm}>确认授权</button></>:
        single?<button key="single" className="btn primary" type="button" disabled={busy} onClick={confirm}>
          <Bot size={16}/>确认管家回复本条</button>:
        <button key="preview" className="btn primary" type="button" disabled={busy} onClick={()=>review(proposed)}><Bot size={16}/>预览授权</button>}
    </div>
  </>
}
