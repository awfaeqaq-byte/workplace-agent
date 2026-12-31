import {useState} from 'react'
import {Bot,ChevronDown} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {HandoffState} from '../shared/handoff.ts'
import {role,time,type SendCommand} from './HandoffScope.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Props={state:HandoffState;actor:Actor;busy:boolean;send:SendCommand}
export function HandoffRelay({state,actor,busy,send}:Props){
  const {offers=[],team,recipients}=state
  const mine=offers.filter(o=>o.owner===actor)
  const available=offers.filter(o=>o.asker===actor&&recipients.includes(o.owner))
  const peers=recipients.filter(r=>!mine.some(o=>o.asker===r))
  const [asker,choose]=useState<Actor|''>('')
  const [question,ask]=useState('')
  const [reply,answer]=useState('')
  const [source,setSource]=useState('')
  const eligible=state.jobs.filter(j=>state.progressJobs?.includes(j.id))
  const job=eligible.find(j=>j.id+'-'+j.rev===source)
  const [preview,review]=useState(false)
  const selected=asker&&peers.includes(asker)?asker:undefined
  function reset(peer:Actor|''){
    choose(peer);ask('');answer('');review(false);setSource('')
  }
  async function confirm(){
    if(!selected||!preview||source&&!job)return
    const response=job?{progress:{id:job.id,rev:job.rev}}:{reply}
    if(await send({op:'offer',asker:selected,question,...response,confirmed:true}))reset('')
  }
  return <details className="ho-relay panel">
    <summary><Bot size={19}/><b>管家互通</b>
      <small>{available.length?available.length+' 条可询问':mine.length?'已授权 '+mine.length+' 条':'设置一次性答复'}</small>
      <ChevronDown size={16}/>
    </summary>
    <div className="ho-relay-body">
      {available.map(o=><div className="ho-answer" key={o.id}>
        <b>{role(o.owner,team)} 管家可答</b><p>{o.question}</p>
        <small>{state.jobs.length?'在「发起核查」中选该岗位，点击管家提供的问题。':'先创建一项主动调查，再向该岗位提问。'}</small>
      </div>)}
      {mine.map(o=><div className="ho-preview" key={o.id}>
        <div className="ho-line"><b>允许 {role(o.asker,team)} 查询一次</b>
          <button className="text-button ho-danger" disabled={busy} onClick={()=>void send({op:'unlist',id:o.id})}>撤销授权</button></div>
        <p>{o.question}</p><p>{o.progressJob?'仅回传复查进度 · '+state.jobs.find(j=>j.id===o.progressJob)?.goal:o.reply}</p>
        <small>{time(o.expires)} 到期</small>
      </div>)}
      <fieldset disabled={busy}>
        {preview&&selected?<div className="ho-preview">
          <b>仅 {role(selected,team)} 可问</b>
          <dl><dt>授权后对方可见的问题</dt><dd>{question.trim()}</dd>
            {source?<><dt>查询时只回传最近检查时间和提醒状态</dt>
              <dd>{job?'本岗可见的关联职责 · '+job.goal:'职责已变化，请返回重新选择。'}</dd></>:
              <><dt>对方提问后管家原样回传</dt><dd>{reply.trim()}</dd></>}</dl>
          <small>有效期 8 小时。只答一次，关闭页面仍可答复。已发送的文字可能被对方另存。</small>
          <div className="ho-tools">
            <button className="btn primary" disabled={!!source&&!job} onClick={()=>void confirm()}>确认授权一次</button>
            <button className="btn" onClick={()=>review(false)}>返回编辑</button>
          </div>
        </div>:peers.length?<>
          <label className="live-field">允许哪个岗位提问
            <NexusSelect value={selected??''} onChange={e=>reset(e.target.value as Actor|'')}>
              <NexusOption value="">选择岗位</NexusOption>
              {peers.map(r=><NexusOption key={r} value={r}>{role(r,team)}</NexusOption>)}
            </NexusSelect>
          </label>
          {selected&&<>
            <label className="live-field">对方可见的问题
              <textarea rows={2} maxLength={260} value={question} placeholder="例如，A3 设备的报价含安装吗？" onChange={e=>ask(e.target.value)}/>
            </label>
            {(eligible.length>0||source)&&<label className="live-field">答复方式
              <NexusSelect value={source} onChange={e=>{setSource(e.target.value);answer('')}}>
                <NexusOption value="">使用我填写的答复</NexusOption>
                {source&&!job&&<NexusOption value={source} disabled>职责已变化，请重新选择</NexusOption>}
                {eligible.map(j=><NexusOption key={j.id} value={j.id+'-'+j.rev}>查询复查进度 · {j.goal}</NexusOption>)}
              </NexusSelect>
            </label>}
            {source?<small>只回传提问时最近一轮的检查时间和提醒状态。职责名称、底稿和明细不共享。</small>:
            <label className="live-field">允许管家回传的答复
              <textarea rows={2} maxLength={500} value={reply} placeholder="只填写可披露的结论" onChange={e=>answer(e.target.value)}/>
            </label>}
            <button className="btn" disabled={question.trim().length<2||(source?!job:reply.trim().length<2)} onClick={()=>review(true)}>预览授权</button>
          </>}
          <small>每个岗位可预留一条答复。管家只答指定问题，其他问题交给你处理。</small>
        </>:<small>{mine.length?'可撤销已有授权后重新设置。':'其他岗位加入后即可设置自动答复。'}</small>}
      </fieldset>
    </div>
  </details>
}
