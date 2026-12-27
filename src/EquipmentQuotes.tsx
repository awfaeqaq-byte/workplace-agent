import {useId,useMemo,useRef,useState} from 'react'
import {FileUp,GitMerge,Undo2} from 'lucide-react'
import {equipmentKeys,mergeQuotes,type OfferRow} from '../shared/equipment-quote-merge.ts'
import {draftFileTypes,useDraftFiles} from './DraftFiles.tsx'
import {Overlay} from './ui.tsx'
import {workspaceOwner} from './workspace-intent.ts'
import './equipment-quotes.css'

type QuoteProps={text:string;scope:object;locked:boolean;apply:(text:string)=>void}
type Snapshot={text:string;scope:object;owner:object}
type Receipt=Snapshot&{prior:string;count:number}
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10)
const labels={ready:'可补入',rejected:'未采用',unmatched:'未匹配',conflict:'待核对',existing:'保留原价'}

function Row({item,target,chosen,toggle}:{item:OfferRow;target:string;chosen:boolean;toggle:()=>void}){
  const {source,group,record,id,state}=item
  return <li className="eq-row" data-state={state}>
    <div className="eq-title">
      <strong>{group}</strong>
      {state==='ready'?<label><input type="checkbox" checked={chosen} onChange={toggle} aria-label={'补入 '+group}/>{chosen?'补入':'跳过'}</label>:
        <b>{labels[state]}</b>}
    </div>
    <small>报价表第 {source} 条{id?' · '+id:''}{record?' → 台账第 '+record+' 条':''}</small>
    <div className="eq-change">
      <span>{item.priceField} <strong>{item.price||'未填'}</strong></span>
      {record&&<span>台账 · {target} <strong>{item.prior||'空缺'}{state==='ready'&&chosen?' → '+item.fill:''}</strong></span>}
    </div>
    <p>{item.reason}</p>
  </li>
}

