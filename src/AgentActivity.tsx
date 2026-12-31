import {Bot,ShieldCheck,Workflow} from 'lucide-react'
import type {Engine} from '../shared/chat.ts'
import type {Live} from './ChatTurn.tsx'

type Stage={
  id:'understand'|'tools'|'review'
  name:string
  detail:string
  state:'idle'|'active'|'blocked'
  icon:typeof Bot
}

export function AgentActivity({engine,pending,compact=false}:{engine:Engine;pending?:Live;compact?:boolean}){
  const unavailable=engine.state==='missing'||engine.state==='error'
  const currentStep=pending?.steps.at(-1)
  const stages:Stage[]=[
    {id:'understand',name:'Nexus 管家',icon:Bot,
      detail:pending?'正在理解需求':unavailable?'等待模型连接':'等待你的指令',
      state:pending?'active':unavailable?'blocked':'idle'},
    {id:'tools',name:'资料与工具',icon:Workflow,
      detail:currentStep?.title??'按需协作',state:currentStep?'active':'idle'},
    {id:'review',name:'核对与交付',icon:ShieldCheck,
      detail:pending?.output?'正在整理结果':'完成后交给你',state:pending?.output?'active':'idle'},
  ]
  return <div className={'nx-agent-activity'+(compact?' nx-agent-compact':'')} aria-label="管家协作状态">
    {stages.map(({id,name,detail,state,icon:Icon},index)=><div className="nx-agent-fragment" key={id}>
      <div className="nx-agent-stage" data-stage={id} data-state={state}>
        <span className="nx-agent-icon"><Icon size={compact?15:17} aria-hidden/></span>
        <span className="nx-agent-copy"><strong>{name}</strong><small role={state==='active'?'status':undefined}>{detail}</small></span>
      </div>
      {index<stages.length-1&&<span className="nx-agent-link" data-active={state==='active'||undefined} aria-hidden/>}
    </div>)}
  </div>
}
