import {useEffect,useRef,useState} from 'react'
import {ArrowRight,Braces,ChevronDown,FileUp,Globe2,LockKeyhole,Play,Plus,Search,Trash2} from 'lucide-react'
import {modes,type Intent,type Mode,type StudioState,type ToolSpec} from '../shared/kernel.ts'
import {type Draft,engineFor,makeIntent,studioApi} from './studio-client.ts'
import {StudioFiles} from './StudioFiles.tsx'
import {SelectionPreview,useReportSelection} from './StudioSelection.tsx'
import {RecordPreview} from './RecordPreview.tsx'
import {Overlay} from './ui.tsx'
import {draftFileTypes,useDraftFiles} from './DraftFiles.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Props={reload:()=>Promise<void>;state:StudioState;rev:number;d:Draft;set:(d:Draft)=>void;busy:boolean;start:(i:Intent)=>void;warn:(s:string)=>void;tryShortfall:()=>void}
const help:Record<Mode,string>={
  agent:'根据目标检查资料、调用可用工具并复核结果。',
  author:'把一次分析变成可重复使用的程序。可添加独立样例检验计算口径。',
  skill:'把已检查的程序用在另一份资料上，沿用保存时的核对样例。',
  summarize:'提取事实、疑点和下一步。请对照原文核实模型意见。',
  custom:'在隔离环境里处理数据。每次运行都有时间和内存上限。',
  mcp:'读取管理员授权的工具目录。只有再次确认后，指定服务才会收到参数。'
}

