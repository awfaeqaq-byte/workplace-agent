// Disposable loopback test worker. Exit at a specific persistence boundary
// without running close(), simulating loss of the desktop process.
import assert from 'node:assert/strict'
import {basename,dirname} from 'node:path'
import {peerClient} from '../../server/peers/client.ts'

const [profile,origin,point]=process.argv.slice(2)
assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(basename(profile),'bob')
assert.match(basename(dirname(profile)),/^nexus-peer-recovery-/)
let started=false
function interrupt(at){
  if(point===at)process.exit(86)
}
const client=peerClient(profile,origin,
  async(tenant,actor,rev)=>tenant==='bob-desktop'&&actor==='lin'&&rev===1,
  async()=>{
    assert.equal(started,false)
    started=true
    interrupt('running')
    return {draft:'本机草稿',findings:'本机分析',refs:['本地依据'],receipt:'本岗执行中心任务2项，主动调查3项。'}
  },{transport:async(url,init)=>{
    assert.equal(new URL(url).origin,origin)
    if(started&&url.endsWith('/sync'))interrupt('confirming')
    if(!url.endsWith('/reply'))return fetch(url,init)
    interrupt('sending')
    const response=await fetch(url,init)
    assert.deepEqual(await response.clone().json(),{ok:true})
    interrupt('committed')
    return response
  }})
await client.tick()
