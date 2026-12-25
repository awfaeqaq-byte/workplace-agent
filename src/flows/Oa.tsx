import { ArrowLeftRight, ArrowRight, BadgeCheck, Building2, Check, ChevronRight, CircleDashed,
  Clock3, Eye, FastForward, FileCheck2, Files, History, Inbox, Landmark, LockKeyhole,
  Send, ShieldCheck, UserRound, UsersRound, type LucideIcon } from 'lucide-react'
import type { FlowProps } from '../../shared/flows.ts'
import type { OaDesk, State } from '../../server/flows/oa.ts'
import './oa-bid.css'

type FullDesk = Exclude<OaDesk, { surface: 'status' }>
type Card = OaDesk['card']
type Phase = State['phase']

export function Journey({ labels, at, done }: { labels: string[]; at: number; done?: boolean }) {
  return <ol className="ob-rail" aria-label="办理进度">
    {labels.map((label, i) => <li key={label} className={done || at > i ? 'is-done' : at === i ? 'is-now' : ''}
      aria-current={!done && i === at ? 'step' : undefined}>
      <span>{done || at > i ? <Check size={13} strokeWidth={3} /> : i + 1}</span>
      <b>{label}</b>
    </li>)}
  </ol>
}

const notes: Record<Phase, string> = {
  empty: '从销售系统接入一份申请，跟踪财务核查、审批和责任移交。',
  opened: '销售只向财务分享客户编号、申请期限和核查目的。客户原信留在销售部。',
  consulting: '财务可以提出初步看法，进一步核查还需销售发起委托。',
  advised: '征询已答复。发起正式委托后，财务可按自己的权限核查。',
  delegated: '财务接手核查，林岚继续跟进客户。',
  checking: '财务按回款记录复核建议。台账仅对财务可见。',
  checked: '财务已完成核查。审批员将单独决定原申请能否通过。',
  approved: '原申请已获批，客户仍由林岚负责。对外承诺需另行办理。',
  moving: '等待主管确认。原经办人继续负责客户跟进。',
  confirmed: '主管已确认，陈远还未接收。此时客户来电仍由林岚跟进。',
  transferred: '陈远已接收客户。私人笔记、登录凭据和代发权限未移交。',
  supplement: '财务要求补充合同版本。沿用此单补料，客户申请的版本保持不变。',
  manual: '同一份材料因相同缺口再次退回，暂停自动转派，交经办人核实。',
  rejected: '财务已拒绝本次核查，未变更客户账期，也未发送任何邮件。',
}
const phases: Record<Phase, number> = {
  empty: 0, opened: 1, consulting: 1, advised: 2, delegated: 2, checking: 2,
  supplement: 2, manual: 2, rejected: 2, checked: 3, approved: 4, moving: 4, confirmed: 4, transferred: 4,
}
function Rows({ card }: { card: NonNullable<Card> }) {
  return <dl className="ob-list">
    {card.customerId && <div><dt>客户编号</dt><dd>{card.customerId}</dd></div>}
    {card.owner && <div><dt>客户跟进</dt><dd>{card.owner}</dd></div>}
    {card.purpose && <div><dt>委托范围</dt><dd>{card.purpose}</dd></div>}
    {card.requestedDays && <div><dt>原申请</dt><dd>{card.requestedDays} 天</dd></div>}
    {card.adviceDays && <div><dt>{card.status === '已核查' ? '财务意见' : '财务建议'}</dt>
      <dd className="ob-accent">{card.adviceDays} 天</dd></div>}
    {card.approvedDays && <div><dt>审批结果</dt><dd>{card.approvedDays} 天 · 材料 v{card.approvedRevision}</dd></div>}
  </dl>
}