function Remote({state,d,rev,set,warn}:Props){
  const [tools,setTools]=useState<ToolSpec[]>([])
  const [reading,setReading]=useState(false)
  const abort=useRef<AbortController|null>(null)
  useEffect(()=>()=>abort.current?.abort(),[])
  const inspect=async()=>{
    abort.current?.abort()
    const ctrl=abort.current=new AbortController()
    setReading(true);warn('')
    try{
      const {tools}=await studioApi<{tools:ToolSpec[]}>(rev,ctrl.signal,{op:'inspect',service:d.service})
      if(ctrl.signal.aborted)return
      setTools(tools)
      if(!tools.length)warn('没有当前岗位可用的工具。')
    }catch(e){if(!ctrl.signal.aborted)warn((e as Error).message)}
    finally{if(!ctrl.signal.aborted)setReading(false)}
  }
  if(!state.servers.length)return <div className="st-note">
    <b>当前岗位还没有可用的 MCP 服务</b><p>由管理员在服务端配置 NEXUS_INTEGRATIONS，指定团队、岗位、地址及允许的工具。凭据仅保存在服务端。</p>
    <a href="#/bridge">查看企业事件与业务办理 <ArrowRight size={14}/></a></div>
  return <div className="st-stack">
    <div className="st-actions"><label className="st-fill">服务
      <NexusSelect disabled={reading} value={d.service} onChange={e=>{setTools([]);set({...d,service:e.target.value,remote:undefined,params:''})}}>
        <NexusOption value="">选择已连接的服务</NexusOption>{state.servers.map(s=><NexusOption key={s.id} value={s.id} disabled={!s.ready}>{s.title} · {s.host}{s.ready?'':' · 暂不可用'}</NexusOption>)}
      </NexusSelect></label>
      <button type="button" className="btn" onClick={inspect} disabled={!d.service||reading}><Search size={14}/>{reading?'读取中':'读取工具'}</button>
    </div>
    {(tools.length>0||d.remote)&&<label>工具<NexusSelect value={d.remote?.fingerprint??''} onChange={e=>{
      const tool=tools.find(t=>t.fingerprint===e.target.value)
      set({...d,remote:tool,params:tool?.example??''})
    }}><NexusOption value="">选择授权范围内的工具</NexusOption>
      {(tools.length?tools:d.remote?[d.remote]:[]).map(t=><NexusOption key={t.name} value={t.fingerprint}>{t.name} · {t.description}</NexusOption>)}</NexusSelect></label>}
    {d.remote&&<>
      <details><summary>查看服务提供的参数说明</summary><p>{d.remote.description}</p><pre>{JSON.stringify(JSON.parse(d.remote.schema),null,2)}</pre></details>
      <label>发送的参数 · JSON<textarea className="st-script" value={d.params} onChange={e=>set({...d,params:e.target.value})} rows={5} maxLength={16000}/></label>
    </>}
  </div>
}
export function StudioForm(props:Props){
  const {d,set,state,busy,start,warn}=props
  const engine=engineFor(d,state)
  const remote=d.mode==='mcp'
  const scripted=['custom','skill'].includes(d.mode)
  const supportsWeb=['agent','summarize'].includes(d.mode)
  const needsModel=d.mode==='summarize'&&engine.id==='rules'
  const hasModel=state.models.some(m=>m.id!=='rules'&&m.available)
  const goalInput=useRef<HTMLTextAreaElement>(null)
  const needsText=!remote&&d.kind==='note'&&!(supportsWeb&&d.lookup&&engine.id!=='rules')
  const missingText=needsText&&!d.text.trim()
  const [preview,previewSet]=useState<Intent>()
  const reading=d.kind==='job'&&d.mode==='summarize'?d.job:''
  const currentJob=state.jobs.some(j=>j.id+'@'+j.rev===d.job)
  const selection=useReportSelection(props.rev,reading,currentJob)
  const needsSelection=d.kind==='job'&&!remote&&(!currentJob||!!reading&&!selection.data)
  const invalidPreview=!!preview&&(needsSelection||preview.model!==engine.id||
    !!preview.external&&preview.external.profile!==engine.profile||
    preview.source.kind==='job'&&preview.source.id+'@'+preview.source.rev!==d.job)
  const file=useRef<HTMLInputElement>(null)
  const imports=useDraftFiles({form:'studio',scope:d,text:d.text,locked:busy||d.kind!=='note'||remote,
    apply:text=>set({...d,text}),warn})
  const enabled=state.skills.filter(s=>s.enabled)
  const choose=(mode:Mode)=>{
    const selected=mode==='summarize'&&engine.id==='rules'?state.models.find(m=>m.available&&m.location==='local')?.id:d.model
    set({...d,mode,model:selected??''})
  }
  return <form className="panel st-new" onSubmit={e=>{
    e.preventDefault()
    if(busy||imports.blocked||needsSelection)return
    if(needsModel){warn('整理与核查需要可用的模型。');return}
    if(missingText){warn('请先选择一份资料或填写文本。');return}
    try{
      const input=makeIntent(d,state)
      if(input.public||input.external)previewSet(input)
      else start(input)
    }catch(e){warn((e as Error).message)}
  }}>
    <div className="st-line"><h2>新委托</h2><label className="st-mode">
      <NexusSelect aria-label="执行方式" value={d.mode} onChange={e=>choose(e.target.value as Mode)}>
        {Object.entries(modes).map(([key,label])=><NexusOption key={key} value={key}>{label}</NexusOption>)}
      </NexusSelect><ChevronDown size={14}/></label></div>
    <div className="st-goal-wrap nx-box"><textarea ref={goalInput} className="st-goal" maxLength={600} required aria-label="委托目标" value={d.goal} autoComplete="off" rows={2}
      onChange={e=>set({...d,goal:e.target.value})} placeholder={remote?'用一句话记录调用目的':'想让管家完成什么？'}/></div>
    <p className="st-muted">{help[d.mode]}</p>
    {remote?<Remote {...props}/>:<>
      {d.mode==='skill'&&<div>
        <label>选择已保存的工具<NexusSelect value={d.skill} onChange={e=>set({...d,skill:e.target.value})} required>
          <NexusOption value="">{enabled.length?'请选择':'还没有启用的工具'}</NexusOption>
          {enabled.map(s=><NexusOption key={s.id} value={s.id+'@'+s.rev}>{s.title}{s.columns.length?' · '+s.columns.join('、'):''}</NexusOption>)}
        </NexusSelect></label>
        {!enabled.length&&<button type="button" className="st-link" onClick={()=>choose('author')}>先生成一个工具 <ArrowRight size={13}/></button>}
      </div>}
      <div className="st-source">
        <div className="st-line">
          <div className="st-tabs nx-segmented" aria-label="资料来源" data-segment-count={3} data-segment-index={['note','file','job'].indexOf(d.kind)}>{(['note','file','job'] as const).map((k,i)=>
            <button key={k} type="button" aria-pressed={d.kind===k} onClick={()=>set({...d,kind:k})}>{['本次输入','工作区文件','调查结果'][i]}</button>)}</div>
          {d.kind==='note'&&<>
            <input hidden type="file" ref={file} accept={draftFileTypes} onChange={e=>{
              void imports.select(e.target.files?.[0]);e.target.value=''
            }}/>
            <button type="button" className="st-link" disabled={busy} onClick={()=>file.current?.click()}><FileUp size={15}/>{imports.reading?'读取中…':'选文件'}</button></>}
        </div>
        {d.kind==='note'?<textarea className="st-data" aria-label="本次资料" value={d.text} required={needsText} rows={5} maxLength={100000} {...imports.drop}
          onChange={e=>set({...d,text:e.target.value})} placeholder={'粘贴文字或拖入 Excel (.xlsx)、CSV、JSON 等文件。'+(supportsWeb&&d.lookup?'仅查公开资料时可留空。':'')}/>:
          d.kind==='file'?state.files.length?<label>文件版本<NexusSelect required value={d.file} onChange={e=>set({...d,file:e.target.value})}><NexusOption value="">从我的电脑中选择</NexusOption>
            {state.files.map(f=><NexusOption key={f.version} value={f.version}>{f.name} · {Math.ceil(f.size/1024)} KB</NexusOption>)}</NexusSelect></label>:
            <p>暂无文件。<a href="#/assistant?computer=1">打开管家电脑 <ArrowRight size={13}/></a></p>:
          state.jobs.length?<label>选择一份完成的调查<NexusSelect required value={currentJob?d.job:''} onChange={e=>set({...d,job:e.target.value})}>
            <NexusOption value="">选择最新一轮</NexusOption>{state.jobs.map(j=><NexusOption key={j.id} value={j.id+'@'+j.rev}>{j.goal} · {j.summary}</NexusOption>)}</NexusSelect></label>:
          <p>还没有可用的调查。<a href="#/live">发起主动调查 <ArrowRight size={13}/></a></p>}
        {reading&&<SelectionPreview selection={selection} refresh={props.reload}/>}
        {d.kind==='note'&&<RecordPreview text={d.text} onGoal={engine.id==='rules'&&(d.mode==='agent'||d.mode==='author')?goal=>{
          set({...d,goal})
          goalInput.current?.focus()
          goalInput.current?.scrollIntoView({block:'center'})
        }:undefined}/>}
        {d.kind!=='job'&&<StudioFiles state={state} rev={props.rev} text={d.kind==='note'?d.text:''}
          file={d.kind==='file'?state.files.find(f=>f.version===d.file):undefined}
          use={async f=>{await props.reload();set({...d,kind:'file',file:f?.version??''})}}/>}
      </div>
      {d.mode==='custom'&&<div className="st-stack">
        <label>JavaScript 函数体<textarea value={d.script} rows={8} maxLength={12000} required className="st-script" spellCheck={false}
          onChange={e=>set({...d,script:e.target.value})} placeholder={'return rows.map(row => row["客户"])'}/></label>
        <p className="st-muted">可用 rows（记录数组）、headers（列名）、text（原文）。请用 return 返回可转为 JSON 的值。CSV 的单元格是字符串。</p>
      </div>}
      {!scripted&&<div className="st-engine">
        <label>使用的引擎<NexusSelect aria-label="使用的引擎" disabled={needsModel&&!hasModel} value={needsModel?'':engine.id} onChange={e=>set({...d,model:e.target.value,lookup:e.target.value==='rules'?false:d.lookup})}>
          {needsModel&&<NexusOption value="" disabled>{hasModel?'请明确选择一个模型':'暂无可用模型'}</NexusOption>}
          {state.models.map(m=><NexusOption key={m.id} value={m.id} disabled={!m.available||m.id==='rules'&&(d.mode==='summarize'||supportsWeb&&d.lookup)}>{m.title} · {m.model}{m.host?' · '+m.host:''}{m.available?'':'（不可用）'}</NexusOption>)}
        </NexusSelect></label>
        {needsModel?<div className="st-model-needed" role="status"><p className="st-muted">整理与核查需要可用的模型。{hasModel?'选择引擎后再核对资料范围。':'可先用本机工具对表格做计算。'}</p>
          {!hasModel&&reading?<a className="st-link" href="#/live">回到主动调查 <ArrowRight size={14}/></a>:!hasModel&&<button className="st-link" type="button" disabled={busy} onClick={props.tryShortfall}>
            改用本机核算缺口 <ArrowRight size={14}/>
          </button>}
          {!hasModel&&<small>填入示例表格，手动确认后再计算。</small>}</div>:
          engine.id==='rules'&&<p className="st-muted">展开表格预览可用列名填写目标。支持分组求和、平均、极值、计数和两列加减乘。</p>}
      </div>}
      {supportsWeb&&engine.id!=='rules'&&<div className="st-stack">
        <label className="st-check"><input type="checkbox" checked={d.lookup} onChange={e=>set({...d,lookup:e.target.checked})}/><Globe2 size={15}/>补充查阅公开资料</label>
        {d.lookup&&<>
          <label>公开检索词<input value={d.query} maxLength={140} onChange={e=>set({...d,query:e.target.value})} placeholder="可留空，请勿包含内部信息"/></label>
          <label>指定网址<textarea value={d.urls} onChange={e=>set({...d,urls:e.target.value})} rows={2} placeholder="每行一个公开网址，最多四个"/></label>
        </>}
      </div>}
      {['agent','author','custom'].includes(d.mode)&&<details className="st-examples" open={d.samples.length?true:undefined}>
        <summary><Braces size={16}/>核对样例{d.samples.length?' · '+d.samples.length:'（可选）'}</summary>
        <p className="st-muted">用不同的输入和你已知的答案验算。未通过时将拒绝保存工具。</p>
        {d.samples.map((s,i)=><div key={i} className="st-case">
          <label>输入 {i+1}<textarea rows={3} value={s.input} maxLength={8000} required onChange={e=>set({...d,samples:d.samples.map((v,j)=>i===j?{...v,input:e.target.value}:v)})}/></label>
          <label>预期结果 · JSON<textarea rows={3} value={s.expected} maxLength={8000} required onChange={e=>set({...d,samples:d.samples.map((v,j)=>i===j?{...v,expected:e.target.value}:v)})}/></label>
          <button type="button" className="icon" aria-label={'移除样例 '+(i+1)} onClick={()=>set({...d,samples:d.samples.filter((_,j)=>i!==j)})}><Trash2 size={15}/></button>
        </div>)}
        {d.samples.length<4&&<button type="button" className="st-link" onClick={()=>set({...d,samples:[...d.samples,{input:'',expected:''}]})}><Plus size={14}/>添加核对样例</button>}
      </details>}
    </>}
    <div className="st-line st-submit">
      <small><LockKeyhole size={13}/>{missingText?'请填写资料或选择其他来源':remote?'先预览，不会直接调用':engine.location==='operator'||supportsWeb&&d.lookup?'发送前将请你核对范围':'资料仅在当前服务处理'}</small>
      <button className="btn primary" disabled={busy||imports.blocked||missingText||needsSelection||d.goal.trim().length<2||remote&&!d.remote||!engine.available||needsModel}>
        <Play size={14} fill="currentColor"/>{busy?'正在提交':remote?'预览参数':'交给管家'}</button>
    </div>
    {preview&&<Overlay title="核对本次数据流向" close={()=>previewSet(undefined)}>
      <div className="st-consent">
        {preview.public&&<><b>公开查询</b><p>检索词将发给必应。管家会读取指定页面、搜索结果及相关公开链接。</p>
          <pre>{[preview.public.query,...preview.public.urls].filter(Boolean).join('\n')||'未指定公开资料'}</pre></>}
        {invalidPreview?<p role="alert">资料版本或引擎已变更。请返回核对后再提交。</p>:preview.external&&<><b>{engine.title} · {engine.host}</b>
          <p>{reading?'本次会向模型发送问题和下方摘录。'+(preview.public?'也会发送查到的公开资料片段。':'不会重新读取原表或访问外部网页。'):
            '向此模型端点发送目标、选定资料的原文片段或字段、样例、候选程序，以及可能的公开资料片段与计算结果。仅限本次任务。'}</p>
          {engine.id==='nexus-codex'&&<p>本次委托可能多次调用 Codex 并消耗账号额度。离开页面后仍将继续，定时复算不会沿用此次授权。</p>}
          <pre>{preview.goal+'\n'+(preview.source.kind==='note'?preview.source.text.slice(0,300):preview.source.kind==='file'?preview.source.name:
            selection.data?'[D] '+selection.data.excerpt:'所选调查摘要，客户及制度类仅含汇总')}</pre></>}
        <div className="actions-row end"><button type="button" className="btn" onClick={()=>previewSet(undefined)}>返回修改</button>
          <button type="button" className="btn primary" disabled={invalidPreview||busy} onClick={()=>{previewSet(undefined);start(preview)}}>仅本次允许</button></div>
      </div>
    </Overlay>}
    {imports.dialog}
  </form>
}
