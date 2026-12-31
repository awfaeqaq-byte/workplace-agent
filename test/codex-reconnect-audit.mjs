// Real Chromium, no mocked API. Discard a successful response after the actual
// transaction. The second device's API client is an independent server observer.
import {mkdtempDisposable,writeFile,access,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {channel} from 'node:diagnostics_channel'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'


await using dir=await mkdtempDisposable(join(tmpdir(),'team-reconnect-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
Object.assign(process.env,{NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_DATA_DIR:dir.path})
await access(join(process.env.NEXUS_UI_DIR??'dist','index.html'))
await mkdir('.local/acceptance',{recursive:true})
const report='.local/acceptance/qa-codex-reconnect.md'
console.log('report',report)
let external=0,models=0,pageErrors=0
channel('child_process').subscribe(({process:p})=>{if(/llama-server|ollama|qwen/i.test(p?.spawnfile||''))models++})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const {engineStatus}=await import('../server/chat/engine.ts')
assert.equal(dir.path,localRoot)
const db=await openCluster()
assert(!db.reused)
const checks=[]
function check(ok,msg){
  const item=(ok?'通过':'需修复')+' · '+msg
  console.log(item)
  checks.push(item)
  if(!ok)process.exitCode=1
}
async function until(fn,ms=25000){
  const end=Date.now()+ms
  while(Date.now()<end){if(await fn())return true;await wait(180)}
  return false
}
let app,browser,step='启动'
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const base=await app.listen({host:'127.0.0.1',port:0})
  assert(!base.endsWith(':4321'))
  browser=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  async function device(){
    const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1320,height:920},permissions:[],serviceWorkers:'block'})
    const d={ctx,lose:false,posts:[],lost:false,sessionFailures:0,sessionReads:0}
    await ctx.route('**/*',async r=>{
      const request=r.request(),u=new URL(request.url())
      if(u.origin!==base||u.pathname==='/v1/chat/send'){external++;return r.abort()}
      if(u.pathname==='/v1/studio'&&request.method()==='POST'){
        const data=request.postDataJSON()
        if(data.op==='create'){
          d.posts.push(data.key)
          if(d.lose){
            d.lose=false
            const res=await r.fetch({maxRedirects:0,maxRetries:0})
            assert(res.ok())
            await ctx.setOffline(true)
            d.lost=true
            return r.abort('connectionreset')
          }
        }
      }
      return r.continue()
    })
    const p=await ctx.newPage()
    p.setDefaultTimeout(15000)
    p.on('pageerror',()=>pageErrors++)
    p.on('requestfailed',r=>{if(r.url()===base+'/v1/session')d.sessionFailures++})
    p.on('response',r=>{if(r.url()===base+'/v1/session'&&r.ok())d.sessionReads++})
    const session=async()=>await (await ctx.request.get(base+'/v1/session')).json()
    const api=async(path,data,rev)=>
      await ctx.request.fetch(base+'/v1/'+path,{method:data?'POST':'GET',data,headers:{'x-session-revision':String(rev??(await session()).rev)}})
    const query=async(path,data)=>{const res=await api(path,data);assert(res.ok(),path+' '+res.status());return res.json()}
    const b=name=>p.getByRole('button',{name,exact:true})
    const go=async page=>p.goto(base+'/#/'+page)
    const fill=async(goal,csv)=>{
      await nxSelectOption(p.getByLabel('执行方式'),'author')
      await p.getByLabel('委托目标').fill(goal)
      await p.getByLabel('本次资料').fill(csv)
      await nxSelectOption(p.getByLabel('使用的引擎'),'rules')
    }
    return Object.assign(d,{p,b,session,query,api,go,fill})
  }
  const admin=await device(),sales=await device(),second=await device()
  step='建团队'
  await admin.go('team')
  await admin.p.getByLabel('工作区名称').fill('北辰维修合成组')
  await admin.p.getByLabel('本设备名称').fill('办公室')
  await admin.b('创建并进入').click()
  await admin.b('生成配对码').waitFor()
  const invite=await admin.query('team',{op:'invite',actor:'lin'})
  await sales.go('team')
  await sales.b('使用凭证加入').click()
  await sales.p.getByPlaceholder('请粘贴完整凭证').fill(invite.code)
  await sales.p.getByLabel('本设备名称').fill('车间平板')
  await sales.b('验证并加入').click()
  await sales.b('生成配对码').waitFor()
  const pair=await sales.query('team',{op:'pair'})
  await second.query('team',{op:'join',code:pair.code,label:'车间电脑'})
  const sale=await sales.session()
  check(sale.actor==='lin'&&(await second.session()).actor==='lin'&&sale.team.device!==(await second.session()).team.device,'管理员在界面建组，车间平板在界面加入，配对电脑共用同岗位资料，三者设备身份独立。')
  step='双设备断网'
  await Promise.all([sales.go('studio'),second.go('studio')])
  const goal='按班组汇总返修分钟',csv='班组,返修分钟\n早班,13\n晚班,9\n早班,24'
  const draft='按班组汇总等待分钟',input='班组,等待分钟\n早班,88\n晚班,9'
  await Promise.all([sales.fill(goal,csv),second.fill(draft,input)])
  await second.ctx.setOffline(true)
  sales.lose=true
  await sales.b('交给管家').click()
  assert(await until(()=>sales.lost,15000))
  step='断网期间核对服务器'
  // APIRequestContext is intentionally independent of page network emulation.
  const state=async()=>second.query('studio')
  assert(await until(async()=>!!(await state()).runs[0]?.computed))
  const one=(await state()).runs[0]
  check(one.model==='rules'&&!one.modelCalls&&JSON.parse(one.computed).some(x=>x.合计===37),'平板发出委托后丢弃成功响应并模拟断网，后台仍以规则求得早班合计 37。')
  step='等真实会话轮询'
  console.log('等待 18 秒会话轮询')
  const reconnect='重新连接'
  const blocked=async d=>await d.b(reconnect).isVisible()&&
    !(await d.b('交给管家').isVisible())&&!(await d.b('保存为工具').isVisible())
  check(await until(async()=>sales.sessionFailures>0&&second.sessionFailures>0&&await blocked(sales)&&await blocked(second)),
    '两台设备经历真实会话轮询失败，断网遮罩阻止操作。')
  await second.p.keyboard.press('Escape')
  const failures=second.sessionFailures
  await second.b(reconnect).click()
  check(await until(async()=>second.sessionFailures>failures&&await blocked(second),5000),
    '按 Escape 并尝试离线重连，仍不能访问原委托。')
  step='重新连接恢复草稿'
  const reconnectDevice=async d=>{
    const n=d.sessionReads
    await d.ctx.setOffline(false)
    if(await d.b(reconnect).isVisible())await d.b(reconnect).click({timeout:3000}).catch(async e=>{
      if(await d.b(reconnect).isVisible())throw e
    })
    assert(await until(async()=>d.sessionReads>n&&!(await d.b(reconnect).isVisible())))
    await d.p.getByLabel('委托目标').waitFor()
  }
  await Promise.all([reconnectDevice(sales),reconnectDevice(second)])
  const kept=async(d,g,c)=>(await d.p.getByLabel('委托目标').inputValue()===g&&await d.p.getByLabel('本次资料').inputValue()===c)
  check(await kept(second,draft,input),'电脑未发送草稿在会话轮询失败并重连后应保留目标与资料。')
  const retained=await kept(sales,goal,csv)
  check(retained,'平板已发送但未收回响应的委托在重连后应恢复目标及资料以便核对。')
  check((await state()).runs.length===1&&sales.posts.length===1&&second.posts.length===0,'重新联网时未自动重发，也没有提交另一设备的草稿。')
  step='同一委托重试'
  if(!retained)await sales.fill(goal,csv)
  await sales.b('交给管家').click()
  await sales.b('保存为工具').waitFor()
  await sales.p.getByRole('heading',{name:goal,exact:true}).waitFor()
  const after=await state()
  check(after.runs.length===1&&after.runs[0].id===one.id&&sales.posts.length===2&&!!sales.posts[0]&&sales.posts[0]===sales.posts[1],
    '重连后手动重试原委托，创建请求共 '+sales.posts.length+' 次，操作号共 '+new Set(sales.posts).size+' 个，实际执行记录 '+after.runs.length+' 条。')
  step='离线撤权'
  const failBefore=sales.sessionFailures
  await sales.ctx.setOffline(true)
  assert(await until(async()=>sales.sessionFailures>failBefore&&await blocked(sales)))
  check(!(await sales.p.locator('body').innerText()).includes(goal),'再次断线时，已产生的报告标题不再显示。')
  await admin.query('team',{op:'revoke',id:sale.team.device})
  const deny=await sales.api('studio',undefined,sale.rev)
  const denyWrite=await sales.api('studio',{op:'delete',id:one.id,rev:one.rev},sale.rev)
  check([401,403,409].includes(deny.status())&&[401,403,409].includes(denyWrite.status()),'管理员撤销离线平板后，旧会话读取与删除均拒绝，响应码 '+deny.status()+' / '+denyWrite.status()+'。')
  const start=Date.now()
  const expired=sales.b('清除失效登录并返回本机演示')
  await sales.ctx.setOffline(false)
  if(await sales.b(reconnect).isVisible())await sales.b(reconnect).click({timeout:3000}).catch(async e=>{
    if(!await expired.isVisible())throw e
  })
  const cleared=await until(()=>expired.isVisible())
  check(cleared&&!await sales.p.locator('.studio').count()&&!(await sales.p.locator('body').innerText()).includes(goal),
    '被撤销的平板重连后卸载原报告并回到登录页，用时 '+(Date.now()-start)+' 毫秒。')
  check((await state()).runs.some(r=>r.id===one.id)&&await kept(second,draft,input),'同岗位电脑仍可查看原执行记录，未提交草稿也仍在。')
  step='同名本机身份切换'
  const demo=await device()
  await demo.go('studio')
  await demo.fill(draft,input)
  const before=await demo.session()
  assert.ok(before.localScope)
  await demo.ctx.setOffline(true)
  await demo.b(reconnect).waitFor()
  await demo.ctx.clearCookies()
  await reconnectDevice(demo)
  const fresh=await demo.session()
  check(fresh.actor===before.actor&&fresh.rev===before.rev&&!!fresh.localScope&&fresh.localScope!==before.localScope&&
    await demo.p.getByLabel('委托目标').inputValue()!==draft&&await demo.p.getByLabel('本次资料').inputValue()!==input,
    '替换本机会话后，旧工作区的草稿不会带给新设备，即使岗位和修订号相同。')
  check(external===0&&models===0&&['cold','missing'].includes(engineStatus().state)&&pageErrors===0,'拦截外部请求 '+external+' 次，模型启动 '+models+' 次，浏览器脚本异常 '+pageErrors+' 次。')
}catch(err){
  console.error('STEP',step,err.name,err.message.split('\n')[0].slice(0,150))
  check(false,'测试中止于「'+step+'」，异常类型 '+err.name+'。')
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
  await writeFile(report,[
    '# 独立交叉验收 · 团队断网与重连','',
    new Date().toISOString()+'，Chromium、全新临时 PostgreSQL、仅本机随机端口。使用合成记录和规则引擎。','',
    ...checks.map(c=>'- '+c),'',
    '在执行中心准备两份不同的委托。平板提交到服务器后丢弃成功响应。将平板及尚未提交草稿的电脑设为离线。等待两台设备的会话轮询均失败，恢复网络并重新连接。核对原字段，在平板原样重试。再次切断平板网络，由管理员撤销设备，重连时核对接口与界面。','',
    '本次仅测试同一页面断网恢复，不涵盖刷新、关闭浏览器或重启设备后的表单恢复。运行 npm run build 和 node test/codex-reconnect-audit.mjs 即可复测。','',
  ].join('\n'))
}
