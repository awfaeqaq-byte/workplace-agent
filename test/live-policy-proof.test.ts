import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {LiveJob} from '../shared/live.ts'
import type {ProofCommand,PolicyProof} from '../shared/policy-proof.ts'
import {proofLines,policyBlockers} from '../shared/policy-proof.ts'
import {applyProof,readProofPage,retireProofs,reviseReview} from '../server/live/policy-proof.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {parseLive} from '../server/live/http.ts'
import {decideCase,rememberRun} from '../server/live/notebook.ts'
import type {Network} from '../server/live/sources.ts'

process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
process.env.NEXUS_LIVE_MODEL='0'
const scope='跨区设备租用',rule='第一条 适用于跨区设备租用。\n第二条 自2025年2月1日起生效。\n第三条 用户确认订单前，应同时看到费用明细及应付合计。'
const internal='1.4 用户确认订单前，应同时看到费用明细及应付合计。'
const names=['合同说明','费用详情','最后确认']
const release={environment:'production' as const,release:'F-882',publication:'生产单 DM-772',publishedAt:'2025-06-01T00:00:00Z',
  issuer:'云沼交易服务办公室',reference:'原件编号 YZ-472',authority:true}
async function current(text=rule,notes=internal){
  const j:LiveJob={id:randomUUID(),status:'active',rev:1,goal:'核查设备租用前的展示要求',createdAt:new Date().toISOString(),
    policy:{text,scope},notes,urls:[],query:'',runs:[],nextAt:null,everyMinutes:1440}
  const r=await investigateLive(j,new AbortController().signal)
  rememberRun(j,r);j.runs=[r]
  const p=r.policy!,clause=p.clauses.find(c=>c.topic==='应付合计')!.id
  const stamp={clause,version:p.version}
  j.policyReviews=[{...stamp,at:r.at,action:'checked',reason:'已逐条比对适用范围与时点。'}]
  const plan={...stamp,action:'plan' as const,...release,pages:names.map(name=>({name,required:['费用明细','应付合计']}))}
  const save=(cmd:ProofCommand,actor='legal')=>{
    assert.doesNotThrow(()=>parseLive({op:'policyProof',id:j.id,rev:j.rev,entry:cmd}))
    applyProof(j,cmd,actor)
    return j.policyProofs![0]
  }
  const shot=(page:string,content=page+' 用户确认前列明费用明细和应付合计。')=>({
    ...stamp,action:'snapshot' as const,page,content,release:release.release,consent:false,url:''
  })
  const confirm=(plan:PolicyProof,page:string)=>({...stamp,action:'confirm' as const,page,digest:plan.pages.find(x=>x.name===page)!.snapshot!.digest,reason:'核对本页可见内容、版本和操作顺序。'})
  const verify=(pages=names)=>{
    for(const page of pages){
      const saved=save(shot(page))
      save(confirm(saved,page))
    }
  }
  const finish={...stamp,action:'complete' as const,reason:'本版各页上线后已逐项复验。'}
  return {j,p,stamp,plan,save,shot,confirm,verify,finish}
}
test('A9 必检表、版本和人工逐页依据都有效时才允许完成，更新页面后自动撤销原办结',async()=>{
  const {j,p,stamp,plan,save,shot,confirm,verify,finish}=await current()
  const first=save(plan)
  verify(names.slice(0,2))
  assert.throws(()=>save(finish),/最后确认/)
  assert.throws(()=>save({...plan,pages:plan.pages.slice(0,2)}),/删除/)
  const page=names[2]
  for(const data of ['最后确认 只有费用明细','最后确认 费用明细、未显示应付合计','最后确认 支付后展示费用明细、应付合计',shot(names[0]).content]){
    const x=save(shot(page,data))
    assert.ok(x.pages[2].snapshot!.blocked.length>0,data)
    assert.throws(()=>save(confirm(x,page)),/快照/)
    assert.throws(()=>save(finish))
  }
  const stale=confirm(first,page)
  save(shot(page))
  assert.throws(()=>save(stale))
  assert.throws(()=>save(finish),/人工/)
  save(confirm(first,page))
  assert.ok(save(finish).completed)
  assert.equal(policyBlockers(j,p,first).length,0)
  assert.match(proofLines(j,p).join(' '),/本版页面验收记录/)
  const t=Date.now()
  j.book!.cases=[{key:randomUUID(),changedAt:new Date(t).toISOString(),state:'tracking',title:'页面复核',proposedAt:new Date(t).toISOString(),
    expiresAt:new Date(t+9000000).toISOString(),origin:'proof',basis:[]}]
  const c=j.book!.cases[0]
  const close={op:'case' as const,action:'close' as const,id:j.id,rev:j.rev,key:c.key,receipt:'已核对系统凭证 457'}
  decideCase(j,close)
  assert.equal(c.state,'closed')
  save(shot(page,'最后确认缺少应付合计'))
  assert.equal(c.state,'tracking')
  assert.throws(()=>decideCase(j,close),/核实/)
  assert.equal(first.completed,undefined)
  verify([page])
  assert.ok(save(finish).completed)
  reviseReview(j,stamp.clause,new Date().toISOString())
  assert.equal(first.completed,undefined)
  assert.ok(first.pages.every(p=>!p.snapshot?.confirmation))
})
test('一律不能用测试环境、待核或草案、未发布、未复核、错误身份与有冲突的制度通过正式验收',async()=>{
  for(const [text,notes] of [[rule+'本规定已经废止。',internal],['征求意见稿\n'+rule,internal],
      [rule.replace('2025','2098'),internal],[rule+'有效期至2025年9月30日。',internal],[rule,'付款后提供应付合计。']]){
    const {plan,save,verify,finish}=await current(text,notes)
    save(plan);verify()
    assert.throws(()=>save(finish),text)
  }
  const {j,plan,save,verify,finish,shot}=await current()
  for(const patch of [{environment:'test' as const},{authority:false},{publication:'未发布'},{issuer:'发布单位待核'},
      {publishedAt:'2098-06-01T00:00:00Z'}]){
    save({...plan,...patch})
    verify()
    assert.throws(()=>save(finish),JSON.stringify(patch))
  }
  save(plan)
  assert.throws(()=>save(shot('费用详情'),'guest'))
  assert.throws(()=>save(shot('费用详情'),'buyer'))
  assert.throws(()=>save({...shot('费用详情'),release:'F-883'}))
  assert.throws(()=>save({...plan,version:'a'.repeat(24)}))
  verify();j.policyReviews=[]
  assert.throws(()=>save(finish),/核对文字/)
  retireProofs(j,new Date().toISOString(),'已切换版本')
  assert.throws(()=>save(finish))
})
test('公开页需独立授权，只读单站，隐藏文字不算，读取失败不能沿用成功记录',async()=>{
  const {j,plan,save,verify,finish,shot,confirm}=await current()
  const page=names[1],item=save(plan)
  verify()
  save(finish)
  const captured:string[]=[]
  let code=200,visible=true
  const net:Network={resolve:async()=>['93.184.216.34'],read:async(url,ip,method)=>{
    captured.push(method+' '+url.href)
    return {status:code,headers:{'content-type':'text/html'},body:Buffer.from('<div>费用详情、费用明细</div><b '+(visible?'':'hidden')+'>应付合计</b>')}
  }}
  const request={...shot(page,''),url:'https://billing.example.org/receipt',consent:true}
  for(const url of ['https://127.0.0.1/private','http://public.org/','https://public.org/token?k=abcd']){
    await assert.rejects(readProofPage(j,{...request,url},'legal',net))
  }
  await assert.rejects(readProofPage(j,{...request,consent:false},'legal',net))
  assert.equal(captured.length,0)
  async function update(){
    const result=await readProofPage(j,request,'legal',net)
    applyProof(j,request,'legal',result)
  }
  visible=false
  await update()
  assert.equal(item.completed,undefined)
  assert.throws(()=>save(confirm(item,page)))
  visible=true
  await update()
  save(confirm(item,page))
  save(finish)
  assert.ok(item.completed)
  code=503
  await update()
  assert.equal(item.completed,undefined)
  assert.throws(()=>save(finish))
  assert.deepEqual(captured,Array(3).fill('GET '+request.url))
})
test('A9 同页后文反例和明确撤版阻止确认，不能只看首处命中',async()=>{
  const {plan,save,shot,confirm,verify,finish}=await current()
  const page=names[2]
  save(plan)
  verify()
  assert.ok(save(finish).completed)
  for(const tail of ['实际用户界面未显示应付合计。','应付合计：暂未提供。','当前正式版本已撤销。','本次上线已回滚。','本页已下线。','发布版本号说明。当前版本 F-882 已停用。']){
    const content=page+' 用户确认前列出费用明细和应付合计。'+tail
    const current=save(shot(page,content))
    assert.ok(current.pages[2].snapshot!.blocked.length,tail)
    assert.equal(current.completed,undefined)
    assert.throws(()=>save(confirm(current,page)),/快照/)
    assert.throws(()=>save(finish))
    // Simulate a persisted clean verdict from an older build.
    current.pages[2].snapshot!.blocked=[]
    assert.throws(()=>save(confirm(current,page)),/快照/)
  }
  const good=save(shot(page,page+' 确认前同时列出费用明细和应付合计。核对费用明细和应付合计后提交。旧版已撤销。'))
  save(confirm(good,page))
  assert.ok(save(finish).completed)
  save({...plan,publication:'本次发布已回滚。'})
  const retired=save(shot(page))
  assert.throws(()=>save(confirm(retired,page)),/快照/)
})
