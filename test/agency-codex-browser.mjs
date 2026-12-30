// npm run build && node test/agency-codex-browser.mjs
// Exercise the normal model resolver, browser pairing and a real background
// worker. Only the disposable workbench's Codex binary is a fixture.
import assert from 'node:assert/strict'
import {openChatMenu} from './chat-menu.mjs'
import {randomUUID} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {withTestWorkbench} from './meeting-server.mjs'

const title='跟进本批次收据'
const notes='本轮复核发现 A-315 已签收。'
const goal='核实 A-315 是否签收并交付本人'
const result='A-315 有签收记录。'

await withTestWorkbench(async({pairHome,p,api,settled,btn,testDataDir})=>{
  const calls=join(testDataDir,'agency-calls')
  await writeFile(calls,'',{flag:'wx',mode:0o600})
  // Replace just the temporary chat responder, before opening any UI.
  await writeFile(join(testDataDir,'fixture.cjs'),`#!${process.execPath}
const fs=require('node:fs')
if(process.argv[2]==='login')process.exit(0)
const input=fs.readFileSync(0,'utf8')
const review=input.includes('你是独立复核人')
const observed=input.includes(${JSON.stringify(notes)})
const phase=review?'review':observed?'deliver':'read_source'
fs.appendFileSync(__dirname+'/agency-calls',phase+'\\n')
if(process.argv[2]!=='exec'||!process.argv.includes('read-only')||process.argv.includes('--image')||
  !input.includes(${JSON.stringify(goal)})||!input.includes('read_source'))process.exit(2)
if(review&&(!observed||!input.includes(${JSON.stringify(result)})))process.exit(3)
const response=review?
  {facts:['有签收记录'],recalculated:{},checks:[{finding:'与原文一致',status:'supported'}],verdict:'accept'}:
  {criteria:['按现有资料交付核查结果'],pending:[],expected:'如实记录核查进度',
    basis:observed?[{event:2,quote:'A-315'}]:[],
    action:observed?{op:'deliver',outcome:'complete',body:${JSON.stringify(result)}}:{op:'read_source'}}
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(response)}}))
console.log(JSON.stringify({type:'turn.completed'}))
`,{mode:0o700})
  const unpaired=await api('agency')
  assert.equal(unpaired.model,undefined)
  assert.match(unpaired.modelIssue??'',/配对/)
  for(const op of ['start','reply','preview','send','clearRule','dismiss']){
    await api('agency',{op},403)
  }
  await pairHome()
  const board=await api('agency')
  assert.match(board.model?.title??'',/Codex/,'已配对本机应可直接使用 Codex，未选中时不能提交资料')
  const {createdId}=await api('live',{op:'create',key:randomUUID(),
    input:{goal:title,notes,query:'',urls:[],everyMinutes:1440}})
  await settled(job=>job.id===createdId&&job.runs.length>0)
  const source=(await api('agency/sources')).sources.find(s=>s.job===createdId)
  const request={op:'start',id:randomUUID(),job:source.job,revision:source.revision,profile:board.model.profile,
    goal,dueAt:new Date(Date.now()+3600_000).toISOString(),updates:false,measure:false,confirmed:true}
  await api('agency',{...request,profile:'wrong-provider'},409)
  await api('agency',{...request,confirmed:false},422)
  await p.getByLabel('给管家发消息',{exact:true}).fill(goal)
  await openChatMenu(p)
  await btn('用已有职责办理').click()
  await p.getByRole('dialog').getByRole('button',{name:title,exact:true}).click()
  const scope=p.getByRole('region',{name:'交给个人助理'})
  await scope.getByText(board.model.title,{exact:false}).waitFor()
  assert.match(await scope.innerText(),/额度/)
  const confirm=scope.getByRole('button',{name:'确认委托'})
  assert.equal(await confirm.isDisabled(),true)
  await scope.getByRole('checkbox',{name:/我有权使用/}).check()
  assert.equal(await confirm.isEnabled(),true)
  assert.equal(await readFile(calls,'utf8'),'','查看职责和勾选授权尚不能请求推理')
  assert.deepEqual((await api('agency')).tasks,[])
  await confirm.click()
  const task=p.getByRole('region',{name:'个人助理委托'})
  await task.getByText(result,{exact:true}).waitFor({timeout:30000})
  const [item]=(await api('agency')).tasks
  assert.equal(item.status,'delivered')
  assert.equal(item.profile,board.model.profile)
  assert.equal(item.job,createdId)
  assert.equal(item.callCount,3)
  assert.deepEqual(item.operations.map(o=>o.op),['read_source','deliver'])
  assert.equal(item.delivered.body,result)
  assert.ok(item.delivered.id)
  await task.getByText('核查依据与交付回执').click()
  await task.getByText(item.delivered.id,{exact:false}).waitFor()
  assert.equal(await readFile(calls,'utf8'),'read_source\ndeliver\nreview\n')
  console.log('通过 · 本机配对后可用 Codex 委托，确认后读取资料，独立复核并交付本人回执')
},{codex:true})
