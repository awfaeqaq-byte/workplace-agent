import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import fastify from 'fastify'
import type {Pool} from 'pg'
import type {Context} from '../server/store.ts'
import {RuntimeTurns} from '../server/runtime/turns.ts'

// The CLI fixture validates what the model would receive. No credentials,
// database, browser or external site are required.
const cli='#!'+process.execPath+'\n'+String.raw`
if(process.argv[2]==='login')process.exit(0)
const prompt=require('node:fs').readFileSync(0,'utf8')
const messages=JSON.parse(prompt.trim().split('\n').at(-1))
const {goal,context,page}=JSON.parse(messages.at(-1).content)
if(!page&&/PRIVATE|@e23/.test(messages.at(-1).content))process.exit(1)
const q=context.clarification
if(context.recent.length||q?.view)process.exit(1)
let action='none',target=''
if(goal==='帮我挑一门课'){
  action='ask'
  target='想看哪种课程？'
}else if(goal==='滑雪'){
  if(q?.goal!=='帮我挑一门课'||q.question!=='想看哪种课程？')process.exit(1)
  action=page?'ask':'read'
  target=page?'双板还是单板？':''
}else if(goal==='单板'){
  if(q?.goal!=='滑雪'||q.question!=='双板还是单板？')process.exit(1)
  action='read'
}else if(q)process.exit(1)
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({action,target})}}))
console.log(JSON.stringify({type:'turn.completed'}))
`

test('首次选择、实际浏览后连续追问均只传给下一轮，客户端与历史接口不暴露内部状态',
  {skip:process.platform!=='darwin',timeout:15000},async t=>{
    await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-question-'))
    const bin=join(dir.path,'mock.cjs')
    await writeFile(bin,cli,{mode:0o700,flag:'wx'})
    const env=process.env
    t.after(()=>{process.env=env})
    process.env={...Object.fromEntries(Object.entries(env).filter(([k])=>!k.startsWith('NEXUS_'))),
      NEXUS_DATA_DIR:dir.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:bin,CODEX_HOME:dir.path}
    const {localRoot}=await import('../server/postgres.ts')
    assert.equal(localRoot,dir.path)
    const {registerDesktop}=await import('../server/desktop/http.ts')
    const {LocalDesktopBrowser}=await import('../server/desktop/browser.ts')
    const view=randomUUID(),thread=randomUUID()
    const browser=LocalDesktopBrowser.prototype,turns=RuntimeTurns.prototype
    t.mock.method(browser,'position',async()=>'https://www.bilibili.com/?PRIVATE')
    t.mock.method(browser,'hasFrame',(id:string)=>view===id)
    t.mock.method(browser,'frame',async()=>({view}))
    t.mock.method(browser,'playback',async()=>undefined)
    t.mock.method(browser,'observe',async()=>({state:'seen',host:'www.bilibili.com',title:'课程',
      text:'PRIVATE',links:[{ref:'@e23',label:'课程'}]}))
    t.mock.method(turns,'get',async()=>undefined)
    t.mock.method(turns,'step',async()=>{})
    t.mock.method(turns,'accept',async()=>({replayed:false}))
    t.mock.method(turns,'finish',async(_s:Context,id:string,state:string,step:string)=>({id,state,step}))
    const app=fastify()
    const account:Context={tenant:randomUUID(),actor:'director',rev:1}
    const manager=registerDesktop(app,{} as Pool,async()=>account,()=>true,'fixture')
    assert.ok(manager)
    try{
      const origin=await app.listen({host:'127.0.0.1',port:0})
      const post=async(data:object)=>{
        const response=await fetch(origin+'/v1/chat/desktop',{method:'POST',body:JSON.stringify(data),headers:{
          origin,'content-type':'application/json','sec-fetch-site':'same-origin',
          'x-session-revision':'1','x-workspace-scope':'fixture'
        }})
        assert.equal(response.status,200)
        return await response.json()
      }
      const choose=async(goal:string)=> (await post({op:'choose',thread,view,goal})).choice
      assert.deepEqual(await choose('帮我挑一门课'),{op:'ask',reply:'想看哪种课程？'})
      const {ticket}=await post({op:'state'})
      const first=await choose('滑雪')
      assert.equal(first.action,'read')
      const output=await post({op:'agent',view,proposal:first.proposal,ticket,confirmed:true,
        interactive:true,operationId:randomUUID()})
      assert.equal(output.task.step,'incomplete')
      assert.equal(output.reply,'双板还是单板？')
      assert.doesNotMatch(JSON.stringify(output),/questionView|PRIVATE|@e23|clarification/)
      assert.deepEqual(await manager.recent(account,thread),[])
      assert.equal((await choose('单板')).action,'read')
      assert.equal(await choose('聊个别的'),null)
    }finally{await app.close()}
  })
