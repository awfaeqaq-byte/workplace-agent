import { useRef, useState } from 'react'
import { ArrowRight, BadgeCheck, CalendarClock, Check, Clock3, Download, FileCheck2,
  FilePenLine, FileText, Globe2, History, Inbox, Laptop, LockKeyhole, MonitorPause,
  SearchCheck, ShieldCheck, SquareArrowOutUpRight, UserRound, X } from 'lucide-react'
import type { FlowProps } from '../../shared/flows.ts'
import type { BidDesk, State } from '../../server/flows/bid.ts'
import { Journey } from './Oa.tsx'
import {NexusSelect,NexusOption} from '../NexusSelect.tsx'

import './oa-bid.css'

type Bid = Extract<BidDesk, {surface: 'desk'}>
type Execute = (op: string, extra?: Record<string, unknown>) => Promise<void>
type ButtonAction = [string, string, string, number]

const flow: Record<State['phase'], ButtonAction> = {
  lead: ['register','核对回执与归属','邮件只是线索。核实本人投标后，再回查历史公告与新增更正。',0],
  watch: ['friday','推进至周五','投标文件已收。首次回查未找到匹配的正式结果。',1],
  candidate: ['formal','再查正式公告','目前只见候选公示，等待下一工作日重新核对。',2],
  draft: ['submit','送审确认函','已核对中标单位和标段。请检查私有草稿，再送审批员确认。',3],
  submitted: ['approve','核准材料','审批员仅确认当前版本的内容。代交另需本人授权。',3],
  approved: ['authorize','授权本次代交','确认在采购平台办理本次回函。授权仅对当前文件版本有效。',3],
  authorized: ['queue','登记待发动作','保存唯一动作编号和待发记录。此步尚未调用平台。',3],
  queued: ['dispatch','模拟投递并超时','投递前再次核对版本、许可和控制编号。演示不会连接真实平台。',4],
  unknown: ['reconcile','核对匹配回执','结果待核实。按原动作编号查收件记录，暂不重发。',4],
  manual: ['reconcile','核对匹配回执','已停止自动处理，等待经办人核实。',4],
  closed: ['','', '已保存匹配的回函成功记录，待办已关闭。',4],
  stopped: ['','', '委托已停止。',0],
}

const controlLabel = { bot: '管家操作中', user: '林岚接管中', check: '等待复核', sleep: '会话已回收' }
const controlNote = {
  bot: '林岚可随时接手，接手后所有旧点击都会失效。',
  user: '自动输入暂停，断线后也不会自动交还。',
  check: '重新验证登录身份、所处页面与办理记录。',
  sleep: '业务进度已保存。恢复后需重新核对登录身份。',
}
const clock = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', weekday:'short',
  hour:'2-digit', minute:'2-digit',hourCycle:'h23'})
const time = (stamp: string) => clock.format(new Date(stamp))
const date = (stamp: string) => new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'}).format(new Date(stamp))
const fixtures = [
  ['wrongLot','01 标段'], ['wrongVersion','文件版本不同'], ['wrongAction','请求编号不同'],
  ['wrongProject','项目不同'], ['wrongCompany','企业不同'], ['email','邮件回复'], ['bidReceipt','最初投标回执'],
  ['unknown','查不到记录'], ['absent','确认未收，支持防重'], ['unsupported','确认未收，不支持防重'],
]
function docText(d: Bid) {
  return ['中标确认函 · v' + d.version, '项目 ' + d.project + ' · ' + d.lot + ' 标段', '', d.draftBody, '', d.company].join('\n')
}

