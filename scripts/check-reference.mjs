import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const original=process.argv[2]
if(!original){
  console.error('请提供原版 Nexus-Implementation-v0.14.html 的文件路径。')
  process.exit(2)
}
const bytes=readFileSync(original)
const hash=createHash('sha256').update(bytes).digest('hex')
assert.equal(hash,'29414cc2257afb5b90a8e0c3feb5de30e24171c96b04738271a81f6777a1ab04','设计稿版本不符')
const html=bytes.toString('utf8')
const lines=html.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i)?.[1].split(/\r?\n/)
assert.ok(lines)
const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8').replaceAll('\r\n','\n')
for(const [name,from,to] of [['meeting',105,236],['market',344,483],['pricing',550,627]]){
  const body=read('server/reference/'+name+'.mjs').split('\n').slice(1,to-from+2)
  assert.deepEqual(body,lines.slice(from-1,to),name+' 函数发生变化')
  console.log('✓',name,'L'+from+'–'+to,body.length,'行')
}
const frames=JSON.parse(read('server/flows/supply.ts').match(/const frames = (\[[\s\S]+?\]) as const/)[1])
assert.equal(frames.length,9)
const clock=lines.slice(692,735).join('\n')
for(const [at,label,visible,note] of frames){
  const head="'"+at+"', '"+label+"'"
  const i=clock.indexOf(head)
  assert.ok(i>=0 && clock.slice(i,i+450).includes("'"+visible+"'") && clock.slice(i,i+450).includes("'"+note+"'"),label)
}
console.log('✓ A2a 采购时钟',frames.length,'组')
const cost=html.match(/href=["']data:text\/html;base64,([A-Za-z0-9+/=]+)["']/)
assert.ok(cost)
assert.deepEqual(Buffer.from(cost[1],'base64'),readFileSync(new URL('../public/Nexus-Cost.html',import.meta.url)))
console.log('✓ J6 成本页逐字节一致')
const rects=svg=>[...svg.matchAll(/<rect\b([^>]+)>/gi)].map(m=>Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(a=>a.slice(1))))
const logo=rects(read('public/nexus.svg'))
assert.ok(logo.length>0)
assert.deepEqual(logo,rects(html.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i)[0]))
console.log('✓ 标识图形',logo.length,'个矩形的属性一致')
console.log('设计稿 SHA-256',hash)
