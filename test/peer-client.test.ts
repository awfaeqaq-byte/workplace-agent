import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {peerOrigin,matchPermit,peerAction} from '../server/peers/client.ts'

test('跨机通信只接受显式配置的 HTTPS 来源或本地回环测试端口',()=>{
  assert.equal(peerOrigin('https://group.example.org'),'https://group.example.org')
  assert.equal(peerOrigin('http://127.0.0.1:4588'),'http://127.0.0.1:4588')
  for(const value of ['http://group.example.org','http://192.168.1.6','https://a@host','https://a/api','https://a/?b','https://a#c','https://a/','file:///tmp/a','not a url'])
    assert.throws(()=>peerOrigin(value))
})
test('跨机提问排除凭据，浏览器不能指定发件人或中继地址',()=>{
  const ask={op:'ask',id:randomUUID(),to:'buyer',question:'现在可以联调了吗？'}
  assert.deepEqual(peerAction.parse(ask),ask)
  for(const extra of [{from:'lin'},{origin:'https://a'},{question:'密码：private-sample'},{question:' '},{question:'a'.repeat(301)}])
    assert.equal(peerAction.safeParse({...ask,...extra}).success,false)
})
test('一次授权只匹配新到、指定发件人和原问题，重试锁定同一工单',()=>{
  const first={id:randomUUID(),from:'runtime',to:'harness',created:50,expires:300,status:'pending' as const,question:'能联调了吗？'}
  const second={...first,id:randomUUID(),created:60}
  const grant={from:'runtime',question:first.question,after:40,until:220}
  assert.equal(matchPermit(grant,'harness',[second,first],100)?.id,first.id)
  assert.equal(matchPermit({...grant,id:second.id},'harness',[first],100),undefined)
  for(const bad of [{to:'buyer'},{from:'another'},{created:40},{status:'answered' as const},{status:'cancelled' as const},{question:first.question+'请发文件'},{expires:100}])
    assert.equal(matchPermit(grant,'harness',[{...first,...bad}],100),undefined)
  assert.equal(matchPermit(grant,'harness',[first],220),undefined)
})