function DeskPane({ card, isFinance = false, empty = false, title, caption, Icon, onView, busy }: {
  card: Card; isFinance?: boolean; empty?: boolean; title: string; caption: string; Icon: LucideIcon
  onView?: () => void; busy: boolean
}) {
  return <section className={'panel ob-pane' + (isFinance ? ' ob-fin' : '')}>
    <div className="ob-head">
      <span className="ob-icon"><Icon size={19} /></span>
      <div><h3>{title}</h3><span className="ob-muted">{caption}</span></div>
      {!!card && onView && <button className="ob-link" onClick={onView} disabled={busy}>
        <Eye size={14} />切换视角</button>}
    </div>
    {empty ? <div className="ob-blank"><Inbox size={24} />
      {isFinance ? '等待销售发来征询' : '尚未接入客户申请'}</div>
      : !card ? <div className="ob-blank"><LockKeyhole size={23} />无可显示记录 · 404</div>
      : !card.caseId ? <div className="ob-blank"><ShieldCheck size={24} /><strong>{card.status}</strong>
        <span>仅返回办理状态</span></div>
      : <>
        <div className="ob-label"><strong>{card.caseId}</strong><span>{card.status}</span></div>
        <Rows card={card} />
        {card.ledger && <div className="ob-ledger">
          <span>近三笔回款周期</span>
          <div>{card.ledger.map((days,i) => <div key={i}>
            <span>{7 + i} 月</span><i><b style={{width: Math.min(100, days * 100 / 60) + '%'}} /></i>
            <strong>{days} 天</strong></div>)}</div>
        </div>}
        <div className="ob-foot"><LockKeyhole size={13} />
          {isFinance ? '原始台账和测算底稿仅在财务部可见' : '客户原信留在本部 · 未对外承诺'}</div>
      </>}
  </section>
}

function DirectorSettings({ data: d, busy, send }: FlowProps<Extract<OaDesk, {surface: 'director'}>>) {
  const afterCheck = ['checked', 'approved', 'moving', 'confirmed', 'transferred'].includes(d.phase)
  return <section className="panel ob-settings">
    <h3><ShieldCheck size={17}/>演示条件</h3>
    <div className="ob-row">
      <span>财务办理方式</span>
      <div className="ob-tabs">
        {([['assisted', '管家协助'], ['human', '人工办理']] as const).map(([value, label]) =>
          <button key={value} disabled={busy || afterCheck} aria-pressed={d.mode === value}
            onClick={() => send({type:'mode', mode:value})}>{label}</button>)}
      </div>
    </div>
    {d.phase !== 'transferred' && <div className="ob-row">
      <span>林岚查看权限</span>
      <div className="ob-tabs">
        {([['full','含意见'], ['status','仅状态'], ['revoked','撤权']] as const).map(([value, label]) =>
          <button key={value} disabled={busy || !d.card} aria-pressed={d.disclosure === value}
            onClick={() => send({type:'disclosure', level:value})}>{label}</button>)}
      </div>
    </div>}
    <p className="ob-muted">{!d.card ? '接入后可调整查看权限。' :
      d.phase === 'transferred' ? '陈远按自己的权限接收，林岚已退出原工单。' :
      d.disclosure === 'full' ? '双屏用于对照。切换到本人视角，只会收到获准字段。' :
      d.disclosure === 'status' ? '销售视图仅显示状态，当前无法办理。' :
      '重新读取时，林岚的查看结果与无此单相同。'}</p>
  </section>
}

function CaseHeader({ data: d, busy, send }: FlowProps<FullDesk>) {
  const { card, phase, actions } = d
  const primary = actions[0]
  const rev = card?.caseRevision ?? 0
  const main = phase === 'transferred'
  const handle = (op: string) => send({type:'step', op, key: 'desk-' + rev + '-' + op,
    expectedRevision: rev, artifactRevision: card?.artifactRevision})
  return <section className="panel ob-hero">
    <div className="ob-heading">
      <span className="ob-icon ob-lg"><Files size={23}/></span>
      <div className="ob-flex"><div className="ob-meta">{card ? card.caseId + '  /  ' + card.customerId : '销售部  /  财务部'}</div>
        <h2>{card ? '客户申请 ' + card.requestedDays + ' 天账期' : '客户账期申请'}</h2></div>
      <span className={'ob-pill' + (main ? ' is-ok' : '')}>
        {main ? <BadgeCheck size={15}/> : <Clock3 size={14}/>}{card?.status || '待接入'}</span>
    </div>
    <Journey labels={['接入申请','征询意见','委托核查','审批原件','移交责任']} at={phases[phase]} done={main}/>
    <div className="ob-cta">
      <div className="ob-flex" aria-live="polite">
        <strong>{phase === 'empty' ? '接入销售系统' : d.nextBy ? '待' + d.nextBy + '办理' : card?.status}</strong>
        <p>{primary && !primary.enabled ? '此步骤需要林岚具备办理权限，请先恢复她的查看范围。' : notes[phase]}</p>
      </div>
      <div className="ob-actions">
        {d.surface === 'director' && d.canCheck &&
          <button disabled={busy} className="btn ghost ob-small" onClick={() => send({type:'toCheck',expectedRevision:rev})}>
            <FastForward size={15}/>直达核查结果</button>}
        {phase === 'empty' && <button className="btn primary" disabled={busy} onClick={() => send({type:'create'})}>
          接入申请<ArrowRight size={16}/></button>}
        {primary && <button disabled={busy || !primary.enabled} className="btn primary" onClick={() => handle(primary.op)}>
          {primary.label}<ArrowRight size={16}/></button>}
      </div>
    </div>
    {actions.length > 1 && <div className="ob-alts">财务也可以
      {actions.slice(1).map(action => <button key={action.op} className="ob-link" disabled={busy || !action.enabled}
        onClick={() => handle(action.op)}>{action.label}<ChevronRight size={13}/></button>)}
    </div>}
  </section>
}

