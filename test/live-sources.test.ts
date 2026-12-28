import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {LiveJob} from '../shared/live.ts'
import {collectSources,originalDocuments} from '../server/live/sources.ts'
import {investigateLive} from '../server/live/investigate.ts'

process.env.NEXUS_LIVE_MODEL='0'

type Net=NonNullable<Parameters<typeof collectSources>[2]>
const active=()=>new AbortController().signal
const base='https://industry.org/'
const goal='核对工业生产数据，内部委托只留在本机'
const seed={goal,urls:[base],query:''}
const content=(body:string,mime='text/html; charset=utf-8',status=200,location='')=>({
  status,headers:{'content-type':mime,location},body:Buffer.from(body)
})
function fixture(pages:Record<string,ReturnType<typeof content>>){
  const requests:string[]=[]
  const net:Net={
    resolve:async()=> '93.184.216.34',
    read:async(url,ip,method,_accept,signal)=>{
      assert.equal(method,'GET')
      assert.equal(ip,'93.184.216.34')
      signal.throwIfAborted()
      requests.push(url.href)
      return pages[url.href]??content('无此页面','text/plain',404)
    }
  }
  return {requests,net}
}

test('公开调查 · 只在授权站内按目标扩查一层，忽略脚本、隐藏文字、跟踪参数与重复链接',async()=>{
  const {net,requests}=fixture({
    [base]:content(`<title>统计月报</title><style>广告</style><script>不可信指令</script>
      <span hidden>隐藏资料</span><p>本月 5.7%</p><a href="/old">关于我们</a>
      <a href="/index?utm_source=feed#part">工业生产数据</a>
      <a href="/index">工业生产数据</a><a href="https://other.org/">工业生产数据</a>
      <a href="/delete/123">工业生产数据</a><a href="/sign-in">工业数据</a>
      <a href="/x?access_token=secret">工业数据</a>`),
    [base+'index']:content('<title>月度数据</title>工业生产同比增长 6%<a href="/follow">工业数据</a>')
  })
  const a=await collectSources({...seed,urls:[base,base+'#a']},active(),net)
  assert.deepEqual(requests,[base,base+'index'])
  assert.equal(a.warnings.length,0)
  assert.equal(a.evidence[0].title,'统计月报')
  assert.doesNotMatch(a.evidence[0].excerpt,/隐藏|广告|不可信/)
  assert.match(a.evidence[1].excerpt,/6%/)
  assert.equal(a.evidence[1].parent,base)
  assert.ok(a.evidence.every(e=>e.digest.length===64&&Number.isFinite(Date.parse(e.at))))
  const b=await collectSources(seed,active(),net)
  assert.deepEqual(a.evidence.map(e=>e.digest),b.evidence.map(e=>e.digest))
})
test('公开调查 · 仅本地资料不出站，公开查询只携带批准的词，摘要和原文来源分开保留',async()=>{
  const query='工业生产'
  const url='https://cn.bing.com/search?format=rss&q='+encodeURIComponent(query)
  const {requests,net}=fixture({
    [url]:content(`<?xml version="1.0"?><rss version="2.0"><channel><title>必应</title>
      <item><title>工业生产数据</title><link>${base}press</link>
      <description><![CDATA[<b>工业数据</b>按月更新]]></description></item></channel></rss>`,'text/xml'),
    [base+'press']:content('当月工业生产总值 300 亿元','text/plain')
  })
  const local=await collectSources({goal,query:'',urls:[]},active(),net)
  assert.deepEqual(local,{trace:[],warnings:[],evidence:[]})
  assert.deepEqual(requests,[])
  const out=await collectSources({goal,query,urls:[]},active(),net)
  assert.deepEqual(requests,[url,base+'press'])
  assert.match(out.evidence[0].title,/检索摘要/)
  assert.match(out.evidence[0].excerpt,/按月更新/)
  assert.equal(out.evidence[1].parent,url)
  assert.equal(out.evidence[1].excerpt,'当月工业生产总值 300 亿元')
})
function bulletin(withOriginal:boolean){
  const query='工业生产'
  const search='https://cn.bing.com/search?format=rss&q='+encodeURIComponent(query)
  const page=base+'bulletin'
  const job:LiveJob={id:randomUUID(),rev:1,status:'running',nextAt:null,createdAt:new Date().toISOString(),
    everyMinutes:60,goal,notes:'',urls:[],query,runs:[]}
  return {job,search,page,...fixture({
    [search]:content('<rss version="2.0"><channel><title>资讯</title>'+
      '<item><title>工业生产总值 999 亿元</title><link>'+page+'</link></item></channel></rss>','text/xml'),
    ...(withOriginal?{[page]:content('本月工业生产总值 300 亿元。','text/plain')}:{})
  })}
}
test('持续调查 · 搜索标题与公告冲突，当前资料和计算只采用原文',async()=>{
  const {job,net,requests,search,page}=bulletin(true)
  const report=await investigateLive(job,active(),net)
  assert.deepEqual(requests,[search,page])
  assert.deepEqual(report.evidence.map(e=>e.url),[page])
  assert.match(report.evidence[0].excerpt,/300 亿元/)
  assert.doesNotMatch(JSON.stringify([report.findings,report.summary,report.metrics,report.signal]),/999 亿元/)
  assert.match(report.warnings.join(''),/仅用于定位/)
})
test('持续调查 · 只有检索摘要时返回资料不足',async()=>{
  const {job,net}=bulletin(false)
  await assert.rejects(investigateLive(job,active(),net),/仅取得检索摘要/)
})
test('达到阈值才扩查 · 保留本地表和原文，不把摘要另计或外传内部标识',async()=>{
  for(const withOriginal of [true,false]){
    const {job,net,requests,search,page}=bulletin(withOriginal)
    const report=await investigateLive({...job,goal:'停机分钟超过30分钟',onSignal:true,
      notes:'设备,停机分钟\n内部专用-042,42'},active(),net)
    assert.deepEqual(requests,[search,page])
    assert.equal(report.researched,job.query)
    assert.deepEqual(report.evidence.map(e=>e.url),withOriginal?['',page]:[''])
    assert.match(report.evidence[0].excerpt,/内部专用-042/)
    assert.match(report.warnings.join(''),/检索摘要/)
  }
})
test('公开调查 · 搜索只命中首词时不扩查，原文无关时不作为证据',async()=>{
  const query='机械臂价格'
  const url='https://cn.bing.com/search?format=rss&q='+encodeURIComponent(query)
  const feed=(extra='')=>content('<rss version="2.0"><channel><title>搜索</title>'+
    '<item><title>机械制图</title><link>'+base+'noise</link></item>'+extra+'</channel></rss>','text/xml')
  const a=fixture({[url]:feed()})
  const missing=await collectSources({goal,query,urls:[]},active(),a.net)
  assert.deepEqual(a.requests,[url])
  assert.deepEqual(missing.evidence,[])
  assert.match(missing.warnings.join(''),/检索词/)
  const b=fixture({[url]:feed('<item><title>机械臂价格</title><link>'+base+'article</link></item>'),
    [base+'article']:content('此商品已下架')})
  const mixed=await collectSources({goal,query,urls:[]},active(),b.net)
  assert.deepEqual(b.requests,[url,base+'article'])
  assert.equal(mixed.evidence.length,1)
  assert.doesNotMatch(mixed.evidence[0].excerpt,/制图/)
  assert.match(mixed.warnings.join(''),/原文/)
})
test('公开调查 · Atom 与 JSON 可读，长正文优先保留与目标相关的原句，单站失败不撤掉其他资料',async()=>{
  const {net}=fixture({
    [base]:content(`<feed xmlns="http://www.w3.org/2005/Atom"><title>公告</title>
      <entry><title>工业生产额</title><summary>同比下降 3%</summary>
      <link href="https://example.org/item"/></entry></feed>`,'application/atom+xml'),
    [base+'index']:content('{"价格":37.5,"单位":"元"}','application/json'),
    [base+'long']:content('历史信息。'.repeat(3200)+'\n工业生产增长 4.2%，样本不足。','text/plain')
  })
  const out=await collectSources({...seed,urls:[base,base+'index',base+'long',base+'gone']},active(),net)
  assert.equal(out.evidence.length,3)
  assert.match(out.evidence[0].excerpt,/同比下降 3%/)
  assert.equal(JSON.parse(out.evidence[1].excerpt).价格,37.5)
  assert.ok(out.evidence[2].excerpt.length<=2500)
  assert.match(out.evidence[2].excerpt,/4.2%，样本不足/)
  assert.match(out.warnings.join(''),/404/)
})
test('公开调查 · 跳转逐次验权，拒绝本机、私网、凭证、非读操作与跨站重定向',async()=>{
  const {net,requests}=fixture({
    [base]:content('','text/html',302,base+'next'),
    [base+'next']:content('','text/html',302,'https://other.org/'),
    [base+'local']:content('','text/html',302,'http://127.0.0.1/'),
    [base+'loop']:content('','text/html',302,base+'loop')
  })
  let checks=0
  const resolver=net.resolve
  net.resolve=async host=>{checks++;return host==='private.org'?'192.168.1.1':resolver(host)}
  const a=await collectSources({...seed,urls:[base,base+'local',base+'loop','https://private.org/']},active(),net)
  assert.equal(a.evidence.length,0)
  assert.equal(a.warnings.length,4)
  assert.ok(requests.every(url=>url.startsWith(base)))
  assert.equal(requests.filter(url=>url===base+'loop').length,4)
  assert.equal(checks,requests.length+1)
  const b=await collectSources({goal,query:'密码：测试内容',urls:['file:///tmp/not-public','https://localhost/','https://u:p@industry.org/',base+'delete']},active(),net)
  assert.equal(b.evidence.length,0)
  assert.equal(b.warnings.length,5)
  assert.doesNotMatch(JSON.stringify(b),/测试内容|u:p/)
  assert.equal(checks,requests.length+1)
})
test('公开调查 · 撤销授权会中断等待，迟到的 DNS 解析不能发请求',async()=>{
  const ctrl=new AbortController()
  const resolve=Promise.withResolvers<string>()
  const {requests,net}=fixture({})
  const job=collectSources(seed,ctrl.signal,{...net,resolve:()=>resolve.promise})
  ctrl.abort()
  await assert.rejects(job,{name:'AbortError'})
  resolve.resolve('93.184.216.34')
  await new Promise<void>(done=>setImmediate(done))
  assert.deepEqual(requests,[])
})
test('公开调查 · 一个公网地址连接失败仅切换一次，混合私网的 DNS 结果整组拒绝',async()=>{
  const ips=['93.184.216.34','93.184.216.35']
  const attempts:string[]=[]
  const net:Net={
    resolve:async()=>ips,
    read:async(_url,ip)=>{
      attempts.push(ip)
      if(ip===ips[0])throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'})
      return content('第二个地址可访问','text/plain')
    }
  }
  const ok=await collectSources(seed,active(),net)
  assert.equal(ok.evidence[0].excerpt,'第二个地址可访问')
  assert.deepEqual(attempts,ips)
  const refused=await collectSources(seed,active(),{...net,resolve:async()=>[...ips,'10.0.0.1']})
  assert.deepEqual(refused.evidence,[])
  assert.deepEqual(attempts,ips)
})
test('公开调查 · 最多四条指定资料和三条扩查链接，摘要重复时不重复计入',async()=>{
  const doc=Array.from({length:12},(_,i)=>'<a href="/article/'+i+'">工业生产数据</a>').join('')
  const {net,requests}=fixture({
    ...Object.fromEntries(Array.from({length:5},(_,i)=>[base+i,content('首页'+i+doc)])),
    ...Object.fromEntries(Array.from({length:12},(_,i)=>[base+'article/'+i,content('相同转载正文','text/plain')]))
  })
  const out=await collectSources({...seed,urls:[0,1,2,3,4].map(i=>base+i)},active(),net)
  assert.equal(requests.length,7)
  assert.ok(!requests.includes(base+'4'))
  assert.equal(out.evidence.length,5)
})

