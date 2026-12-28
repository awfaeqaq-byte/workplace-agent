import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {investigateCrm} from '../server/live/research-crm.ts'
import {day,iso,online} from '../server/live/research-crm-table.ts'
import {rememberRun} from '../server/live/notebook.ts'
import {crmHeaders,noticeHeaders} from '../shared/research-crm.ts'
import type {LiveJob} from '../shared/live.ts'

const date=(ago:number)=>iso(Date.now()+8*3600000-ago*day)
const party='模拟工艺研究所',region='华东',topic='精密加工'
const row=(status:string,id=1,ago=1)=>['IN-'+id,'PR-'+id,'C-1',party,region,date(ago),status,topic,'直访'].join('\t')
const article=(status:string)=>['公示栏','PR-1',party,region,date(1),status,topic].join('\t')
const notices=(...states:string[])=>[noticeHeaders.replaceAll(',','\t'),...states.map(article)].join('\n')
function job(inquiry:string,...states:string[]):LiveJob{
  return {id:randomUUID(),goal:'核对本岗销售跟进',notes:[crmHeaders.replaceAll(',','\t'),row(inquiry)].join('\n'),
    urls:[],query:'',everyMinutes:60,status:'active',createdAt:new Date().toISOString(),rev:1,nextAt:null,runs:[],
    crm:{confirmed:true,source:'合成批次',complete:true,publications:notices(...states)}}
}
async function check(j:LiveJob){
  const result=await investigateCrm(j,AbortSignal.timeout(3000))
  rememberRun(j,result)
  j.runs.unshift(result)
  return result.discovery!.crm!
}

