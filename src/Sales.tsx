import {useEffect,useState} from 'react'
import {
  ArrowRight,ArrowUpRight,Building2, Check,ChevronDown, ChevronRight, CircleAlert, CircleCheck,
  CircleDashed, Clock3, Copy, FileSearch, FileText, Globe2,
  ListFilter, LoaderCircle, LockKeyhole, Mail, MailCheck, MessagesSquare, Pause, Play, RotateCcw, Save, Settings2, ShieldCheck, SlidersHorizontal
} from 'lucide-react'
import { T,clock,defaultSettings,scenarios,stateLabels,type Scenario,type Settings,type Evidence,type SalesView } from '../shared/sales.ts'
import type {FlowProps} from '../shared/flows.ts'
import {Confirm,Overlay} from './ui.tsx'
import {Ask} from './Ask.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './sales.css'

type Action=FlowProps['send']
type Close=()=>void
type Popup='samples'|'log'|'settings'|'reset'|'watch'|'draft'|'grant'|'stop'|'revoke'|'revise'|'suggestion'|Evidence
const ranks=[['N8','公开公告',Globe2],['C17','客户档案',Building2],['Q17','历史询价',FileText]] as const
function Samples({mode,send,close}:{mode:Scenario;send:Action;close:Close}){
  const [selected,setSelected]=useState(mode),[cfg,setCfg]=useState<Settings>({...defaultSettings})
  const update=(delta:Partial<Settings>)=>setCfg(prev=>({...prev,...delta}))
  return <Overlay title="切换样例" sub="客户跟进 · 对照实验" wide close={close}>
    <p className="hint">从周一的岗位巡检开始，观察一个条件如何改变结果。切换后，本场景会重新开始。</p>
    <div className="sample-list">{(Object.keys(scenarios) as Scenario[]).map(key=>
      <button key={key} aria-pressed={selected===key} onClick={()=>setSelected(key)}>
        <span>{scenarios[key][0]}{selected===key&&<CircleCheck size={16}/>}</span>
        <p>{scenarios[key][1]}</p>
      </button>)}</div>
    {selected==='custom'&&<div className="custom-form">
      <label>客户主体编号<input type="text" placeholder="空白代表缺少标识" value={cfg.subject} maxLength={32} onChange={e=>update({subject:e.target.value.replace(/[^A-Za-z0-9-]/g,'')})}/></label>
      <label>历史询价项目<NexusSelect value={cfg.project} onChange={e=>update({project:e.target.value})}><NexusOption value="L1">一号线</NexusOption><NexusOption value="L2">二号线</NexusOption><NexusOption value="L4">四号线</NexusOption></NexusSelect></label>
      <label>询价品名<NexusSelect value={cfg.product} onChange={e=>update({product:e.target.value})}>{['输送机','订书机','起重机'].map(v=><NexusOption key={v}>{v}</NexusOption>)}</NexusSelect></label>
      <label>物料编码<NexusSelect value={cfg.material} onChange={e=>update({material:e.target.value})}>{['conveyor','stapler','crane'].map(v=><NexusOption key={v}>{v}</NexusOption>)}</NexusSelect></label>
      {([['callback','到期时回调'],['available','有历史询价'],['canDraft','允许私下备稿']] as const).map(([key,title])=>
        <label key={key}><input type="checkbox" checked={cfg[key]} onChange={e=>update({[key]:e.target.checked})}/>{title}</label>)}
    </div>}
    <div className="actions-row end"><button className="btn" onClick={close}>取消</button>
      <button className="btn primary" onClick={()=>{close();void send({op:'reset',scenario:selected,...(selected==='custom'?{config:cfg}:{})})}}>开始演示<ArrowRight size={16}/></button>
    </div>
  </Overlay>
}
function EvidenceDialog({item,close}:{item:Evidence;close:Close}){
  return <Overlay title={item.title} sub={item.source+'  /  '+item.id} close={close}>
    <div className="doc-preview"><div><span>原文摘录</span><code>v{item.version} · L{item.line}</code></div><blockquote>{item.quote}</blockquote></div>
    <dl className="props">
      {([['记录编号',item.id],['可查询时间',clock(item.at)],['企业主体',item.subject||'待补充'],['项目编号',item.project],['物料编码',item.material],['复核结果',item.confirmed?'已核实':'暂不可用']] as const).filter(v=>v[1]).map(([k,v])=>
        <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
    </dl>
    <div className="note">{item.id==='N8'?'公告能证明扩建计划，未列明新采购意向。':item.id==='C17'?'客户档案仅在企业内部查询，未提交至公开检索服务。':item.confirmed?'历史询价只支持询问规格。是否联系客户由林岚决定。':'当前询价未通过产线和物料交叉核验，不能作为备稿依据。'}</div>
  </Overlay>
}
function Watch({v,close}:{v:SalesView;close:Close}) {
  return <Overlay title="公开来源筛选" sub="项目动态 · 首次回看 7 天" close={close}>
    <p className="hint">先按时间与内容识别扩建公告，再在内部核对客户归属。名册和询价不会进入公开检索词。</p>
    <ul className="watch-list">{v.watch.map(n=><li key={n.id}>
      <code>{n.id}</code><span>{n.description}</span><b className={n.decision.startsWith('核对')?'positive':''}>{n.decision}</b>
    </li>)}</ul>
    <div className="note">来源共检查 {v.sourcePolls} 次。重复公告按版本去重，独立的业务复查时间保持有效。</div>
  </Overlay>
}
function Activity({v,close}:{v:SalesView;close:Close}){
  return <Overlay title="运行记录" sub="销售管家 · sales-01" close={close} drawer>
    <div className="audit-stats">{[['调查轮次',v.runs],['工具调用',v.toolCalls],['有效草稿',v.draft?1:0]].map(([k,val])=><div key={k}><small>{k}</small><strong>{val}</strong></div>)}</div>
    <div className="audit-head"><span>{v.capabilities.mode}</span><code>rev {v.rev} / lease {v.epoch}</code></div>
    {v.nextReviewUtc&&<p className="note">下次复查按北京时间 {clock(v.nextReviewAt!)} 执行。<br/><code>{v.nextReviewUtc}</code></p>}
    {v.activity.map(a=><div className="audit-row" key={a.seq}>
      <div className="audit-head"><strong>{a.title}</strong><time>{clock(a.at_min)}</time></div>
      <p>{a.detail}</p>
      {a.extra.triggers&&<div className="triggers">{a.extra.triggers.map(t=><span key={t}>{t}</span>)}</div>}
      {a.extra.tools?.map((t,i)=><div className="tool" key={t.tool+i}><code>{t.tool}</code><span>{t.note}</span></div>)}
      {a.extra.worker&&<small>{a.extra.worker}　·　事项版 {a.extra.revision}　·　领取号 {a.extra.epoch}</small>}
    </div>)}
  </Overlay>
}
// The simulator names each inquiry after the project and the catalog item.
// Do not use the editor's default product to label an already verified draft.
const verifiedInquiry=(v:SalesView)=>v.result.evidence.find(e=>e.confirmed&&e.material&&e.product)
function Editor({v,send,busy,close}:{v:SalesView;send:Action;busy:boolean;close:Close}){
  const d=v.draft!
  const [body,setBody]=useState(d.content),[copy,setCopy]=useState('复制正文')
  const [version,setVersion]=useState(d.version)
  const changed=d.version!==version
  async function save(reviewed:boolean){
    await send({op:'save',id:d.id,version,reviewed,content:body},close)
  }
  return <Overlay title="跟进邮件草稿" sub={'林岚的私有草稿箱 · v'+d.version} close={close} wide>
    <div className="mail-bar"><span><LockKeyhole size={14}/>仅本人可见</span><span>{d.reviewed?'已复核':'待复核'} · 未发送</span></div>
    <label className="draft-edit"><span>主题　关于{verifiedInquiry(v)?.title||'设备'}规格的确认</span>
      <textarea aria-label="草稿正文" value={body} onChange={e=>setBody(e.target.value)} rows={9} maxLength={4000}/>
    </label>
    <div className="mail-id"><code>{d.id}</code><span>{body.length} / 4000</span></div>
    {changed&&<button className="text-button" onClick={()=>{setBody(d.content);setVersion(d.version)}}>草稿已更新，载入最新版本</button>}
    <div className="actions-row mail-actions">
      <button className="btn ghost" onClick={async()=>{try{await navigator.clipboard.writeText(body);setCopy('已复制')}catch{setCopy('请选择正文复制')}}}><Copy size={15}/>{copy}</button>
      <button className="btn" disabled={busy||!body.trim()||changed} onClick={()=>void save(false)}><Save size={15}/>保存修改</button>
      <button className="btn primary" disabled={busy||!body.trim()||changed} onClick={()=>void save(true)}><Check size={16}/>复核并保存</button>
    </div>
    <p className="hint">复核只在本机保存标记，不会代发邮件。</p>
  </Overlay>
}
function Timeline({v,open}:{v:SalesView;open:(p:Popup)=>void}){
  const events=v.activity.slice(0,4).reverse()
  return <section className="panel timebox">
    <div className="sales-section"><h2>跟进时间线</h2><button className="text-button" onClick={()=>open('log')}>运行记录<ChevronRight size={15}/></button></div>
    <ol className="timeline">
      {events.map((a,i)=>
        <li key={a.seq} className={i===events.length-1&&!v.nextReviewAt?'now':''}>
          <i><Check size={11}/></i>
          <div><time>{clock(a.at_min)}</time><b>{a.title}</b>
            {a.kind==='scan'?<p>回看 7 天公开动态，核对本人客户。</p>:<p>{a.detail.split(' 周')[0]}</p>}
            {(a.extra.triggers?.length??0)>1&&<div className="triggers">{a.extra.triggers!.map(x=><span key={x}>{x}</span>)}</div>}
          </div>
        </li>)}
      {v.nextReviewAt!==null&&<li className="next"><i><Clock3 size={13}/></i>
        <div><time>{clock(v.nextReviewAt)}</time><b>已安排{v.status==='retry'?'重试':'复查'}</b>
        <p>{v.at<T.due?'公告未更新也会按时回来核对。':'继续核实缺失的证据。'}</p></div></li>}
    </ol>
  </section>
}
function EvidenceList({v,open}:{v:SalesView;open:(p:Popup)=>void}){
  const evidence=v.result.evidence
  const count=evidence.filter(e=>e.confirmed).length
  return <section className="panel sources">
    <div className="sales-section"><h2>调查依据 <span className="fraction">{count} / 3</span></h2><button className="text-button" onClick={()=>open('watch')}>查看来源<ArrowUpRight size={15}/></button></div>
    <div className="source-rows">{ranks.map(([id,name,Icon])=>{
      const hit=evidence.find(item=>item.id===id)
      const skipped=v.status==='silent'||v.status==='manual'||(id==='Q17'&&v.result.missing==='企业主体编号')
      const text=hit?.title??(id==='Q17'?(skipped?'未读取历史询价':(v.result.missing||'等待核验对应询价')):'等待核对客户归属')
      return <button key={id} className={'source-row '+(!hit?'unsure':'')} disabled={!hit} onClick={()=>hit&&open(hit)}>
        <span className={'data-icon icon-'+id}><Icon size={20}/></span>
        <span className="source-copy"><small>{name}{hit&&<code>{id} · v{hit.version}</code>}</small><strong>{text}</strong></span>
        <span className={'e-state'+(hit?.confirmed?' good':skipped?' gray':'')}>{hit?.confirmed?<CircleCheck size={15}/>:hit?<CircleAlert size={15}/>:<CircleDashed size={15}/>}
          {hit?hit.confirmed?'已核实':!hit.subject?'待补充':'不匹配':skipped?'已跳过':v.status==='retry'?'待重试':'待补充'}</span>
        <ChevronRight className="endicon" size={16}/>
      </button>
    })}</div>
  </section>
}
function Permissions({v,open,send,busy,close}:{v:SalesView;open:(p:Popup)=>void;send:Action;busy:boolean;close:Close}){
  return <Overlay title="管理委托" sub="销售工作区 · 林岚" close={close}>
    <p className="hint">从公开动态中寻找本人客户的扩建线索。确认企业主体、项目和物料后，准备跟进建议。</p>
    <dl className="props">
      <div><dt>客户范围</dt><dd>{v.narrow?'仅二号线':'本人负责的客户'}</dd></div>
      <div><dt>读取公开公告</dt><dd>已授权</dd></div>
      <div><dt>查询本人客户</dt><dd>已授权</dd></div>
      <div><dt>保存私有草稿</dt><dd><button role="switch" aria-checked={v.access.canDraft} aria-label="允许私下备稿" className="toggle" disabled={busy} onClick={()=>void send({op:'draftRight',enabled:!v.access.canDraft})}><i/></button></dd></div>
      <div><dt>联系客户</dt><dd>未授权</dd></div>
    </dl>
    <p className="note">撤销备稿权会隔离已有草稿，仍保留跟进建议。重新打开此权限不会自动生成新稿。</p>
    <div className="admin-buttons">
      {!v.narrow&&<button className="btn" onClick={()=>{close();void send({op:'narrow'})}}>只查二号线</button>}
      <button className="btn" onClick={()=>open('revoke')}>撤回查阅权</button>
      <button className="btn danger" onClick={()=>open('stop')}>停止委托</button>
    </div>
  </Overlay>
}
function ClockPanel({v,send,open,close}:{v:SalesView;send:Action;open:(p:Popup)=>void;close:Close}){
  const run=(op:string)=>{close();void send({op})}
  return <Overlay title="控制模拟时钟" sub={'北京时间 UTC+8 · '+clock(v.at)} close={close}>
    <p className="hint">按不同顺序送入事件。后台合并同一事项的触发原因，并检查当前委托和版本。</p>
    <div className="admin-list">{[
      ['poll','周二 08:55','只查公开来源', v.at>T.poll],
      ['early','周二 08:58','提前送入询价回调',v.at>T.early],
      ['timer','周二 09:00','只推进时间，不发回调',v.at>=T.due],
      ['due','周二 09:00',v.scenario==='timer'||v.scenario==='corrected'?'按样例到期复查，无新回调':'到期并按样例送入回调',v.at>=T.due],
      ...(v.nextReviewAt!==null&&v.nextReviewAt>T.due?[['again',clock(v.nextReviewAt),'到下一次复查',false]]:[]),
      ['callback',v.at<T.poll?'周二 08:55':'当前时刻',v.newestCallback?'重复投递回调':'单独送入询价回调',false],
      ['patrol','当前时刻','重复岗位巡检',false],
      ['revise','发布更正','二号线改成四号线',v.noticeVersion>1],
    ].map(([id,t,d,disabled])=>
      <button key={String(id)} disabled={!!disabled||v.waitingWorker||v.playing} onClick={()=>id==='revise'?open('revise'):run(String(id))}><time>{t}</time><span>{d}</span><ChevronRight size={16}/></button>)}
    </div>
  </Overlay>
}
function SalesBody({data:v,actor,send,busy,ask,chatHref}:FlowProps<SalesView>){
  const [modal,setModal]=useState<Popup|null>(null)
  const liveEvidence=modal&&typeof modal==='object'?v.result.evidence.find(item=>item.id===modal.id && item.version===modal.version):undefined
  useEffect(()=>{
    if((modal==='draft'&&!v.draft)||(typeof modal==='object'&&modal&&!liveEvidence))setModal(null)
  },[modal,liveEvidence,v.draft])
  const close=()=>setModal(null)
  const progressing=v.waitingWorker||v.playing
  const done=v.status==='review'
  const reviewed=v.draft?.reviewed
  const disabled=busy||v.waitingWorker
  const admin=actor==='director'
  const atEnd=v.status==='silent'||v.status==='manual'
  const status=reviewed?'已复核':v.waitingWorker?'正在调查':stateLabels[v.status]
  const open=(p:Popup)=>setModal(p)
  const reset=()=>{close();void send({op:'reset',scenario:'normal'})}
  const noDraft=v.access.canDraft
    ? '主体、产线和物料均已核实，尚未保存回访邮件草稿。'
    : '依据已齐，当前授权仅允许提供建议，未保存草稿。'
  const description=done?v.draft?(reviewed?'草稿已由本人复核，保留在私有工作区，未发送。':'主体、产线和物料均已核实，已为林岚备好一封回访邮件。'):noDraft:v.result.reason
  const oneClick=()=>{
    if(done){open(v.draft?'draft':'suggestion');return}
    if(v.status==='manual'&&v.diagnostic&&admin){void send({op:'retry'});return}
    if(v.status==='retry'&&admin){void send({op:'again'});return}
    if(atEnd){open('log');return}
    void send({op:v.at<T.due?(v.scenario==='corrected'&&v.at<T.early?'early':'due'):'again'})
  }
  const label=done?(v.draft?'查看邮件草稿':'查看跟进建议'):v.status==='manual'&&v.diagnostic&&admin?'恢复并重试':atEnd?'查看调查记录':
    v.scenario==='corrected'&&v.at<T.early?'推进至周二 08:58':v.nextReviewAt?'推进至'+clock(v.nextReviewAt):'推进至周二 09:00'
  return <div className="sales">
    <div className="page-header">
      <h1>客户跟进</h1>
      <div className="actions-row">
        {admin&&<><button className="btn" disabled={busy} onClick={()=>open('samples')}><SlidersHorizontal size={15}/>{scenarios[v.scenario][0]}<ChevronDown size={14}/></button>
          <button className="btn reset-btn" title="重置场景" aria-label="重置场景" disabled={busy} onClick={()=>open('reset')}><RotateCcw size={15}/><span>重置</span></button></>}
      </div>
    </div>
    <section className="feature">
      <div className="hero-text">
        <div className="hero-meta"><span className={done?'success':''}><i/>{status}</span><em/><span>林岚负责</span>{v.capabilities.mode==='本机模型复核'&&<><em/><span>{v.capabilities.mode}</span></>}</div>
        <h2>远川设备<span> · </span>{v.noticeVersion===1?'二':'四'}号线扩建</h2>
        <p>{description}</p>
        <div className="hero-actions" style={{flexWrap:'wrap',rowGap:8}}>
          {(admin||done||atEnd)&&!(v.playing&&!v.waitingWorker)&&<button className="hero-btn" disabled={disabled||v.playing} onClick={oneClick}>{v.waitingWorker?<><LoaderCircle className="spin" size={16}/>调查中</>:<>{label}<ArrowRight size={16}/></>}</button>}
          {!admin&&!done&&!atEnd&&<button className="hero-btn" onClick={()=>open('log')}>查看复查安排<ArrowRight size={16}/></button>}
          <div className="actions-row" style={{columnGap:18}}>
            {admin&&v.at<T.due&&!done&&!atEnd&&<button className={'hero-sub'+(v.playing?' active':'')} disabled={busy||v.waitingWorker} onClick={()=>void send({op:v.playing?'pause':'play'})}>{v.playing?<Pause size={14}/>:<Play size={14} fill="currentColor"/>}{v.playing?'暂停演示':'自动演示'}</button>}
            {admin&&(done||atEnd||v.at>=T.due)&&<button className="hero-sub" onClick={()=>open('samples')}><ListFilter size={15}/>切换样例</button>}
            {chatHref&&<a className="hero-sub" href={chatHref}><MessagesSquare size={15}/>{done&&v.access.canDraft&&!v.draft?'去对话中拟稿':'打开对话'}</a>}
          </div>
        </div>
      </div>
      <div className="corner-id">SALES / 01</div>
    </section>
    <div className="clockbar">
      <div className="time-label"><Clock3 size={17}/>模拟时间 <b>{clock(v.at)}</b></div>
      <span className="clock-sep"/>
      <div className="clock-note">{progressing?'后台正在推进，关闭网页也可继续':v.nextReviewAt?'下次复查　'+clock(v.nextReviewAt):'本次调查已结束'}</div>
      {admin&&<button className="text-button" disabled={busy||progressing} onClick={()=>open('settings')}><Settings2 size={15}/>控制时钟</button>}
    </div>
    <div className="sales-grid">
      <div className="col">
        <EvidenceList v={v} open={open}/>
        <section className="panel memo">
          <div className="sales-section"><h2>{done?'跟进建议':'下一步'}</h2><Ask ask={ask} stamp={String(v.rev)} chatHref={chatHref}/></div>
          <div className="memo-body"><div className="mini-icon">{done?<MailCheck size={20}/>:<FileSearch size={20}/>}</div>
            <div><b>{done?(v.draft||v.access.canDraft?'询问'+(verifiedInquiry(v)?.product||'设备')+'规格':'仅提供建议'):v.status==='silent'?'暂不跟进':v.status==='manual'?'等待人工核实':v.status==='retry'?'稍后重试 · 已尝试 '+v.attempts+' 次':v.result.missing?'补查'+v.result.missing:'等待核验'}</b>
            <p>{v.status==='manual'&&v.result.verification==='model'?'请逐条核对公告、客户档案和历史询价。未保存草稿，也未向客户发送邮件。':
              v.result.suggestion??(v.status==='silent'||v.status==='manual'||v.diagnostic?v.result.reason:'待证据齐备后，再决定是否给林岚准备回访邮件。')}</p>
            {v.draft&&<button className="text-button" onClick={()=>open('draft')}><Mail size={15}/>打开私有草稿<ArrowUpRight size={15}/></button>}</div>
          </div>
        </section>
      </div>
      <div className="col">
        <Timeline v={v} open={open}/>
        <section className="panel grantbox">
          <div className="sales-section"><h2>本次委托</h2><button className="text-button" onClick={()=>open('grant')}>管理权限<ChevronRight size={15}/></button></div>
          <div className="rights">{['查公告','查本人客户',...(v.access.canDraft?['存私稿']:[])].map(t=><span key={t}><Check size={13}/>{t}</span>)}<span className="denied"><LockKeyhole size={12}/>不可外发</span></div>
        </section>
      </div>
    </div>
    {modal==='samples'&&<Samples mode={v.scenario} send={send} close={close}/>}
    {modal==='log'&&<Activity v={v} close={close}/>}
    {modal==='settings'&&<ClockPanel v={v} open={open} close={close} send={send}/>}
    {modal==='grant'&&<Permissions close={close} v={v} busy={busy} open={open} send={send}/>}
    {modal==='watch'&&<Watch v={v} close={close}/>}
    {modal==='draft'&&v.draft&&<Editor key={v.draft.id} v={v} close={close} busy={busy} send={send}/>}
    {modal==='suggestion'&&<Overlay title="跟进建议" sub="仅林岚可见" close={close}>
      <p className="confirm-text">{v.result.suggestion}</p>
      <p className="note">{v.access.canDraft?'允许私下拟稿，当前尚未保存邮件。':'本次未授予保存私有草稿的权限。'}未向客户发信。</p>
      {v.access.canDraft&&chatHref&&<a className="btn primary" href={chatHref}><MessagesSquare size={16}/>去对话中拟稿</a>}
    </Overlay>}
    {modal==='reset'&&<Confirm title="重新演示客户跟进？" copy="恢复标准样例，从周一重新巡检。当前草稿和记录将退出本轮，不影响其他场景。" ok="重新演示" close={close} onConfirm={reset}/>}
    {modal==='revise'&&<Confirm title="将扩建项目更正为四号线？" copy="新版公告到达后，原稿将失效。后台会重新查找匹配四号线的证据。" ok="发布模拟更正" close={close} onConfirm={()=>{close();void send({op:'revise'})}}/>}
    {(modal==='stop'||modal==='revoke')&&<Confirm title={modal==='stop'?'停止本次跟进？':'撤回客户查阅权？'} copy="将停止后台复查、隐藏旧结果。恢复查阅权不会自动重启原委托。" ok="确认停止" close={close} onConfirm={()=>{close();void send({op:modal})}}/>}
    {liveEvidence&&<EvidenceDialog item={liveEvidence} close={close}/>}
  </div>
}
export default function Sales(p:FlowProps){
  const d=p.data
  if(d.redacted)return <div className="panel no-access"><span><ShieldCheck size={26}/></span><h2>委托已停止</h2><p>{d.reason}</p>
    {p.actor==='director'&&<div className="actions-row">{!d.canRead&&<button className="btn" onClick={()=>void p.send({op:'restore'})}>仅恢复查阅</button>}
    <button className="btn primary" onClick={()=>void p.send({op:'reset',scenario:'normal'})}>新建演示委托</button></div>}</div>
  if(d.aggregate)return <><div className="page-header"><h1>客户进度汇总</h1><div className="agg-ask"><span className="tag">合成统计</span><Ask ask={p.ask} stamp={p.actor}/></div></div>
    <section className="panel aggregate"><h2>{d.title}</h2><div>{d.total} <small>家</small></div>
      {d.breakdown.map(([name,n]:[string,number])=><p key={name}><span>{name}</span><progress value={n} max={d.total}/><b>{n} 家</b></p>)}
      <p className="note">{d.note}</p>
    </section></>
  return <SalesBody key={d.generation} {...p}/>
}