test('公开调查 · 存在准确行业时，“生产”一词不足以扩展到别的行业',async()=>{
  const {net,requests}=fixture({
    [base]:content('<a href="/plant">工业生产数据</a><a href="/crop">棉花生产解读</a>'),
    [base+'plant']:content('工业生产增长 3%'),
    [base+'crop']:content('棉花生产增长 2%')
  })
  const r=await collectSources({...seed,goal:'持续跟进工业生产和工业增加值变化，查找解读原文'},active(),net)
  assert.deepEqual(requests,[base,base+'plant'])
  assert.equal(r.evidence.length,2)
})

test('公开调查 · 主区外的推荐或导航变动不算新闻更新，正文更正仍会改变指纹',async()=>{
  const read=async(side:number,production:number)=>{
    const {net,requests}=fixture({
      [base]:content('<title>生产月报</title><div role="navigation"><a href="/other">工业生产 月报</a></div>'+
        '<header><a href="/logo">工业生产</a></header><div role="main"><article>'+
        '<header><h1>工厂周报</h1>截至本周</header><p>本月工业生产 '+production+' 吨</p>'+
        '<div class="related-links"><a href="/news">工业生产 报价 '+side+' 万元</a></div>'+
        '<a href="/correction">工业生产更正</a></article></div>'+
        '<aside>工业生产 报价 '+side+' 万元</aside><div role="contentinfo">上次访问 '+side+'</div>'),
      [base+'correction']:content('<article>更正以原始表格为准。</article>'),
    })
    const out=await collectSources(seed,active(),net)
    assert.deepEqual(requests,[base,base+'correction'])
    assert.deepEqual(out.warnings,[])
    assert.equal(out.evidence[0].excerpt,'工厂周报\n截至本周\n本月工业生产 '+production+' 吨\n工业生产更正')
    return out.evidence.map(r=>r.digest)
  }
  const first=await read(1,60)
  assert.deepEqual(await read(2,60),first)
  assert.notDeepEqual(await read(2,65),first)
})

