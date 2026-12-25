import test from 'node:test'
import assert from 'node:assert/strict'
import {collectSources} from '../server/live/sources.ts'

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
