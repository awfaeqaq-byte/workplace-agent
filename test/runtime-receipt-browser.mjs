// Disposable PostgreSQL and an independent loopback-only ticket service.
// A lost browser response must not result in a second outgoing submission.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import pg from 'pg'
import {openTicketService} from '../scripts/ticket-bridge.mjs'
import {withTestWorkbench} from './meeting-server.mjs'

const secret=randomBytes(32).toString('hex')
const service=await openTicketService({secret})
try{
  await withTestWorkbench(async({p,root,api,btn,pairHome,settled,testDataDir,clip,ctx})=>{
    assert.ok(testDataDir.startsWith(resolve('.local/research-db-')))
    process.env.NEXUS_DATA_DIR=testDataDir
    const {localRoot,connection}=await import('../server/postgres.ts')
    assert.equal(localRoot,testDataDir)
    const db=new pg.Client({...await connection(),application_name:'isolated receipt browser test'})
    const writes=[],reads=[]
    p.on('request',r=>{
      if(!r.url().startsWith(root+'/v1/'))return
      ;(r.method()==='GET'?reads:writes).push(r.url().slice(root.length))
    })
    await pairHome()
    await btn('任务进度').waitFor()
    const input=p.getByLabel('给管家发消息',{exact:true})
    const draft='这是留在对话框里的另一件事'
    await input.fill(draft)
    const created=await api('live',{op:'create',key:randomUUID(),input:{
      goal:'复核维修安排',notes:'仅限主管查验的底稿',urls:[],query:'',everyMinutes:1440
    }})
    const work=await settled(j=>j.id===created.createdId)
    const preview=async(target,message)=>{
      const result=await api('bridge',{op:'preview',job:work.id,rev:work.rev,kind:'ticket_note',target,message})
      return result.outbox.find(row=>row.target===target)
    }
    const ticket=await preview('REP-004','请核对二号线维修时段。')
    await db.connect()
    try{
      await db.query(`INSERT INTO bridge_out(id,tenant,scope,source_rev,kind,target,message,digest,endpoint,status,updated)
        SELECT gen_random_uuid(),tenant,scope,0,'ticket_note','OTHER','其他动作的正文',i::text,'unused','confirmed',
          clock_timestamp()+i*interval '1 millisecond' FROM bridge_out,generate_series(1,70) i WHERE id=$1`,[ticket.id])
    }finally{await db.end()}
    const tasks=p.getByRole('dialog',{name:'任务进度',exact:true})
    const card=p.getByRole('region',{name:'企业回执',exact:true})
    const open=async()=>{
      await btn('任务进度').click()
      await tasks.getByRole('button',{name:/^待核对/}).click()
      await tasks.locator('.rt-services').getByText('企业回执核对',{exact:true}).waitFor({state:'attached'})
      const row=tasks.locator('.rt-link').filter({hasText:'企业系统'})
      await row.waitFor()
      assert.doesNotMatch(await tasks.innerText(),/维修时段|主管查验|REP-004/)
      await row.click()
      await card.waitFor({timeout:3500})
      assert.equal(p.url(),root+'/#/home')
    }
    await open()
    await card.getByText(ticket.message).waitFor()
    assert.ok(!reads.includes('/v1/bridge'),'chat must not download the entire outbox')
    assert.ok(reads.includes('/v1/bridge/receipt?id='+ticket.id))
    assert.doesNotMatch(await card.innerText(),/其他动作|主管查验/)
    assert.deepEqual(service.calls,[])
    await p.setViewportSize({width:360,height:796})
    await clip('runtime-inchat-receipt',card)
    await card.getByRole('button',{name:'核对并批准'}).click()
    const confirm=p.getByRole('dialog',{name:'确认本次提交？'})
    await confirm.getByText('REP-004').waitFor()
    assert.deepEqual(service.calls,[])
    await confirm.getByRole('button',{name:'取消',exact:true}).click()
    assert.deepEqual(service.calls,[])
    service.state.mode='wrong'
    await p.route(root+'/v1/bridge/receipt',async route=>{
      assert.equal(route.request().method(),'POST')
      const res=await route.fetch({maxRetries:0})
      assert.equal(res.status(),200)
      await route.abort('failed')
    },{times:1})
    await card.getByRole('button',{name:'核对并批准'}).click()
    await confirm.getByRole('button',{name:'确认提交一次'}).click()
    await card.getByRole('button',{name:'按原号核对'}).waitFor()
    assert.deepEqual(service.calls.map(r=>r.method),['POST'])
    assert.equal(service.tickets.get(ticket.target).length,1)
    service.state.mode='normal'
    await card.getByRole('button',{name:'按原号核对'}).click()
    await card.getByText('回执已核实',{exact:true}).waitFor()
    assert.match(await card.innerText(),/业务.{0,6}另行|工单办结.{0,20}另行/)
    assert.deepEqual(service.calls.map(r=>r.method),['POST','GET'])
    assert.equal(service.calls[1].path,'/actions/'+ticket.id)
    assert.equal(service.tickets.get(ticket.target).length,1)
    await btn('关闭此操作').click()
    assert.equal(await input.inputValue(),draft)
    const board=await ctx.newPage()
    await board.goto(root+'/#/today')
    await board.locator('.today .td-grid').waitFor()
    const second=await preview('REP-005','核实第三条线的时间。')
    const href='#/bridge?action='+second.id
    const daily=board.locator('.td-row[href="'+href+'"]')
    await btn('管家提醒').click()
    const jump=p.locator('.nt-center a[href="'+href+'"]')
    await jump.waitFor({timeout:3500})
    await jump.click()
    await card.waitFor({timeout:3500})
    assert.equal(p.url(),root+'/#/home')
    assert.equal(await input.inputValue(),draft)
    await daily.waitFor({timeout:3500})
    assert.ok(!reads.includes('/v1/bridge'),'从提醒只读取当前动作')
    assert.deepEqual(service.calls.map(r=>r.method),['POST','GET'])
    await card.getByRole('button',{name:'核对并批准'}).click()
    await confirm.getByText(second.target).waitFor()
    await api('bridge',{op:'cancel',id:second.id,rev:second.rev})
    await confirm.waitFor({state:'hidden',timeout:3500})
    await card.getByText('已作废',{exact:true}).waitFor()
    await daily.waitFor({state:'detached',timeout:3500})
    await board.close()
    await api('live',{op:'revoke',id:work.id,rev:work.rev})
    await card.getByText(/已撤回|无法查看/).waitFor({timeout:3500})
    assert.doesNotMatch(await card.innerText(),/REP-005|第三条线/)
    assert.equal(await card.getByRole('button',{name:/提交|批准|作废|按原号/}).count(),0)
    assert.equal(writes.filter(url=>url==='/v1/bridge/receipt').length,2)
    assert.ok(!writes.includes('/v1/chat/send'))
    assert.deepEqual(service.calls.map(r=>r.method),['POST','GET'])
    assert.equal(await input.inputValue(),draft)
    console.log('PASS 70 条历史后仍可在主对话核对，丢响应只读恢复，真实接收一次写一次查。跨页作废与撤权立即收回。')
  },{codex:true,ticketPeer:{base:service.base,secret}})
}finally{await service.close()}