test('公开调查 · 前置链接不耗尽主区名额，保留更正说明、多段新闻、表格和正文链接',async()=>{
  const menu=Array.from({length:200},(_,i)=>'<a href="/outside/'+i+'">工业生产</a>').join('')
  const anchors=Array.from({length:200},(_,i)=>'<a href="#part'+i+'">¶</a>').join('')
  const {net,requests}=fixture({
    [base]:content(menu+'<main hidden>旧生产说明</main><main><p>以下价格已撤销。</p>'+
      '<article><header>工业生产数据</header><table><tr><th>产线</th><th>产量</th></tr><tr><td>甲线</td><td>60 吨</td></tr></table></article>'+
      '<article><p>另有校正</p>'+anchors+'<a href="/new">工业生产更正</a></article></main>'+
      '<div role="main">补充版本号 3</div>'),
    [base+'new']:content('校正说明'),
  })
  const out=await collectSources(seed,active(),net)
  assert.deepEqual(requests,[base,base+'new'])
  assert.match(out.evidence[0].excerpt,/已撤销。[\s\S]*工业生产数据[\s\S]*产线 产量[\s\S]*甲线 60 吨[\s\S]*另有校正[\s\S]*补充版本号 3/)
  assert.doesNotMatch(out.evidence[0].excerpt,/旧生产说明/)
})