function Preview({text,scope,locked,apply,original,close,keys}:Omit<QuoteProps,'apply'>&{
  original:Snapshot;close:()=>void;apply:(sheet:string,count:number)=>void;keys:string[]
}){
  const picker=useRef<HTMLInputElement>(null)
  const input=useId()
  const [raw,setRaw]=useState('')
  const [warn,show]=useState('')
  const [date,stamp]=useState(today)
  const [excluded,skip]=useState<Set<number>>(()=>new Set())
  const stale=()=>text!==original.text||scope!==original.scope||workspaceOwner()!==original.owner
  function edit(value:string){
    show('')
    stamp(today())
    setRaw(value)
    skip(new Set())
  }
  const files=useDraftFiles({form:'live',scope,text:raw,locked:locked||stale(),apply:edit,warn:show})
  const proposal=useMemo(()=>raw.trim()?mergeQuotes(original.text,raw,date,excluded):undefined,[original,raw,date,excluded])
  const blocked=locked||stale()||files.blocked
  const toggle=(n:number)=>skip(previous=>{
    const next=new Set(previous)
    if(next.has(n))next.delete(n)
    else next.add(n)
    return next
  })
  function commit(){
    if(blocked||stale()||!proposal?.csv||!proposal.count)return
    if(today()!==date){
      stamp(today())
      show('核对日期已变化，请重新检查报价期限再确认。')
      return
    }
    apply(proposal.csv,proposal.count)
  }
  const pending=proposal?proposal.items.length-proposal.count:0
  return <Overlay title="合并报价" sub={'本机核对 · '+date+'（北京时间）'} close={close} wide>
    <div className="eq-panel">
      <section className="eq-source">
        <div className="eq-title">
          <label htmlFor={input}>供应商报价表</label>
          <input hidden type="file" ref={picker} aria-label="选择报价文件" accept={draftFileTypes}
            onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void files.select(f)}}/>
          <button type="button" className="text-button" disabled={blocked} onClick={()=>picker.current?.click()}>
            <FileUp size={15}/>{files.reading?'读取中…':'导入报价文件'}
          </button>
        </div>
        <p>按 <strong>{keys.join(' + ')}</strong> 逐项匹配，列名与标识需和台账一致。</p>
        <textarea id={input} {...files.drop} value={raw} rows={raw?3:4} onChange={e=>edit(e.target.value)}
          disabled={locked||stale()} spellCheck={false} autoComplete="off"
          placeholder={'粘贴带表头的报价，或拖入 XLSX、CSV、TSV、JSON 文件。\n建议表头\n'+[...keys,'新机报价(元)','报价有效至','报价单号'].join(',')}/>
        <small>请提供有效至日期，或近 30 天的报价日期。每台只补一份，不换算汇率。</small>
      </section>
      {stale()?<p className="eq-notice" role="alert">原草稿或工作区已改变，请关闭后重新核对。</p>:
        (warn||proposal?.error)&&<p className="eq-notice" role="alert">{warn||proposal?.error}</p>}
      {!!proposal?.items.length&&<section className="eq-preview" aria-label="补价预览">
        <div className="eq-title">
          <strong role="status">已选 {proposal.count} 台</strong><small>共 {proposal.items.length} 条报价 · {pending} 条未采用</small>
        </div>
        <ul>{proposal.items.map(item=><Row key={item.source} item={item} target={proposal.field}
          chosen={!excluded.has(item.source)} toggle={()=>toggle(item.source)}/>)}</ul>
        {proposal.missing.length>0&&<p className="eq-lack">仍缺报价 · {proposal.missing.join('、')}</p>}
      </section>}
      <details className="eq-sheets"><summary>对照原台账{proposal?.csv?'与补价后的草稿':''}</summary>
        <label>原台账<textarea aria-label="原台账" rows={4} readOnly value={original.text} spellCheck={false}/></label>
        {proposal?.csv&&<label>合并后 · CSV<textarea aria-label="合并后 · CSV" rows={4} readOnly value={proposal.csv} spellCheck={false}/></label>}
      </details>
      <footer className="eq-actions">
        <p>只补空价和核价依据，草稿转为 CSV。确认后可撤回，再点「先试查一次」核算。</p>
        <div className="actions-row end">
          <button type="button" className="btn" onClick={close}>取消</button>
          <button type="button" className="btn primary" disabled={blocked||!proposal?.csv||!proposal.count}
            onClick={commit}>确认补入 {proposal?.count??0} 台</button>
        </div>
      </footer>
    </div>
    {files.dialog}
  </Overlay>
}

export function EquipmentQuotes({text,scope,locked,apply}:QuoteProps){
  const [active,open]=useState<Snapshot>()
  const [undo,restore]=useState<Receipt>()
  const keys=useMemo(()=>equipmentKeys(text),[text])
  const canUndo=()=>undo&&undo.owner===workspaceOwner()&&undo.text===text&&undo.scope===scope
  if(!keys.length&&!active)return null
  return <>
    <div className="eq-entry">
      <button type="button" className="text-button" disabled={locked}
        onClick={()=>open({text,scope,owner:workspaceOwner()})}><GitMerge size={15}/>合并报价</button>
      {canUndo()?<>
        <span role="status">已补 {undo?.count} 台 · 仅改草稿</span>
        <button type="button" className="text-button" disabled={locked}
          onClick={()=>{if(!locked&&undo&&canUndo()){apply(undo.prior);restore(undefined)}}}><Undo2 size={14}/>撤回本次补价</button>
      </>:<span>按{keys.join(' + ')}匹配，保留已有报价</span>}
    </div>
    {active&&active.owner===workspaceOwner()&&<Preview original={active} close={()=>open(undefined)} keys={keys}
      text={text} scope={scope} locked={locked} apply={(value,count)=>{
        if(locked||active.owner!==workspaceOwner()||active.scope!==scope||active.text!==text)return
        restore({...active,text:value,count,prior:active.text})
        open(undefined)
        apply(value)
      }}/>}
  </>
}