function Material({d, run, busy}: {d: Bid; run: Execute; busy: boolean}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [value, setValue] = useState(d.draftBody)
  const editable = ['draft','submitted','approved','authorized','queued'].includes(d.phase)
    && !(d.action?.status === 'queued' && d.action.attempts > 0)
  const change = () => {
    setValue(d.draftBody)
    dialog.current?.showModal()
  }
  return <div className="ob-doc">
    <div className="ob-head"><span className="ob-icon"><FileCheck2 size={18}/></span>
      <div className="ob-flex"><strong>中标确认函 · v{d.version}</strong>
        <p className="ob-muted">{d.project} · {d.lot} 标段</p></div>
      {editable && <button className="ob-link" onClick={change} disabled={busy}><FilePenLine size={15}/>修订</button>}
      <a className="ob-link" href={'data:text/plain;charset=utf-8,' + encodeURIComponent(docText(d))}
        download={d.project + '-' + d.lot + '-确认函-v' + d.version + '.txt'}><Download size={15}/>下载</a>
    </div>
    <p className="ob-letter">{d.draftBody}</p><p className="ob-company">{d.company}</p>
    <dialog ref={dialog} aria-label="修订确认函" className="ob-dialog">
      <form onSubmit={async e => {
        e.preventDefault()
        await run('edit',{draftBody:value.trim()})
        dialog.current?.close()
      }}>
        <div className="ob-head"><h3>修订确认函</h3><button className="ob-link" aria-label="关闭"
          type="button" onClick={() => dialog.current?.close()}><X size={19}/></button></div>
        <p className="ob-body">{d.project} · {d.lot} 标段　{d.company}</p>
        <textarea aria-label="确认函正文" maxLength={1200} rows={6}
          value={value} onChange={e=>setValue(e.target.value)}/>
        <p className="ob-muted">新版本需重新送审、授权。上一版的待发请求会被取消。</p>
        <div className="ob-actions">
          <button type="button" className="btn ghost" onClick={() => dialog.current?.close()}>取消</button>
          <button disabled={busy || !value.trim() || value.trim() === d.draftBody}
            className="btn primary" type="submit">保存 v{d.version + 1}</button>
        </div>
      </form>
    </dialog>
  </div>
}

function Enclosures({d, busy, run}: {d: Bid; busy:boolean; run: Execute}) {
  return <section className="panel ob-pane">
    <div className="ob-head"><h3><Inbox size={17}/>林岚的材料</h3>
      <span className="ob-muted">仅本工作区可见</span></div>
    {!d.version && <div className="ob-mail">
      <div className="ob-head"><span className="ob-icon"><UserRound size={18}/></span>
        <div><strong>林岚</strong> <span className="ob-muted">已发送</span></div>
        <span className="ob-muted">周三 16:40</span></div>
      <p className="ob-body">项目 {d.project} · {d.lot} 标段，预计周五出结果。</p>
      <div className="ob-attachment"><FileText size={16}/>投标回执.pdf
        <span>{d.phase === 'lead' ? '待核对' : '投标文件已接收'}</span></div>
    </div>}
    {d.version > 0 && <Material key={d.version + '-' + d.demo + '-' + d.draftBody} d={d} busy={busy} run={run}/>}
    <dl className="ob-list">
      <div><dt>项目经办人</dt><dd>{d.phase === 'lead' ? '待核实' : '林岚 · CRM 已核对'}</dd></div>
      {d.phase !== 'lead' && <div><dt>投标单位</dt><dd>{d.company}</dd></div>}
      <div><dt>正式结果</dt><dd>{d.version ? '中标 · 正式公告第 2 页' : d.phase === 'candidate' ? '仅候选公示' : '尚未确认'}</dd></div>
      {d.version > 0 && <>
        <div><dt>材料批准</dt><dd>{d.approved ? '审批员已核准 v' + d.version : '待核准'}</dd></div>
        <div><dt>代交授权</dt><dd>{d.receipt ? (d.receipt.actionId.startsWith('MANUAL') ? '本人已办理' : '已使用') :
          d.authorized ? d.action?.attempts && d.action.status === 'unknown' ? '已绑定 ' + d.action.actionId :
            '仅限 v' + d.version + ' 一次' : '未持有'}</dd></div>
      </>}
    </dl>
    {d.action && <div className="ob-actionbox">
      <div className="ob-head"><strong>事务发件箱</strong><span>{d.action.actionId}</span></div>
      <div className="ob-row"><span>{d.action.platform} · v{d.action.version}</span>
        <strong>{{queued:'待投递', unknown:'结果待核实', manual:'人工核实', accepted:'已受理',cancelled:'已取消'}[d.action.status]}</strong></div>
      <p className="ob-muted">模拟投递 {d.action.attempts} 次　对账 {d.action.checks} 次</p>
      {d.outbox.length > 1 && <details><summary>查看原版本</summary>
        {d.outbox.slice(0,-1).map(row=><p key={row.actionId}>{row.actionId} · v{row.version} · 已取消</p>)}</details>}
    </div>}
    {d.receipt && <div className="ob-receipt">
      <div className="ob-head"><BadgeCheck size={20}/><strong>回函成功回执</strong><span>{d.receipt.actionId}</span></div>
      <p>{d.receipt.company} · {d.receipt.project} · {d.receipt.lot} 标段 · v{d.receipt.version}</p>
      <p>{d.receipt.platform}受理于 {date(d.receipt.at)} {time(d.receipt.at)}</p>
    </div>}
    <details className="ob-sources">
      <summary><Globe2 size={14}/>公告回查记录 · {d.readCount} 次读取</summary>
      {d.sources.length === 0 && <p>先核实投标依据和负责人，暂未发起查询。</p>}
      {d.cursor > 0 && <p>公告游标 {d.cursor} · 仅查询公开项目号与标段</p>}
      {d.sources.map(row=><p key={row.id}>{row.id} v{row.version} · {row.lot} 标段 · {row.kind === 'candidate'
        ? '候选公示' : '正式结果'}{row.lot !== d.lot ? '（已排除）':''}<br/>
        发布 {time(row.published)}　发现 {time(row.found)}</p>)}
    </details>
  </section>
}

