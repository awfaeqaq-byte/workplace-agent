import {ArrowUpRight,Boxes,ChartNoAxesColumn,FileSearch,Ratio} from 'lucide-react'
import {examples,type Draft} from './studio-client.ts'
import './studio-examples.css'

const options=[
  ['按产线汇总停机时长','对比三条产线停机的总分钟数',ChartNoAxesColumn,'mint'],
  ['核算交付缺口','逐项核对需求和已确认的数量',Boxes,'indigo'],
  ['试算加权合格率','用每批实际产量计算整体合格率',Ratio,'clay'],
  ['核对交付承诺','从业务消息中找出待确认事项',FileSearch,'leaf']
] as const

export function StudioExamples({compact,busy,model,fill}:{
  compact?:boolean;busy:boolean;model:boolean;fill:(sample:Partial<Draft>)=>void
}){
  return <section aria-label="委托示例" className={compact?'st-tries':'st-starters'}>
    {compact?<span>填入示例</span>:<header><h3>从示例开始</h3><small>只填入，待你确认</small></header>}
    {options.map(([name,hint,Icon,color])=>{
      const blocked=examples[name].mode==='summarize'&&!model
      return <button type="button" key={name} aria-label={name} disabled={busy}
        onClick={()=>fill(examples[name])} title={hint+(blocked?'，需要模型':'')}>
        {!compact&&<span className={'st-try-icon '+color}><Icon size={18} strokeWidth={1.8}/></span>}
        <span className="st-try-copy"><b>{name}{blocked&&<em>需模型</em>}</b>
          {!compact&&<small>{hint}</small>}</span>
        <ArrowUpRight size={15} aria-hidden="true"/>
      </button>
    })}
    {!compact&&<p>首次提交后，这里会显示进度和结果。关闭网页后，本机服务会继续处理。</p>}
  </section>
}
