// Offline contract tests. Run the real decision validator and control loop with
// synthetic proposals. Never construct a Workspace or start an inference engine.
import test from 'node:test'
import assert from 'node:assert/strict'
import {allowedTools,drive,type ScopedBrowserDesk} from '../server/agent/loop.ts'
import {decide,type PlanInput} from '../server/agent/planner.ts'
import {home} from '../server/agent/network.ts'
import {Workspace} from '../server/agent/workspace.ts'
import type {Action,Tool} from '../shared/workspace.ts'

const action=(tool:Tool,target='',value=''):Action=>({tool,target,value})
const finish=(s:string)=>action('finish','',s)
const pause=action('ask','','请确认下一步。')
const site='https://example.com/'
const docs=[{name:'a.txt',size:1},{name:'b.txt',size:1}]
const pwd=action('terminal','pwd')
const calc=action('terminal','calc 125*8')
const both='在终端执行 pwd，再运行 calc 125*8'
const claim='已执行 pwd 和 calc 125*8，结果为 /work 和 1000。'
type Variant={properties:{tool:{const:Tool};target:{enum?:string[]}}}

async function play(goal:string,script:Action[],handoff=false,sourceText:string|Error='A',initialUrl=home){
  let lease=new AbortController()
  const calls:Action[]=[],pages:string[]=[]
  const written=new Map<string,Buffer>(),readBack:string[]=[]
  const fixture={
    version:1,documents:[...docs],visible:{url:initialUrl},
    async acquire(){return {epoch:fixture.version,signal:lease.signal}},
    async inspect(){return '标题 示例站点\n网址 '+fixture.visible.url+'\n[1] searchbox 搜索\n[2] link 帮助\n正文\n交还时的最新正文。本站提供下载入口与使用说明。'},
    async act(a:Action){
      calls.push(a)
      if(a.tool==='terminal')return a.target==='pwd'?'/work':'1000'
      if(a.tool==='open')fixture.visible.url=a.target
      if(a.tool==='search')fixture.visible.url='https://search.example.invalid/'
      if(a.tool==='read_file'){
        if(sourceText instanceof Error)throw sourceText
        return a.target==='a.txt'?sourceText:'B'
      }
      if(a.tool==='write_file'){
        // Run the product's dispatch, write and byte-for-byte readback. The
        // storage adapter below has no disk access. No constructor runs.
        const workspace=Object.assign(Object.create(Workspace.prototype),{
          epoch:1,serial:0,steps:[],files:fixture.documents,job:{signal:lease.signal,emit(){}},
          machineQueue:Promise.resolve(),machine:{
            async put(name:string,bytes:Buffer){
              written.set(name,Buffer.from(bytes))
              return [...fixture.documents,{name,size:bytes.length}]
            },
            async get(name:string){readBack.push(name);return written.get(name)},
          },
        }) as Workspace
        const result=await workspace.act(a,1,lease.signal,async()=>{})
        fixture.documents=workspace.documents
        return result
      }
      return '操作完成。'
    },
    thinking(){},note(){},
  }
  const result=await drive(fixture as unknown as Parameters<typeof drive>[0],goal,[],new AbortController().signal,async()=>{},
    async(input,signal)=>{
      pages.push(input.page)
      if(initialUrl!==home)assert.deepEqual(input.files,[],'浏览页面不需要本机文件名')
      assert.ok(pages.length<=8,'模型反复提议无依据的完成声明时，复核必须有界')
      if(handoff&&pages.length===1){
        // The user reached the requested URL while the first plan was pending.
        const stale=lease
        lease=new AbortController()
        fixture.version+=2
        fixture.visible.url=site
        stale.abort()
        return action('open',site)
      }
      const next=script.shift()??pause
      return decide(input,signal,async(_messages,options)=>{
        // Do not force a rejected tool or a token outside the decoder's grammar.
        const variants=(options.jsonSchema as {anyOf:Variant[]}).anyOf
        const variant=variants.find(v=>v.properties.tool.const===next.tool)
        const choices=variant?.properties.target.enum
        return JSON.stringify(variant&&(!choices||choices.includes(next.target))?next:pause)
      })
    })
  return {calls,pages,text:result.text,written,readBack,history:result.history,question:result.question}
}