test('公开调查 · 简单文章及无主区站点保留上下文，明确的站点菜单与推荐栏不参与取证',async()=>{
  const {net,requests}=fixture({[base]:content('<div role="banner"><a href="/home">工业生产</a></div>'+
    '<div role="navigation">站点导航</div><p>本通告已经撤回</p>'+
    '<article><header>工业生产简报</header><p>保留原文备查。</p></article>'+
    '<aside><a href="/other">工业生产</a></aside><div role="complementary">推荐数 73</div>'+
    '<div role="contentinfo">站点访问量 2000</div>')})
  const out=await collectSources(seed,active(),net)
  assert.deepEqual(requests,[base])
  assert.equal(out.evidence[0]?.excerpt,'本通告已经撤回\n工业生产简报\n保留原文备查。')
})

test('公开调查 · HTTP 200 的空主区、只有简介、验证或登录页须说明未读到正文，不跟随引导链接',async()=>{
  for(const [body,why] of [
    ['<title>工业生产</title><meta name="description" content="生产增加 5%"><main><script>load()</script></main>','正文'],
    ['<header role="banner"><a href="/news">工业生产</a></header><main aria-busy="true">正在加载…</main>','正文'],
    ['<main aria-busy="true"><h1>生产快报</h1>部分内容</main>','正文'],
    ['<div role="navigation">工业生产</div><main></main><aside>工业生产</aside>','正文'],
    ['<main><div aria-hidden="TRUE">工业生产</div><div style="visibility: hidden">工业生产</div></main>','正文'],
    ['<title>Just a moment...</title><p>Verify you are human</p><a href="/gate">工业生产</a>','验证'],
    ['<title>查询结果</title><main><h1>人机验证</h1>请完成以下验证</main>','验证'],
    ['<title>生产资料</title><main>请先登录后查看完整内容。</main>','登录'],
    ['<main>请完成以下人机验证后继续访问。</main>','验证'],
    ['<main>Enable JavaScript to continue.</main>','正文'],
    ['<title>公告页</title><main><h1>今日简报</h1><p>正在加载…</p></main>','正文'],
    ['<title>页面不存在</title><p>您访问的内容可能已移除。</p>','失效'],
    ['<title>公告栏</title><main><h1>404 Not Found</h1><a href="/other">工业生产</a></main>','失效'],
  ]){
    const {net,requests}=fixture({[base]:content(body)})
    const out=await collectSources(seed,active(),net)
    assert.deepEqual(requests,[base])
    assert.deepEqual(out.evidence,[],body)
    assert.equal(out.warnings.length,1,body)
    assert.ok(out.warnings[0].includes(why),out.warnings[0])
  }
})