function ControlPanel({d, run, busy}: {d:Bid; run: Execute; busy:boolean}) {
  if (d.phase === 'closed') return null
  const act = (op: string, label: string, extra?: Record<string, unknown>) =>
    <button className="btn ob-small" disabled={busy} onClick={()=>run(op, extra)}>{label}</button>
  const userCanSubmit = d.control === 'user' &&
    ['approved','authorized','queued'].includes(d.phase) && !(d.action?.status === 'queued' && d.action.attempts > 0)
  return <section className="panel ob-pane ob-ctrl">
    <div className="ob-head"><h3><Laptop size={17}/>云桌面模拟</h3>
      <span className="ob-muted">控制编号 {d.controlEpoch}</span></div>
    <div className="ob-ctrl-content">
      <strong>{controlLabel[d.control]}</strong>
      <p className="ob-body">{controlNote[d.control]}</p>
      <div className="ob-actions">
        {d.control === 'bot' && <>{act('takeover','员工接手')}{act('sleep','回收会话')}</>}
        {d.control === 'user' && <>{act('return','交还管家')}{act('differentAccount','换账号后交还')}{userCanSubmit &&
          act('selfSubmit','本人模拟办理')}</>}
        {d.control === 'sleep' && act('resume','重开工作台')}
        {d.control === 'check' && act('verify','重新登录并核验')}
      </div>
    </div>
    {d.demo && d.controlEpoch > 1 && <button className="ob-link" disabled={busy}
      onClick={()=>run('oldClick',{controlEpoch:d.controlEpoch-1})}>
      <MonitorPause size={14}/>测试旧点击 · 已拦截 {d.blocked} 次</button>}
  </section>
}

function ReplayControls({d,run,busy}:{d:Bid;run:Execute;busy:boolean}) {
  const [outcome,setOutcome]=useState('wrongLot')
  const canCheck = d.phase === 'unknown' || (d.phase === 'manual' && d.action?.status === 'manual')
  const early = d.phase === 'lead'
  const btn = (op:string,label:string, extra?:Record<string,unknown>, disabled=false) =>
    <button className="ob-link" disabled={busy || disabled} onClick={()=>run(op,extra)}>{label}</button>
  return <>
    {early && <>
      {btn('verbal','仅有口述')}{btn('other','同事负责')}</>}
    {['lead','watch'].includes(d.phase) && btn('calendar', d.holiday ? '恢复周一办公' : '设周一放假')}
    {['watch','candidate'].includes(d.phase) && btn('error','模拟平台出错（' + d.errors + '/3）',{},d.control !== 'bot')}
    {canCheck && <><NexusSelect aria-label="模拟回执" value={outcome} onChange={e=>setOutcome(e.target.value)}>
      {fixtures.map(([value,label])=><NexusOption value={value} key={value}>{label}</NexusOption>)}
    </NexusSelect>{btn('reconcile','按此结果对账',{outcome},d.control !== 'bot')}</>}
    {d.version > 0 && !['manual','closed'].includes(d.phase) && btn('expire','推进到回函截止')}
  </>
}