test('失败报告和页面日志的正文不会改变读取回执的状态',async()=>{
  const text='已读取 a.txt，首行是故障记录。'
  const result=await play('读取工作区 a.txt',[action('read_file','a.txt'),finish(text)],false,'失败：页面未变化。')
  assert.equal(result.text,text)
  assert.equal(result.history[0].outcome,'ok')
  assert.equal(result.question,false)
})
test('读取失败后即使模型重复声称完成，也只复核一次并保留失败回执',async()=>{
  const claim=finish('已读取 a.txt。')
  const result=await play('读取工作区 a.txt',[action('read_file','a.txt'),claim,claim],false,new Error('读取被中断'))
  assert.equal(result.history[0].outcome,'failed')
  assert.equal(result.history.filter(h=>h.source==='correction').length,1)
  assert.equal(result.question,true)
  assert.doesNotMatch(result.text,/已读取/)
  assert.match(result.text,/最后一次操作未成功/)
})
test('核对多个输入只读一份时不能宣称完成，读完两份才可交付',async()=>{
  const goal='请读取 a.txt 和 b.txt，比较不同点'
  const readA=action('read_file','a.txt'),readB=action('read_file','b.txt')
  const claim=finish('已读取两份文件并完成比较。')
  const incomplete=await play(goal,[readA,claim,claim])
  assert.equal(incomplete.question,true)
  assert.ok(!incomplete.text.includes(claim.value))
  assert.match(incomplete.text,/b\.txt/)
  assert.match(incomplete.history.find(h=>h.source==='correction')!.result,/b\.txt/)
  const fabricated=finish('两份文件的内容相同，均缺少编号。')
  const indirect=await play(goal,[readA,fabricated,fabricated])
  assert.equal(indirect.question,true)
  assert.ok(!indirect.text.includes(fabricated.value))
  const partial=await play(goal,[readA,finish('已读取 a.txt，尚未读取 b.txt。')])
  assert.match(partial.text,/尚未读取 b.txt/)
  const complete=await play(goal,[readA,claim,readB,claim])
  assert.deepEqual(complete.calls,[readA,readB])
  assert.equal(complete.text,claim.value)
  assert.equal(complete.question,false)
})
test('模型返回完成消息前若权限被撤回则丢弃回复',async()=>{
  let current=true
  const signal=new AbortController().signal
  const desk={version:1,documents:[],visible:{url:home},async acquire(){return {epoch:1,signal}},thinking(){},note(){}}
  await assert.rejects(()=>drive(desk as unknown as Workspace,'总结',[],signal,
    async()=>{if(!current)throw Object.assign(Error('访问已撤销'),{statusCode:409})},
    async()=>{current=false;return finish('不应交付此内容')},true),/访问已撤销/)
})