test('CRM · 只有明确的确认状态和公告类型才能在附带否定说明时继续，保留原始凭据',async()=>{
  for(const [inquiry,notice] of [
    ['已确认（未撤回）','公开招标（尚未撤销）'],
    ['有效，未撤单','已发布；未终止'],
    ['已核实且未取消','采购公告 (没有被撤回)'],
    ['未作废、已成交','扩产公告（未撤回、未更正）'],
    ['已确认（未 撤回）','招标公告（本项目未取消）'],
    ['确认 未撤单','未被撤回 已发布'],
    ['已确认并未撤回','招标公告并未取消'],
    ['confirmed / 未撤销','扩建公告，并未取消']
  ]){
    const j=job(inquiry,notice)
    const crm=await check(j)
    assert.equal(crm.audit?.[0].status,inquiry)
    assert.equal(crm.audit?.[0].bucket,'current',inquiry)
    assert.equal(crm.projects[0].state,'linked',notice)
    assert.match(crm.projects[0].draft!,/PR-1/)
    assert.deepEqual(crm.projects[0].rows,['[1] 第 2 行'])
    assert.ok(j.runs[0].evidence[1].excerpt.includes(notice))
    assert.deepEqual(crm.withheld,[])
    assert.equal(j.book?.withheldProjects,undefined)
  }
})
test('CRM · 同一确认状态的否定附注不造成重复冲突或刷新批次，不同阶段仍需核实',async()=>{
  const j=job('已确认','采购公告')
  const original=await check(j)
  j.notes+='\n'+row('已确认（未撤回）')
  const repeated=await check(j)
  assert.equal(repeated.duplicates,1)
  assert.equal(repeated.audit?.[1].status,'已确认（未撤回）')
  assert.equal(repeated.batch,original.batch)
  assert.equal(repeated.projects[0].state,'linked')
  j.notes+='\n'+row('已成交')+'\n'+row('已确认',2)
  const disputed=await check(j)
  assert.equal(disputed.audit?.[0].bucket,'conflict')
  assert.equal(disputed.projects[0].state,'ambiguous')
  assert.equal(disputed.projects[0].draft,undefined)
})
test('CRM · 单独否认撤回、待核或疑问不确认询盘，不将暂时无结论的公告写入拦截历史',async()=>{
  for(const status of ['未撤回','尚未撤销','并未取消','无需撤回','是否撤回？','未确认撤回','待核实','没有收到撤销通知']){
    const inquiry=await check(job(status,'招标公告'))
    assert.equal(inquiry.excluded,1,status)
    assert.equal(inquiry.projects[0].draft,undefined,status)
    const j=job('已确认',status)
    const crm=await check(j)
    assert.equal(crm.projects[0].state,'ambiguous',status)
    assert.equal(crm.projects[0].draft,undefined)
    assert.deepEqual(crm.withheld,[])
    j.crm!.publications=notices('招标公告')
    assert.equal((await check(j)).projects[0].state,'linked')
  }
  for(const status of ['已发布，可能撤回','招标公告（撤回申请中）','拟撤回','是否已撤销','已发布（并非未撤回）',
    '是否 撤回','未 撤回','已撤销（待核）','撤回 申请中','已终止，消息待核实。','待确认：已废标',
    '已作废？','（传闻）已取消','已撤销，是否属实尚未确认','已终止，待重新核实','已撤销，需再次确认']){
    const crm=await check(job('已确认',status))
    assert.equal(crm.projects[0].state,'ambiguous',status)
    assert.deepEqual(crm.withheld,[])
  }
})
test('CRM · 同一状态中明确终止和不同来源的撤销优先，旧稿失效，历史轮换后仍不恢复',async()=>{
  for(const states of [['已撤回'],['已发布，未撤销，但已终止'],['已更正','公开招标（未撤回）'],
    ['采购公告（未终止）','撤销公告'],['未取消，已作废'],['公告已撤回，未终止'],
    ['已撤销，恢复时间待确认'],['已废标，预计二次招标'],['已发布，但已作废。'],
    ['招标公告已撤销，拟于下月重发'],['已终止（后续计划待定）'],['已取消。重新发布的日期待核实。']]){
    const j=job('已确认','公开招标')
    assert.ok((await check(j)).projects[0].draft)
    j.crm!.publications=notices(...states)
    const crm=await check(j)
    assert.equal(crm.projects[0].state,'blocked',states.join(' / '))
    assert.equal(crm.projects[0].draft,undefined)
    assert.ok(j.runs[0].reassessment)
    assert.equal(j.runs[0].replaces,j.runs[1].signal)
    assert.equal(j.book?.withheldProjects?.length,1)
    j.runs=[]
    j.crm!.publications=notices('公开招标（未撤销）')
    assert.equal((await check(j)).projects[0].state,'blocked')
  }
})
test('CRM · 两期计数使用同一确认规则，矛盾的状态保留在逐行核对中',async()=>{
  const j=job('已确认（未撤回）','采购公告')
  for(let i=2;i<=10;i++)j.notes+='\n'+row('有效，未撤单',i,i<=5?i:90+i)
  const totals=await check(j)
  assert.deepEqual([totals.previous?.total,totals.current?.total,totals.excluded],[5,5,0])
  j.notes=j.notes.replace('已确认（未撤回）','已确认，但已撤回')
  const conflict=await check(j)
  assert.equal(conflict.audit?.[0].bucket,'conflict')
  assert.equal(conflict.trend,'unknown')
  assert.equal(conflict.projects[0].draft,undefined)
  assert.equal(conflict.withheld.length,0)
})
test('CRM · 网络原文按同一句中的明确标签核对，否定仅修饰一项行动',async()=>{
  const lead='项目编号：PR-1，采购人：'+party+'，地区：'+region+'，发布日期：'+date(1)+'，主题：'+topic+'，'
  for(const [text,expected] of [['状态：公开招标，尚未撤回','linked'],['状态：招标公告（未撤回）','linked'],
    ['未撤回','ambiguous'],['状态：未撤回','ambiguous'],['状态：招标公告，是否撤回？','ambiguous'],
    ['状态：采购公告，未撤回但已终止','blocked'],['未撤销，已更正','blocked'],
    ['状态：已撤销，恢复时间待确认','blocked'],['状态：已撤销，消息待确认','ambiguous']]){
    const news=online(lead+text+'。','合成网页')
    assert.equal(news.length,1)
    const crm=await check(job('已确认',news[0].status))
    assert.equal(crm.projects[0].state,expected,text)
  }
})
test('CRM · 网络原文核对同句全部状态标签，兼容重复及互补标签，不按先后顺序择取冲突值',async()=>{
  const lead='项目编号：PR-1，采购人：'+party+'，地区：'+region+'，发布日期：'+date(1)+'，主题：'+topic+'，'
  for(const [a,b,expected] of [
    ['状态：已发布','状态：未发布','ambiguous'],
    ['状态：已发布','状态 ：未发布','ambiguous'],
    ['状态：公开招标','公告类型：无效','ambiguous'],
    ['公告类型：扩产公告','公告类型：采购公告','ambiguous'],
    ['状态：已发布','状态：已发布（未撤回）','linked'],
    ['公告类型：招标公告','状态：未取消','linked'],
    ['公告类型：公开招标','状态：已发布','linked'],
    ['公告类型：采购公告','状态：已终止','blocked']
  ]){
    for(const text of [a+'，'+b,b+'；'+a]){
      const news=online(lead+text+'。','合成网页')
      assert.equal(news.length,1)
      const crm=await check(job('已确认',news[0].status))
      assert.equal(crm.projects[0].state,expected,text)
      assert.equal(!!crm.projects[0].draft,expected==='linked',text)
      assert.equal(crm.withheld.length,expected==='blocked'?1:0,text)
    }
  }
})