export default function Bid({data:d, send, busy, switchActor}: FlowProps<BidDesk>) {
  if (d.surface === 'stopped') return <div className="ob-wrap"><section className="panel ob-status">
    <LockKeyhole size={25}/><h3>{d.status}</h3><p>委托已经撤销。历史材料已隔离，不再投递或提醒。</p>
  </section></div>
  if (d.surface === 'approval') return <div className="ob-wrap"><section className="panel ob-pane">
    <div className="ob-head"><h3><FileCheck2 size={18}/>确认函 v{d.version}</h3><span>{d.project} · {d.lot} 标段</span></div>
    <p className="ob-letter">{d.draftBody}</p><p className="ob-company">{d.company}</p>
    <div className="ob-cta">
      <span>{d.approved ? '本版本已核准。' : '只核准本版本的内容。代交仍需林岚授权。'}</span>
      {d.approved ? <button className="btn primary" disabled={busy} onClick={()=>switchActor('lin')}>返回林岚的工作区</button>
      : <button className="btn primary" disabled={busy} onClick={()=>send({type:'approve',version:d.version,
        expectedRevision:d.revision})}>核准材料<Check size={15}/></button>}
    </div>
  </section></div>

  const [op, label, guide, index] = flow[d.phase]
  const isWaiting = ['register','friday','formal','dispatch','reconcile'].includes(op) && d.control !== 'bot'
  const closed = d.phase === 'closed'
  const due = d.nextReviewAt ?? d.responseDueAt
  const canProceed = op && (d.phase !== 'manual' || d.action?.status === 'manual')
  const run: Execute = (type, extra = {}) => send({type, expectedRevision:d.revision, controlEpoch:d.controlEpoch,
    ...(d.version ? {version:d.version}:{}), ...extra})
  const last = d.log.at(-1)!
  return <div className="ob-wrap">
    <section className="panel ob-hero">
      <div className="ob-heading">
        <span className="ob-icon ob-lg"><FileCheck2 size={23}/></span>
        <div className="ob-flex"><div className="ob-meta">个人管家　/　{date(d.now)} {time(d.now)}</div>
          <h2>{d.project} · {d.lot} 标段{d.version ? '回函' : '结果跟进'}</h2></div>
        <span className={'ob-pill' + (closed ? ' is-ok' : '')}>{closed ? <BadgeCheck size={15}/> : <Clock3 size={14}/>}{d.status}</span>
      </div>
      <Journey at={index} done={closed} labels={['登记投标','回查公告','核实结果','审批授权','核对回执']}/>
      <div className="ob-cta">
        <div className="ob-flex" aria-live="polite">
          <strong>{due ? <><CalendarClock size={15}/>{d.nextReviewAt ? '下次复查' : '回函截止'}　{date(due)} {time(due)}</> : last.label}</strong>
          <p>{isWaiting ? '自动操作已暂停。请先在云桌面交还控制权并完成身份核验。' : guide}</p>
        </div>
        {canProceed && (op === 'approve' && !d.demo ?
          <button className="btn primary" disabled={busy} onClick={()=>switchActor('approver')}>
            切换至审批员<SquareArrowOutUpRight size={15}/></button> :
          <button className="btn primary" disabled={busy || isWaiting}
            onClick={()=>run(op,op === 'reconcile' ? {outcome:'match'} : {})}>
            {label}{op === 'reconcile' ? <SearchCheck size={16}/> : <ArrowRight size={16}/>}</button>)}
      </div>
      {!closed&&<div className="ob-alts">
        {d.phase==='lead'&&<button className="ob-link" disabled={busy||d.dismissed}
          onClick={()=>run('dismiss')}>{d.dismissed?'已忽略本次推断':'只是参考'}</button>}
        {d.demo&&<ReplayControls d={d} busy={busy} run={run}/>}
        <details>
          <summary>撤销委托</summary>
          <p>停止后不再跟踪或投递，旧回调不会重启委托。</p>
          <button className="ob-link" disabled={busy} onClick={()=>run('stop')}>确认停止跟踪</button>
        </details>
      </div>}
    </section>
    <div className="ob-layout ob-bid">
      <div className="ob-main">
        <Enclosures d={d} run={run} busy={busy}/>
        <ControlPanel d={d} run={run} busy={busy}/>
      </div>
      <section className="panel ob-history">
        <h3><History size={17}/>办理记录</h3>
        <ol aria-live="polite">{d.log.slice().reverse().map((entry,i)=>
          <li key={d.revision + '-' + i}><span>{time(entry.time)}</span>
            <div><strong>{entry.label}</strong><p>{entry.detail}</p></div></li>)}</ol>
        <div className="ob-foot"><ShieldCheck size={14}/>合成公告与回执 · 未连接外部平台</div>
      </section>
    </div>
  </div>
}