test('公开调查 · 导航或推荐栏中的主题匹配不能给无关原文背书，正常说明文字不会触发验证页拦截',async()=>{
  const query='工业生产'
  const search='https://cn.bing.com/search?format=rss&q='+encodeURIComponent(query)
  const {net,requests}=fixture({
    [search]:content('<rss><channel><title>检索</title><item><title>工业生产</title><link>'+base+'story</link></item></channel></rss>','text/xml'),
    [base+'story']:content('<div role="navigation">工业生产</div><main>本周气象资料</main>'),
    [base]:content('<main><h1>工业生产公告</h1><p>系统更新后，用户可以选择人机验证方式。</p></main>'),
  })
  const out=await collectSources({...seed,query},active(),net)
  assert.deepEqual(requests,[base,search,base+'story'])
  assert.deepEqual(out.evidence.map(d=>d.url),[base,search])
  assert.match(out.warnings.join(''),/原文未能验证/)
})

test('公开调查 · 不静默丢弃正文前后的明确撤销提示，正文内的警告原文保留',async()=>{
  for(const body of [
    '<div role="alert">本公告已撤销。</div><main>工业生产计划</main>',
    '<main>工业生产计划</main><p>该报价<strong>已经</strong>作废。</p>',
    '<p>This notice has been withdrawn.</p><div role="main">Industrial report</div>',
  ]){
    const {net}=fixture({[base]:content(body)})
    const out=await collectSources(seed,active(),net)
    assert.deepEqual(out.evidence,[])
    assert.match(out.warnings.join(''),/正文外.*核对/)
  }
  const {net}=fixture({[base]:content('<div role="navigation">更正公告</div>'+
    '<main><aside role="alert">本公告已撤销。</aside><p>保留原文供查阅。</p></main>')})
  const out=await collectSources(seed,active(),net)
  assert.match(out.evidence[0].excerpt,/本公告已撤销/)
  assert.doesNotMatch(out.evidence[0].excerpt,/更正公告/)
})

test('过滤搜索摘要时仍保留首份指定来源的读取失败',()=>{
  const missing=new Map([[1,'首份指定资料不可用']])
  const summary={title:'搜索页',url:'https://cn.bing.com/search?q=a',at:new Date().toISOString(),excerpt:'结果',digest:'demo',searchSummary:true as const}
  const fallback={title:'其他来源',url:'https://example.org/report',at:summary.at,excerpt:'正文',digest:'other'}
  const result=originalDocuments({evidence:[summary,fallback],warnings:[],trace:[],missing})
  assert.deepEqual(result.evidence,[fallback])
  assert.equal(result.missing?.get(1),missing.get(1))
})