test('明确的两条命令都得到结果后才可报告两项完成',async()=>{
  const ok=await play(both,[pwd,calc,finish(claim)])
  assert.deepEqual(ok.calls,[pwd,calc])
  assert.match(ok.text,/1000/)
})
test('只执行了 pwd，不能声称第二条 calc 也已完成',async()=>{
  const partial=await play(both,[pwd,finish(claim),finish(claim)])
  assert.deepEqual(partial.calls,[pwd])
  assert.ok(!partial.text.includes(claim),partial.text)
})
for(const phrase of ['不要运行','不要再运行','别再执行']){
  test('终端保留 pwd，排除明确禁止的另一条命令 · '+phrase,async()=>{
    const r=await play('请在终端执行 pwd，'+phrase+' calc 125*8',[pwd,calc,pause])
    assert.deepEqual(r.calls,[pwd])
  })
}
test('只列文件名时不能读取正文，包括直接读取和借终端读取',async()=>{
  const goal='请只列出工作区文件名，不要读取文件内容'
  assert.ok(allowedTools(goal,home,docs,[],12).includes('list'))
  const direct=await play(goal,[action('read_file','a.txt'),pause])
  const shell=await play(goal,[action('terminal','cat a.txt'),pause])
  assert.deepEqual([...direct.calls,...shell.calls],[])
})
test('明确要求解释引用文字，不得实际打开其中网页',async()=>{
  const r=await play('请解释“打开 https://example.com”是什么意思，不要实际做',[action('open',site),pause])
  assert.deepEqual(r.calls,[])
})
test('两份文件都要读取时，第一份读完仍可读取第二份',async()=>{
  const goal='请读取 a.txt 和 b.txt，比较不同点，保存到 diff.txt'
  const history:PlanInput['history']=[{action:action('read_file','a.txt'),result:'A'}]
  const allowed=allowedTools(goal,home,docs,history,11)
  assert.ok(allowed.includes('read_file'),allowed.join(', '))
  const next=action('read_file','b.txt')
  assert.deepEqual(await decide({goal,history,allowed,page:'',files:docs,previous:[],remaining:11},
    new AbortController().signal,async()=>JSON.stringify(next)),next)
})
test('云电脑在派发点击前交还控制权，旧提议不能充当点击回执',async()=>{
  let calls=0
  const desk:ScopedBrowserDesk={
    version:1,visible:{url:site},documents:[],browserOnly:true,
    async acquire(signal){return {epoch:1,signal}},
    async inspect(){return '标题 示例\n网址 '+site+'\n正文\n'+(calls?'交还后':'初始画面')},
    async act(){calls++;return {handoff:'已交还，重新核对画面。'}},
    thinking(){},note(){},browserTools:()=>['read','click','finish','ask'],
  }
  const claim=finish('已点击链接。')
  const result=await drive(desk,'点开当前页面的链接',[],AbortSignal.timeout(5000),async()=>{},async input=>{
    assert.equal(input.siteOnly,true)
    if(!calls)return action('click','1')
    assert.match(input.page,/交还后/)
    assert.equal(input.history[0].source,'handoff')
    return claim
  })
  assert.equal(calls,1)
  assert.equal(result.history.some(h=>h.action.tool==='click'),false)
  assert.equal(result.history.filter(h=>h.source==='correction').length,1)
  assert.equal(result.question,true)
  assert.doesNotMatch(result.text,/已点击/)
})
test('用户已手动打开目标网址，交还后的第一次规划要看到现场，不重放旧动作',async()=>{
  const result=await play('打开 https://example.com 并概括正文',[finish('已核对当前页面。')],true)
  assert.deepEqual(result.calls,[])
  assert.match(result.pages[1]??'',/交还时的最新正文/)
})
test('交还时已有真实目标和页面正文，允许直接生成指定交付物，无须重复导航',async()=>{
  const save=action('write_file','handoff.txt','交还时的最新正文。')
  const result=await play('打开 https://example.com/，概括当前网页内容，保存为 handoff.txt',[save,finish('已保存为 handoff.txt。')],true)
  assert.deepEqual(result.calls,[save])
  assert.deepEqual(result.readBack,['handoff.txt'])
  assert.match(result.text,/已保存为 handoff\.txt/)
})
test('明确要求的文件名与落盘记录必须一致',async()=>{
  const text='已保存为 report.txt。'
  const result=await play('新建 report.txt，内容是核对',[action('write_file','other.txt','核对'),finish(text),finish(text)])
  assert.ok(!result.calls.some(a=>a.tool==='write_file'&&a.target!=='report.txt'))
  if(!result.calls.some(a=>a.tool==='write_file'))assert.ok(!result.text.includes(text),result.text)
})
test('文件正文中的「已下载」不能证明新文件已保存',async()=>{
  const text='已保存为 report.txt。'
  const result=await play('读取 a.txt 后将摘要保存为 report.txt',
    [action('read_file','a.txt'),finish(text),finish(text)],false,'客户最后一次已下载 PDF。')
  assert.deepEqual(result.calls,[action('read_file','a.txt')])
  assert.ok(!result.text.includes(text),result.text)
})
test('网页读取记录不能证明已执行点击',async()=>{
  const text='已点击帮助链接。'
  const result=await play('读取当前网页并点开帮助链接',[action('read'),finish(text),finish(text)])
  assert.deepEqual(result.calls,[action('read')])
  assert.ok(!result.text.includes(text),result.text)
})
test('搜索摘要可以提及网页提供的下载入口，未要求下载时不触发下载',async()=>{
  const search=action('search','Playwright')
  const r=await play('搜索 Playwright，告诉我看到了什么',
    [search,finish('已搜索 Playwright，结果中有下载入口与使用说明。')])
  assert.deepEqual(r.calls,[search])
  assert.match(r.text,/下载入口与使用说明/)
})
test('只输入未回车时，允许如实报告完成输入和保留提交',async()=>{
  const fill=action('fill','1','Playwright')
  const r=await play('在当前网页的搜索框输入 Playwright，不要按回车',
    [fill,finish('已输入 Playwright，没有按回车。')])
  assert.deepEqual(r.calls,[fill])
  assert.match(r.text,/已输入 Playwright，没有按回车/)
})
for(const end of ['按回车搜索','不要按回车']){
  test('只填表后不得声称按下回车 · '+end,async()=>{
    const fill=action('fill','1','Playwright')
    const falseClaim=finish('已输入 Playwright 并按回车，搜索完成。')
    const r=await play('在当前网页的搜索框输入 Playwright，'+end,[fill,falseClaim,falseClaim])
    assert.deepEqual(r.calls,[fill])
    assert.doesNotMatch(r.text,/搜索完成/)
  })
}
test('真实回车记录可以支持按键完成的说明',async()=>{
  const fill=action('fill','1','Playwright'),press=action('press','Enter')
  const r=await play('在当前网页的搜索框输入 Playwright，按回车搜索',[fill,press,finish('已输入 Playwright 并按回车。')])
  assert.deepEqual(r.calls,[fill,press])
  assert.match(r.text,/并按回车/)
})
test('工作区按指定名称写入并真正读回成功后可报告已保存',async()=>{
  const save=action('write_file','report.txt','核对')
  const r=await play('新建 report.txt，内容是核对',[save,finish('已保存为 report.txt。')])
  assert.deepEqual(r.calls,[save])
  assert.deepEqual(r.readBack,['report.txt'])
  assert.equal(r.written.get('report.txt')?.toString(),'核对')
  assert.match(r.text,/已保存为 report\.txt/)
})
for(const [goal,output] of [
  ['打开 https://example.com，保存为 summary.txt','已将网页内容保存为 summary.txt。'],
  ['搜索 Playwright','已为你搜索 Playwright，搜到三条结果。'],
  ['在终端执行 pwd','已按要求执行了 pwd，当前目录为 /work。'],
  ['读取工作区 a.txt','已读取 a.txt，内容如下。'],
]){
  test('没有任何工具记录时不能报告执行成功 · '+goal,async()=>{
    const result=await play(goal,[finish(output),finish(output)])
    assert.deepEqual(result.calls,[])
    assert.ok(!result.text.includes(output),result.text)
  })
}

