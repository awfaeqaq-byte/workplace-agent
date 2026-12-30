// Only readings with explicit units can be compared. A unit marked per year
// is reduced to a monthly amount by the same code in preview and inspection.
import type {Economics} from './discovery.ts'
import type {SpecReading} from './equipment-spec.ts'
import {equipmentPrice,nonCurrentPrice,norm,day,currencyOf} from './equipment-quote-terms.ts'

export const fmt=(n:number)=>Number(n.toFixed(4)).toLocaleString('zh-CN',{maximumFractionDigits:4})
export const costLabels={
  price:'新设备报价',resale:'旧机可变现残值',setup:'安装调试费',switch:'切换停机损失',
  loss:'现有月停机损失',care:'现有月维护费',newLoss:'新机月停机损失',newCare:'新机月维护费'
}
export type Charge=keyof typeof costLabels
export type Amount={value:number;currency:Economics['currency'];source:number;label:string;field:string}
export const hourly=/每小时|[/／]小时/
export const included=/(?:不包含|不包括|不含|未含|包含|包括|含|已计入)(?!税|增值税)/
export const replacement=/新机|新设备|新机械臂|新购|换新后|更换后|替换后/
export const projected=(field:string)=>/计划|预算|预测|目标|估计|预估|预计|上限|下限|假设|模拟/.test(
  field.replace(/非计划|计划外/g,''))
// Only a present disposal amount offsets the purchase. A book value, a
// percentage or the expected residual at the end of the term is not cash today.
const resale=/^(?:当前|本期|最新)?(?:旧机|旧设备|旧机械臂|现有设备|原设备|原机|设备|机械臂)?(?:当前|当期)?(?:可实现|可回收|可兑现|可变现|实际|即时|净)?(?:残值|剩余价值|回收价|转售价|处置收入|处置净收入)(?:金额)?$/
const moneySuffix=/(?:\((?:万元|美元|元)\)|\[(?:万元|美元|元)\]|\/?(?:万元|美元|元))$/
export function resaleIssue(cols:string[],row:string[],today:string,metrics:SpecReading[]){
  for(const [i,col] of cols.entries()){
    const match=norm(col).match(/^(.+?)(状态|是否可变现|是否可兑现|有效至|有效期至?|失效日|币种|货币)$/)
    if(!match||!resale.test(match[1]))continue
    const field=match[2],value=norm(row[i])
    if(field==='币种'||field==='货币'){
      const declared=currencyOf(value)
      if(!declared||metrics.some(m=>charge(m.field)==='resale'&&amount(m,1)?.currency!==declared))
        return '残值币种不明确或与金额单位不符，请先核实回收价。'
    }else if(field==='状态'||field.startsWith('是否')){
      if(!/^(?:已确认|已核实|已核价|有效|可变现|可兑现|是|1|true|yes)$/.test(value))
        return '旧机残值能否兑现尚未核实，请确认当前的净回收额。'
    }else{
      const end=day(value)
      if(!today||!end||end<today||field==='失效日'&&end===today)
        return '旧机残值已失效或期限不明，请重新核对回收价。'
    }
  }
}
export function charge(field:string):Charge|undefined{
  // Qualifiers describe what is in a total. They do not change a price
  // into an installation fee or a downtime loss into a maintenance charge.
  const label=field.split(included,1)[0]
  if(hourly.test(label)||/每分钟|[/／]分钟/.test(label))return
  const newer=replacement.test(label)
  if(nonCurrentPrice(field))return
  if(equipmentPrice(label))return 'price'
  if(/账面|折旧/.test(label))return
  if(resale.test(norm(field).replace(moneySuffix,'')))return 'resale'
  if(/切换|实施|安装|调试|改造|搬迁|换机/.test(label)&&!/月|年/.test(label)){
    if(/损失|停产|停机/.test(label))return 'switch'
    if(/费|成本|投入/.test(label))return 'setup'
  }
  if(!/月|年/.test(label)||/节省|减少|可避免|减免|每班|单班|每次/.test(label)||!newer&&projected(label))return
  if(/停机损失|停产损失|停工损失|宕机损失/.test(label))return newer?'newLoss':'loss'
  if(/维保|保养|维修|维护/.test(label)&&/费|成本|支出/.test(label))return newer?'newCare':'care'
}
export function amount(m:SpecReading,source:number,rate=false):Amount|undefined{
  const field=m.field.split(included,1)[0]
  const declared=m.field.match(/[（(](万元|美元|元)[/／](?:月|年|小时)[）)]$/)?.[1]
  if(declared&&m.unit&&declared!==m.unit)return
  const unit=m.unit||declared||''
  if(!['元','万元','美元'].includes(unit)||m.value<0)return
  const once=['price','resale','setup','switch'].includes(charge(m.field)??'')
  if(once&&/每[天日月年]|[/／](?:天|日|月|年|小时|分钟)|月租|年租/.test(m.field))return
  if(hourly.test(field)!==rate)return
  const year=!once&&!rate&&/年/.test(field)
  if(year&&/月/.test(field))return
  const value=m.value*(unit==='万元'?10000:1)/(year?12:1)
  if(value>Number.MAX_SAFE_INTEGER)return
  return {value,currency:unit==='美元'?'美元':'元',source,field:m.field,
    label:'['+source+'] '+m.field+' '+fmt(m.value)+unit+(year?' ÷ 12':'')}
}
