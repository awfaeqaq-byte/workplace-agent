import test from 'node:test'
import assert from 'node:assert/strict'
import type {EquipmentReview,EquipmentReviewItem} from '../shared/discovery.ts'
import type {LiveJob,LiveRun} from '../shared/live.ts'
import {readFile} from 'node:fs/promises'
import {rememberRun} from '../server/live/notebook.ts'
import {recheckLocalSource} from '../server/live/investigate.ts'
import {equipmentChange,equipmentLines} from '../shared/equipment-update.ts'

type Item=EquipmentReviewItem
function machine(group:string,difference:number|undefined,state:Item['quoteState']='dated',currency:'元'|'美元'='元'):Item{
  return {id:group+'-test-id',group,record:1,rows:4,dimensions:['可用性'],action:'补测停机',evidence:['停机记录'],gaps:[],quoteState:state,
    quoteKey:'raw-code-hidden',economics:{group,currency,missing:[],annualDifference:difference,mode:difference===undefined?'partial':'estimate',
    conclusion:'请核对限价',workings:['安装费按底稿核算']}}
}
const view=(...items:Item[]):EquipmentReview=>({total:items.length,omitted:0,invalidRows:0,groupBy:'机台',focusId:items[0].id,firstIds:[],
  reason:'先复核可用性',items})

test('车间改判 · 非焦点设备转为多支出，另一台记录换序或金额微动不重复提醒',()=>{
  const old=view(machine('甲',14000),machine('乙',18000))
  const stable=view(machine('乙',14000),machine('甲',11000))
  assert.equal(equipmentChange(old,stable),undefined)
  const next=view(machine('甲',15000),machine('乙',-66000))
  const note=equipmentChange(old,next)
  assert.match(note!,/1 台.*反转/)
  assert.doesNotMatch(note!,/甲|乙|66000|18000|test-id|raw-code/)
  assert.equal(next.items[0].revisionNote,undefined)
  assert.match(next.items[1].revisionNote!,/少支出.*多支出/)
  assert.equal(old.items[1].revisionNote,undefined)
  const lines=equipmentLines(next).join('\n')
  assert.match(lines,/乙[\s\S]*少支出.*多支出/)
  assert.match(lines,/安装费按底稿核算/)
  assert.doesNotMatch(lines,/raw-code|test-id/)
})
test('车间改判 · 失效、币种、条件试算和持平都不能简化成反转',()=>{
  const old=view(machine('甲',18000),machine('乙',-1600),machine('丙',300),machine('丁',-1260))
  const next=view(machine('甲',-18000,'conflict'),machine('乙',1600,'dated','美元'),machine('丙',0),machine('丁',-1000,'conditional'))
  const summary=equipmentChange(old,next)!
  assert.doesNotMatch(summary,/反转/)
  assert.match(next.items[0].revisionNote!,/冲突/)
  assert.match(next.items[1].revisionNote!,/币种/)
  assert.match(next.items[2].revisionNote!,/持平/)
  assert.match(next.items[3].revisionNote!,/条件/)
  const restored=view(machine('甲',18000),machine('乙',1600,'dated','美元'),machine('丙',0),machine('丁',-1000))
  assert.ok(equipmentChange(next,restored))
  assert.match(restored.items[0].revisionNote!,/重新/)
  assert.doesNotMatch(restored.items[0].revisionNote!,/已恢复正常|已购买/)
})
test('车间改判 · 覆盖范围缩水或出现重名时不跨设备作结论',()=>{
  const old=view(machine('甲',18000),machine('乙',-1600))
  const incomplete={...view(machine('甲',18000),machine('丙',1600)),omitted:3,total:5}
  assert.match(equipmentChange(old,incomplete)!,/未能逐台核对/)
  assert.match(equipmentLines(incomplete).join('\n'),/3 台.*未/)
  const duplicate=view(machine('乙',-2),machine('乙',1))
  assert.doesNotMatch(equipmentChange(old,duplicate)!,/反转/)
  assert.match(equipmentChange(old,undefined)!,/未能逐台核对/)
  assert.equal(equipmentChange(undefined,old),undefined)
  assert.equal(equipmentChange(old,structuredClone(old)),undefined)
})
test('车间改判 · 仅检查运行时，报告不列采购判断',()=>{
  const only={...view(machine('甲',18000),machine('乙',-1600)),costReview:false}
  assert.equal(equipmentChange(only,view(machine('甲',-18000),machine('乙',1600))),undefined)
  assert.doesNotMatch(equipmentLines(only).join('\n'),/限价|安装|报价/)
})

test('车间改判 · 实际后台调查，换新结论反转、保持、再反转和改换资料源',async()=>{
  const sample=await readFile(new URL('../docs/examples/equipment-inspection.csv',import.meta.url),'utf8')
  const first='2026-12-22T12:00:00.000Z'
  const job:LiveJob={id:'local',rev:1,goal:'巡检产线设备，核对换新成本和报价',status:'active',
    notes:sample,urls:[],query:'',createdAt:first,everyMinutes:15,nextAt:null,runs:[]}
  const round=async(notes:string)=>{
    job.notes=notes
    const run=await recheckLocalSource(job,AbortSignal.timeout(5000))
    if(job.sourceEpoch)run.sourceEpoch=job.sourceEpoch
    rememberRun(job,run)
    job.runs.unshift(run)
    return run
  }
  const one=await round(sample)
  assert.equal(one.discovery?.equipmentReview?.total,5)
  const west=(r:LiveRun)=>r.discovery?.equipmentReview?.items.find(i=>i.group.includes('西线')&&i.group.includes('AX-06'))
  const previous=west(one)
  assert.ok(previous)
  assert.ok(previous.economics.annualDifference!<0)
  // A counterquote for the west arm, not the highlighted east arm.
  const cheaper=sample.replaceAll('156000,有效,31000','27000,有效,31000')
  const two=await round(cheaper)
  assert.match(two.reassessment!,/1 台.*反转/)
  assert.match(two.attention!.text,/1 台.*反转/)
  assert.doesNotMatch(two.attention!.text,/AX-06|27000|西线/)
  assert.notEqual(two.signal,one.signal)
  assert.match(west(two)!.revisionNote!,/多支出.*少支出/)
  assert.equal(two.receipt,'notice')
  const count=job.book!.cases.length
  const same=await round(cheaper)
  assert.equal(same.signal,two.signal)
  assert.equal(job.book!.cases.length,count)
  assert.equal(same.receipt,'quiet')
  assert.equal(same.reassessment,undefined)
  const back=await round(sample)
  assert.match(back.attention!.text,/反转/)
  assert.notEqual(back.signal,one.signal)
  job.sourceEpoch='freshly-authorized-file'
  const replaced=await round(cheaper)
  assert.equal(replaced.reassessment,undefined)
  assert.equal(replaced.equipmentCycle,undefined)
})