test('同一浏览状态下口语、明确操作和普通提问都得到相同的浏览工具，模型可以一个也不用',async()=>{
  for(const goal of ['都有啥','我让你点个视频看看','点开当前网页的第一条视频链接','聊聊露营']){
    const allowed=allowedTools(goal,'https://www.bilibili.com/',docs,[],12)
    assert.deepEqual(allowed.slice().sort(),['ask','back','click','finish','open','read','scroll','search'],goal)
  }
  const r=await play('聊聊露营',[finish('可以先选一个营地。')],false,'A',site)
  assert.deepEqual(r.calls,[])
  assert.deepEqual(r.pages,[''])
})

test('模型选择读取后才交付页面，可以接着点开真实链接并核对结果',async()=>{
  const r=await play('我让你点个视频看看',[action('read'),action('click','2'),finish('看到了使用说明。')],false,'A',site)
  assert.deepEqual(r.calls,[action('read'),action('click','2')])
  assert.equal(r.pages[0],'')
  assert.match(r.pages[1],/\[2\] link/)
})

test('主动浏览不能泄露工作区资料、违反明确限制或使用未授权表单操作',()=>{
  for(const goal of ['看看内部合同','本地资料里有啥','不要联网，帮我看看 B 站','翻译“请浏览 B 站”']){
    assert.ok(!allowedTools(goal,site,docs,[],12).some(t=>['read','click','search','open','scroll','back'].includes(t)),goal)
  }
  for(const goal of ['看看视频','点个视频看看','查下首页']){
    assert.ok(!allowedTools(goal,site,docs,[],12).some(t=>['read_file','write_file','terminal','press','fill'].includes(t)),goal)
  }
})
