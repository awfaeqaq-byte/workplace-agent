import {useState} from 'react'
import {ArrowRight,FileText,RefreshCw} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {Run,StudioState} from '../shared/kernel.ts'
import {textFile} from '../shared/workspace.ts'
import {offerWatch} from './watch-intent.ts'
import {Overlay} from './ui.tsx'
import {workspaceOwner} from './workspace-intent.ts'
import {ReportQuestion} from './ReportQuestion.tsx'

type Props={r:Run;actor:Actor;revision:number;catalog:Pick<StudioState,'files'|'jobs'>;original?:string;disabled:boolean}

export function StudioFollowup({r,actor,revision,catalog,original,disabled}:Props){
  const [open,show]=useState(false)
  const [owner]=useState(workspaceOwner)
  const [goal,write]=useState(r.goal.length<=300?r.goal:'')
  if(r.status!=='done'||r.summaryOnly||r.issue||r.mode==='mcp'||!r.dataVersion)return null
  const investigation=catalog.jobs.find(j=>j.id+'@'+j.rev===r.dataVersion)
  if(investigation)return <>
    <ReportQuestion key={r.dataVersion} job={investigation} revision={revision} disabled={disabled||owner!==workspaceOwner()}/>
    <a className="btn" href={'#/live?job='+encodeURIComponent(investigation.id)}>查看原调查 <ArrowRight size={15}/></a>
  </>
  const file=catalog.files.find(f=>f.name===r.source&&f.version===r.dataVersion&&f.size>0&&textFile.test(f.name))
  const note=r.source==='本次提供的资料'&&original&&original.length<=30000?original:undefined
  const label=file?'跟进工作文件':note?'跟进本次资料':'起草跟进目标'
  const active=owner===workspaceOwner()&&!disabled
  return <>
    <button type="button" className="btn" aria-haspopup="dialog" disabled={!active} onClick={()=>show(true)}>
      <RefreshCw size={15}/>{label}
    </button>
    {open&&active&&<Overlay title="接下来要追踪什么？" sub="从执行中心转到主动调查" close={()=>show(false)}>
      <form className="st-stack st-consent st-forward" onSubmit={e=>{
        e.preventDefault()
        if(workspaceOwner()!==owner||goal.trim().length<2||goal.trim().length>300||disabled)return
        const fileHint=file?{name:file.name,version:file.version}:undefined
        offerWatch({goal:goal.trim(),minutes:0,urls:[],notes:note,studio:{fileHint},
          cadenceNote:'请选择复查方式和时间。如需在约定时刻单独提醒一次，可另填到点提醒。'},revision,actor)
      }}>
        <label>跟进目标<textarea required rows={3} minLength={2} maxLength={300} value={goal}
          placeholder="用 300 字以内写下要查清的问题或应提醒的变化" onChange={e=>write(e.target.value)}/></label>
        {file?<div className="st-forward-info">
          <strong><FileText size={16}/>{file.name}</strong>
          <p>只带入文件名和当前版本供你核对。选择复查计划后，需要另行确认持续读取。</p>
        </div>:note?<details className="st-forward-info">
          <summary>查看将带入的原始资料 · {note.length.toLocaleString()} 字</summary>
          <blockquote>{note}</blockquote>
        </details>:<p className="st-forward-info">{original&&original.length>30000?'输入超过 30,000 字。':'没有可直接带入的原件。'}只带入目标，请在下一步补充资料。</p>}
        {note&&<p>这是提交时的文字快照。后续可补充实际回复，或改选会更新的工作区文件。</p>}
        <p>请在草稿中选择复查时间和授权范围。分析结论、搜索词和模型选择不会带入，原程序也不会自动重跑。</p>
        <div className="actions-row end">
          <button type="button" className="btn" onClick={()=>show(false)}>取消</button>
          <button type="submit" className="btn primary" disabled={goal.trim().length<2}>打开跟进草稿 <ArrowRight size={15}/></button>
        </div>
      </form>
    </Overlay>}
  </>
}
