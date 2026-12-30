import {memo,useEffect,useRef,useState,type ReactNode} from 'react'
import {CircleAlert,ArrowUpRight,BookOpen,Check,CheckCheck,ChevronDown,Copy,Download,FileText,LoaderCircle,Mail,PenLine,Save,CornerDownLeft,Globe,ShieldAlert} from 'lucide-react'
import {sources,type Turn,type Artifact,type Ref,type Step} from '../shared/chat.ts'
import {webReview,webTask,type webChoices} from '../shared/web-intent.ts'
import {WebComparison,useComparisonSheet} from './WebComparison.tsx'
import {isComparisonRecord} from './web-comparison-sheet.ts'
import './chat-web-review.css'
export type Live={text:string;steps:Step[];refs:Ref[];output:string;kind:Artifact;title:string;computer?:boolean}
export const mark=(size:number)=><img className="nx-mark" src="/nexus.svg" alt="" width={size} height={size}/>
function Notes({steps,refs,elapsed,agency}:{steps:Step[];refs:Ref[];elapsed?:number;agency?:Turn['agency']}){
  const current=steps.at(-1)
  const working=elapsed===undefined
  const paused=!working&&(agency?.question||/需要核对网页|未能核对页面|网页操作未完成|网页访问受限|等待你补充信息|部分步骤未完成/.test(current?.title??''))
  if(!current&&!refs.length)return null
  return <div className="nx-notes">
    {current&&<details className="nx-steps" open={working&&steps.length>1}>
      <summary>{working?<LoaderCircle size={15} className="spin"/>:paused?<CircleAlert size={15}/>:<CheckCheck size={15}/>}
        {working||paused?current.title:agency?`${agency.actions} 个动作 · ${agency.calls} 次模型请求 · ${(elapsed/1000).toFixed(1)} 秒`:
          `已完成 ${steps.length} 步 · ${(elapsed/1000).toFixed(1)} 秒`}<ChevronDown size={13}/>
      </summary>
      <ol>{steps.map((s,i)=><li key={i}>{working&&i===steps.length-1?<LoaderCircle size={14} className="spin"/>:paused&&i===steps.length-1?<CircleAlert size={14}/>:<Check size={14}/>}<div>{s.title}<small>{s.detail}</small></div></li>)}</ol>
    </details>}
    {!!refs.length&&<details className="nx-evidence">
      <summary><BookOpen size={14}/>{refs.length} 条依据<ChevronDown size={13}/></summary>
      <div>{refs.map((r,i)=><section key={i}><strong><code>{r.id}</code>{r.title}</strong><p>{r.quote}</p></section>)}</div>
    </details>}
  </div>
}

type Choices=ReturnType<typeof webChoices>
function WebReview({review,choices,reuse,disabled}:{
  review:NonNullable<ReturnType<typeof webReview>>;choices?:Choices;reuse?:(prompt:string)=>void;disabled:boolean
}){
  const scope=review==='legacy'?undefined:review.scope
  const state=review==='legacy'?'legacy':review.state
  const paused=state!=='verified'&&state!=='choose'
  const blocked=state==='verification'||state==='login'
  const label=scope?{results:'搜索标题',page:'网页可见文字',video:'视频简介',videoPage:'视频页文字',unread:'未核对正文'}[scope]:'旧网页记录'
  const compared=review!=='legacy'&&review.comparison
  const summary=review!=='legacy'&&review.summary
  const primary=compared?'本机对照':state==='empty'?'没有匹配结果':state==='login'?'搜索需要登录':blocked?'网站验证，已暂停':label
  const limits=compared?'未调用模型。':state==='login'||state==='empty'?'':blocked?(scope==='results'?'仅核对了搜索标题。':'未核对目标页正文。'):
    scope==='video'?'仅依据可见简介，未播放或转写视频。':scope==='videoPage'?'未读到简介，也未分析视频内容。':''
  const Icon=blocked?ShieldAlert:paused?CircleAlert:Globe
  return <section className="nx-web-review" data-paused={paused||undefined} data-history={!choices||undefined}
    aria-label={choices?'网页核对与后续操作':'当时核对的网页内容'}>
    <div className="nx-web-status">
      <strong><Icon size={15} aria-hidden="true"/>{primary}</strong>
      {limits&&<span>{limits}</span>}
      {summary&&<span>{summary==='skipped'?(review.automatic?'Codex 已选择浏览器，未生成摘要。':'未调用 Codex。'):
        summary==='returned'?'Codex 已返回响应。':'已请求 Codex，未收到完整响应。'}</span>}
      {choices?.hint&&<span>{choices.hint}</span>}
    </div>
    {choices&&choices.drafts.length>0&&reuse&&<div className="nx-web-drafts" role="group" aria-label="填入草稿，不会发送">
      {choices.drafts.map(draft=><button type="button" key={draft} disabled={disabled} onClick={()=>reuse(draft)}>
        {state==='empty'&&draft.startsWith('改搜 ')?'修改搜索词':draft}</button>)}
      <small>仅填入草稿</small>
    </div>}
  </section>
}

