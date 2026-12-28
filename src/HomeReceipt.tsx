import {useEffect} from 'react'
import {RefreshCw} from 'lucide-react'
import type {ReceiptView} from '../shared/bridge.ts'
import {Approval,approvable,ReceiptCard,type ReceiptCommand} from './BridgeReceipts.tsx'
import {useRuntimeRecord,type RecordSpec} from './useRuntimeRecord.ts'
import './bridge.css'

const receipt:RecordSpec<ReceiptView>={
  path:'/v1/bridge/receipt',identity:current=>current.entry,canConfirm:current=>approvable(current.entry),
  denied:'当前岗位已无法查看这项办理。',
  unavailable:'暂时无法核对办理结果。请刷新原动作号，避免重复提交。'
}

export function HomeReceipt({id,sessionRev}:{id:string;sessionRev:number}){
  const {view,show,error,busy,review,confirm,read,stale}=useRuntimeRecord<ReceiptView,ReceiptCommand>(receipt,id,sessionRev)
  useEffect(()=>{
    if(!view?.entry.previewReady)return
    const delay=Date.parse(view.entry.expires)-Date.now()
    const timer=setTimeout(()=>{
      confirm(undefined)
      show(old=>old?.entry.rev===view.entry.rev?{...old,entry:{...old.entry,previewReady:false}}:old)
    },Math.max(0,delay+10))
    return ()=>clearTimeout(timer)
  },[view,confirm,show])
  if(stale)return <p role="alert">工作区已切换，请重新打开任务。</p>
  return <section className="br-page br-home" aria-label="企业回执">
    <div className="br-line"><small>提交回执只确认对方收到了操作。工单办结或客户回复需另行核实。</small>
      <button className="text-button" type="button" onClick={()=>void read()} disabled={busy}>
        <RefreshCw size={14}/>刷新回执</button></div>
    {error?<p role="alert">{error}</p>:!view?<p role="status">正在读取这项办理…</p>:<>
      <ReceiptCard {...view} busy={busy} review={entry=>confirm(entry.rev)} send={cmd=>void read(cmd)}/>
      {busy&&<p role="status">正在核对这笔操作，请勿重复发起。</p>}
      {review===view.entry.rev&&view.service&&approvable(view.entry)&&
        <Approval entry={view.entry} service={view.service} close={()=>confirm(undefined)} submit={cmd=>void read(cmd)}/>}
    </>}
  </section>
}
