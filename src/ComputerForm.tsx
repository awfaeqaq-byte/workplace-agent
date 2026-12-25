import {useState} from 'react'
import type {FormView,ReportRef} from '../shared/computer.ts'
import {redact} from '../shared/bridge.ts'
import {ComputerReport,bridgeLink,reportLabel} from './ComputerReport.tsx'
import {Confirm} from './ui.tsx'
import './computer-form.css'

export function ComputerForm({form,idle,human,run,sessionRev}:{form:FormView;idle:boolean;human:boolean;sessionRev:number;run:(data:object)=>Promise<boolean>}){
  const [reference,setReference]=useState('')
  const [memo,setMemo]=useState('')
  const [confirm,setConfirm]=useState('')
  const [report,setReport]=useState<ReportRef>()
  const p=form.preview
  const preview=p&&Date.now()<p.expires?p:undefined
  const clean=redact(memo)
  const allowed=idle&&/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/.test(reference)&&clean.length>=3&&clean.length<=240
  return <div className="cform">
    <div className="cform-row"><strong>{form.name}</strong>
      <small>{form.offline?'隔离演练 · 无外部网络':'已授权企业站点 · 仅当前岗位'}</small>
    </div>
    {preview?<div className="cform-summary">
      <small>来源 {form.source} → POST {form.destination}</small>
      {preview.report&&<small>本地依据 {reportLabel(preview.report)} · 版本变化后须重新选取</small>}
      <p>reference　{preview.reference}</p>
      <p>memo　{preview.memo}</p>
      <small>确认仅一次 · {new Date(preview.expires).toLocaleTimeString('zh-CN',{hour12:false})} 失效 · 动作号 {preview.id}</small>
      <div className="cform-row">
        <button className="btn primary" disabled={!idle} onClick={()=>setConfirm(preview.id)}>{form.offline?'核对离线登记':'核对企业提交'}</button>
        <button className="btn" disabled={!idle} onClick={()=>void run({op:'cancel'})}>取消本次预览</button>
      </div>
      {confirm===preview.id&&<Confirm title={form.offline?'只向本机演练站登记一次？':'仅向此企业地址提交一次？'}
        copy={form.destination+'　'+preview.reference+'　'+preview.memo+'　请确认目标和正文可披露。'+(form.offline?'本演练不会向外部系统发送。':'企业系统将收到字段、动作号与内容摘要。')}
        ok={form.offline?'确认离线登记':'确认提交一次'} close={()=>setConfirm('')} onConfirm={()=>{
          setConfirm('')
          void run({op:'approve',preview:preview.id,confirmed:true})
        }}/>}
    </div>:human?<small>你可以调整下方画面中的两个字段。交还管家后选择「回读当前表单」，原批准已失效。</small>:<>
      {idle&&<ComputerReport sessionRev={sessionRev} limit={240} current={memo} selected={report}
        use={(text,ref)=>{setMemo(text);setReport(ref)}}/>}
      {idle&&clean!==memo.trim()&&<small>脱敏后预览　{clean}</small>}
      {idle&&<form onSubmit={e=>{e.preventDefault();if(allowed)void run({op:'prepare',values:{reference,memo:clean},report})}}>
        <input aria-label="业务编号" autoComplete="off" placeholder="业务编号" value={reference} maxLength={40} onChange={e=>setReference(e.target.value.trim())}/>
        <input aria-label="登记说明" autoComplete="off" placeholder="工作说明，至少三个字" value={memo} maxLength={240} onChange={e=>setMemo(e.target.value)}/>
        <button className="btn primary" disabled={!allowed}>填写并预览</button>
      </form>}
      <div className="cform-row">
        <small>{form.result||'将打开 '+form.landing+'，查阅规则后填写。请勿输入个人信息或凭据。'}</small>
        {idle&&<button className="text-button" onClick={()=>void run({op:'preview'})}>回读当前表单</button>}
      </div>
      {form.receipt&&<b>核实回执　{form.receipt}</b>}
      {idle&&report&&<a className="text-button" href={bridgeLink(report)}>从同一行另办工单 · 需要单独批准</a>}
    </>}
  </div>
}