function highlight(text:string,needle?:string){
  if(!needle)return text
  const lower=text.toLowerCase()
  const term=needle.toLowerCase()
  let at=0,index=lower.indexOf(term)
  if(index<0)return text
  const result:ReactNode[]=[]
  while(index>=0){
    result.push(text.slice(at,index),<mark key={index}>{text.slice(index,index+term.length)}</mark>)
    at=index+term.length
    index=lower.indexOf(term,at)
  }
  return [...result,text.slice(at)]
}
function rich(s:string,needle?:string){
  return s.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((frag,i)=>{
    if(frag.startsWith('**')&&frag.endsWith('**')&&frag.length>4)return <strong key={i}>{highlight(frag.slice(2,-2),needle)}</strong>
    if(frag.startsWith('`')&&frag.endsWith('`')&&frag.length>2)return <code key={i}>{highlight(frag.slice(1,-1),needle)}</code>
    return highlight(frag,needle)
  })
}
function Prose({text,writing,needle}:{text:string;writing:boolean;needle?:string}){
  return <div className={'nx-prose'+(writing?' nx-typing':'')}>{text.split('\n').map((line,i)=>{
    if(!line)return <div key={i} className="nx-space" aria-hidden="true"/>
    const header=line.match(/^#{1,5}\s+(.+)/)
    const bullet=line.match(/^\s*[-*]\s+(.+)/)
    const content=header?<b>{rich(header[1],needle)}</b>:bullet?
      <span className="nx-bullet">{rich(bullet[1],needle)}</span>:rich(line,needle)
    return <div key={i}>{content}</div>
  })}</div>
}
function Tools({text,title,sheet=false}:{text:string;title:string;sheet?:boolean}){
  const [notice,setNotice]=useState('')
  const timer=useRef<number>(undefined)
  useEffect(()=>()=>clearTimeout(timer.current),[])
  const inform=(message:string)=>{
    setNotice(message)
    clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>setNotice(''),sheet?3200:2200)
  }
  const copy=async()=>{
    try{await navigator.clipboard.writeText(text);inform('已复制')}
    catch{inform(sheet?'复制未完成，可改用下载。':'请选中文字复制')}
  }
  const download=()=>{
    const url=URL.createObjectURL(new Blob(['\ufeff',text],{type:'text/plain;charset=utf-8'}))
    setTimeout(()=>URL.revokeObjectURL(url),2200)
    const a=document.createElement('a')
    a.href=url;a.download=(title||'Nexus 对话')+'.txt'
    a.click()
  }
  const downloadSheet=()=>{
    try{download();inform('已请求下载，请查看浏览器下载记录。')}
    catch{inform('下载未完成，可改用复制。')}
  }
  if(sheet)return <div className="nx-web-export" role="group" aria-label="导出已读对照单">
    <div className="nx-tools">
      <button type="button" onClick={copy}>{notice==='已复制'?<Check size={14}/>:<Copy size={14}/>}复制对照单</button>
      <button type="button" onClick={downloadSheet}><Download size={14}/>下载对照单</button>
    </div>
    <span role="status">{notice||'含两段摘录、来源标识和读取时间。UTF-8 文本，省略网址。'}</span>
  </div>
  return <div className="nx-tools">
    <button title="复制这段文字" onClick={copy} aria-live="polite">{notice==='已复制'?<Check size={14}/>:<Copy size={14}/>}{notice||'复制'}</button>
    <button title="下载为文本文件" onClick={download}><Download size={14}/>下载</button>
  </div>
}
const stamp=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
type Props={
  turn:Turn|Live;canSave:boolean;disabled:boolean;save:(t:Turn,content:string)=>void
  onEdit?:(key:string,value?:string)=>void;edited?:string;latest?:boolean;needle?:string
  reuse?:(prompt:string)=>void;choices?:Choices
  watch?:(turn:Turn)=>void
}
export const ChatTurn=memo(function ChatTurn({turn,canSave,disabled,save,onEdit,edited,latest,needle,reuse,choices,watch}:Props){
  const done='key' in turn?turn:undefined
  const review=done&&webReview(done)
  const comparison=review&&review!=='legacy'&&review.comparison
  const plan=done?.workspace&&webTask(done.text)
  const pairRecord=done&&isComparisonRecord(done,!!plan&&plan.compare==='recent')
  const sheet=useComparisonSheet(pairRecord?done:undefined)
  // An old number or relative command must never become a fresh selection.
  const canReuse=!review&&!plan||plan&&plan.intent&&!plan.result&&!plan.file&&
    review&&review!=='legacy'&&!['verification','login','empty'].includes(review.state)&&!!choices?.drafts.length
  const computer='key' in turn?!!turn.workspace:turn.computer
  const [editing,setEditing]=useState(false)
  const original=done?.saved?.content??turn.output
  const text=done&&!done.saved&&edited!==undefined?edited:original
  const isDoc=turn.kind!=='answer'
  const personal=canSave&&!!done&&!done.saved&&!!done.proposal
  const title=turn.title
  const at=done?Date.parse(done.created):NaN
  return <article className="nx-turn" data-current-hit={needle?true:undefined}>
    <div className="nx-question">
      {done&&reuse&&canReuse&&<button type="button" onClick={()=>reuse(turn.text)} disabled={disabled} className="nx-reuse" title="将这条提问填入输入框" aria-label="重新编辑这条提问"><CornerDownLeft size={15}/></button>}
      <div className="nx-human">{done?.agency?.files?.map(file=><small key={file.name} className="nx-file-note">
        <FileText size={13}/>{file.name}</small>)}{highlight(turn.text,needle)}</div>
    </div>
    <div className="nx-bot">
      {mark(23)}
      <div className="nx-reply">
        <div className="nx-byline">
          <strong title={done?.model}>{computer?'电脑任务':done?.agency?'Nexus · DSH':'Nexus 管家'}</strong>
          {done&&!computer&&done.desk!=='general'&&<a href={'#/'+done.desk} title="打开对应工作台">{sources[done.desk]}<ArrowUpRight size={13}/></a>}
          {done&&Number.isFinite(at)&&<time dateTime={done.created}>{stamp.format(at)}</time>}
        </div>
        <Notes steps={turn.steps} refs={turn.refs} elapsed={done?.elapsed} agency={done?.agency}/>
        {!turn.output&&!done&&turn.steps.length<=1&&<div className="nx-pending" role="status">{turn.steps.at(-1)?.detail||'正在接收你的任务'}<i/><i/><i/></div>}
        {turn.steps.some(s=>s.title==='等待演示员推进时钟')&&<a className="nx-saved" href="#/sales">查看跟进进度<ArrowUpRight size={14}/></a>}
        {(!!turn.output||done)&&<div className={isDoc?'nx-document':'nx-answer'}>
          {isDoc&&<header>{turn.kind==='mail'?<Mail size={17}/>:<FileText size={17}/>}<b>{title}</b>
            {done?.saved?<span>已存私稿 · 未发送</span>:done&&<span>{edited!==undefined&&text!==original?'已编辑 · ':''}{turn.kind==='mail'?(personal?'待确认':'已有更新稿'):latest?'可继续修改':'历史版本'}</span>}</header>}
          {editing&&done&&!done.saved?<textarea className="nx-edit" autoFocus value={text} maxLength={4000}
            aria-label="编辑文稿" rows={Math.min(17,Math.max(6,text.split('\n').length+2))}
            disabled={disabled} onChange={e=>onEdit?.(done.key,e.target.value)}/>:
            comparison&&turn.refs.length===2&&!needle?<WebComparison pair={comparison} refs={turn.refs} ids={sheet?.ids}
              disabled={disabled} watch={done&&sheet&&watch?()=>watch(done):undefined}/>:
              <Prose text={text} writing={!done} needle={needle}/>}
          {review&&<WebReview review={review} choices={choices} disabled={disabled} reuse={reuse}/>}
          {done&&<div className="nx-bottom">
            {editing&&!done.saved?<div className="nx-tools">
              <button disabled={disabled} onClick={()=>{setEditing(false);onEdit?.(done.key)}}>还原</button>
              <button onClick={()=>setEditing(false)} disabled={disabled||!text.trim()}><Check size={14}/>完成编辑</button>
            </div>:<>
              {pairRecord?sheet?<Tools text={sheet.text} title={sheet.title} sheet/>:
                <span className="nx-web-export" role="status">{sheet===null?'摘录受限或核对未通过，无法导出对照单。':'正在核对可导出的内容…'}</span>:
                <Tools text={text} title={title}/>}
              {isDoc&&!done.saved&&(latest||personal)&&<button className="nx-edit-button" onClick={()=>setEditing(true)} disabled={disabled}><PenLine size={14}/>编辑</button>}
            </>}
            {personal&&<button className="nx-save" disabled={disabled||!text.trim()} onClick={()=>save(done,text.trim())}><Save size={14}/>保存到客户跟进</button>}
            {done.saved&&<a className="nx-saved" href="#/sales">查看客户跟进 · v{done.saved.version}<ArrowUpRight size={14}/></a>}
          </div>}
        </div>}
        {edited!==undefined&&text!==original&&!done?.saved&&<small className="nx-edit-tip">{latest?'继续改稿会沿用你的编辑。':''}手动修改仅在本页保留，{personal?'确认后才保存到客户跟进。':'离开前请复制或下载。'}</small>}
      </div>
    </div>
  </article>
})