export default function Oa(props: FlowProps<OaDesk>) {
  const {data:d, actor, busy, switchActor} = props
  if (d.surface === 'status') return <div className="ob-wrap">
    <section className="panel ob-status">
      <ShieldCheck size={28} /><h3>{d.card?.status}</h3>
      <p>当前仅可查看办理状态。</p>
    </section>
  </div>
  const director = d.surface === 'director'
  const switched = () => switchActor('director')
  const titles: Record<string, [string, string, LucideIcon]> = {
    finance: ['财务工作区', d.card?.mode === 'human' ? '财务员工办理' : '财务经办人', Landmark],
    approver: ['审批工作区','账期审批员',FileCheck2],
    zhou: ['主管工作区','周昕',UsersRound], chen: ['销售工作区','陈远',Building2],
    lin: ['销售工作区','林岚',Building2],
  }
  const [title, caption, Icon] = titles[actor] ?? titles.lin
  return <div className="ob-wrap">
    <CaseHeader {...props} data={d}/>
    {director ? <div className="ob-layout">
      <div className="ob-main">
        <div className="ob-dual">
          <DeskPane title="销售工作区" caption={d.phase === 'transferred' ? '陈远 · 新经办人' : '林岚 · 客户经办人'}
            card={d.sales} Icon={Building2} empty={!d.card} busy={busy}
            onView={() => switchActor(d.phase === 'transferred' ? 'chen' : 'lin')}/>
          <div className="ob-bridge" aria-hidden="true"><ArrowLeftRight size={17}/></div>
          <DeskPane title="财务工作区" caption={d.mode === 'human' ? '财务员工办理' : '财务管家协助'}
            card={d.finance} Icon={Landmark} empty={!d.finance} busy={busy} isFinance onView={() => switchActor('finance')}/>
        </div>
        <DirectorSettings {...props} data={d}/>
      </div>
      <section className="panel ob-history">
        <h3><History size={17}/>工单修订记录</h3>
        {d.card && <div className="ob-revs">
          <div><span>工单修订</span><strong>r{d.card.caseRevision}</strong></div>
          <div><span>申请材料</span><strong>v{d.card.artifactRevision}</strong></div>
        </div>}
        <ol>{d.history.slice().reverse().map(entry =>
          <li key={entry.rev}><span>r{entry.rev}</span><div><strong>{entry.title}</strong>
            <p>{entry.by}</p></div></li>)}</ol>
        {!d.card && <div className="ob-blank"><CircleDashed size={24}/>接单后开始记录</div>}
        {!!d.settings.length && <details><summary>查看权限与办理方式变更</summary>
          {d.settings.slice().reverse().map((row,i) => <p key={i}>r{row.at} · {row.text}</p>)}</details>}
      </section>
    </div> : <div className="ob-single">
      <DeskPane title={title} caption={caption} Icon={Icon} isFinance={actor === 'finance'} card={d.card}
        empty={!d.card} busy={busy}/>
      <section className="panel ob-pane">
        <h3><UserRound size={17}/>当前职责</h3>
        {d.card && <div className="ob-revs"><div><span>工单修订</span><strong>r{d.card.caseRevision}</strong></div>
          <div><span>材料版本</span><strong>v{d.card.artifactRevision}</strong></div></div>}
        <p className="ob-body">{d.actions.length || !d.card ? '请在上方核对并办理本步骤。'
          : d.nextBy ? '当前等待' + d.nextBy + '办理。' : '当前没有待处理的步骤。'}</p>
        <button className="ob-link" disabled={busy} onClick={switched}><Send size={14}/>返回演示员视角</button>
      </section>
    </div>}
  </div>
}
